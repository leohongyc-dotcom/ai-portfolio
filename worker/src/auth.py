"""认证与用户体系（Cloudflare Python Workers + D1）。

- 库表见 migrations/0001_init.sql：users / email_verification_codes / sessions / invitation_codes / rate_limits
- 密码：PBKDF2-HMAC-SHA256（走 WebCrypto，Pyodide 的 hashlib 没有 pbkdf2_hmac）
- 验证码：6 位数字，库里只存 HMAC-SHA256(secret, purpose:email:code)，10 分钟有效，一次性
- 会话：随机 token 放 HttpOnly Cookie，库里只存 SHA-256(token)
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from workers import fetch

# ---------------------------------------------------------------------------
# 配置
# ---------------------------------------------------------------------------
COOKIE_NAME = "leo_session"
# Cloudflare Workers 的 WebCrypto 对 PBKDF2 迭代次数有 100,000 的上限
PBKDF2_ITERATIONS = 100_000
PBKDF2_PREFIX = "pbkdf2_sha256"
CODE_TTL_MINUTES = 10
CODE_RESEND_SECONDS = 60
CODE_MAX_ATTEMPTS = 5
CODE_LENGTH = 6
SESSION_DAYS = 7
LOGIN_MAX_FAILURES = 5
LOGIN_LOCK_MINUTES = 15
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
EMAIL_RATE_LIMIT_PER_DAY = 10  # 同一邮箱每天最多发 10 封验证码
IP_RATE_LIMIT_PER_HOUR = 30  # 同一 IP 每小时最多 30 次验证码请求

# 密码强度策略（与前端 frontend/auth.js 的 PASSWORD_COMMON / passwordChecks 保持一致）
PASSWORD_MIN_LENGTH = 10
PASSWORD_MAX_LENGTH = 128
PASSWORD_COMMON = frozenset({
    "password", "password1", "password12", "password123", "password1234",
    "password123!", "passw0rd", "p@ssw0rd", "p@ssword1", "p@ssword123",
    "12345678", "123456789", "1234567890", "1234567890!", "87654321",
    "11111111", "00000000", "88888888", "66666666",
    "qwerty123", "qwerty1234", "qwertyuiop", "qwer1234", "1q2w3e4r", "1qaz2wsx",
    "zaq12wsx", "asdf1234", "asdfghjkl", "abc12345", "abc123456", "abcdef123",
    "iloveyou1", "admin123", "admin1234", "admin12345", "welcome1", "welcome123",
    "letmein1", "changeme", "changeme1", "woaini1314", "aa123456", "a12345678",
    "a123456789", "leohongyc", "leohongyc2026", "leo2026", "hongyc2026",
})
# 4 位以上的顺序 / 键盘排列片段都算弱密码模式（正序、倒序都查）
PASSWORD_SEQUENCES = (
    "0123456789",
    "abcdefghijklmnopqrstuvwxyz",
    "qwertyuiop",
    "asdfghjkl",
    "zxcvbnm",
)
PASSWORD_REPEAT_RE = re.compile(r"(.)\1{3}")


# ---------------------------------------------------------------------------
# 环境变量 / 数据库绑定
# ---------------------------------------------------------------------------
def _env(request: Request, name: str, default: str = "") -> str:
    env = request.scope.get("env")
    if env is not None:
        try:
            value = getattr(env, name, None)
        except Exception:
            value = None
        if value is not None:
            text = str(value)
            if text != "undefined":
                return text
    return os.environ.get(name, default) or default


def _get_db(request: Request) -> Any:
    env = request.scope.get("env")
    db = None
    if env is not None:
        try:
            db = getattr(env, "DB", None)
        except Exception:
            db = None
    if db is None:
        raise HTTPException(status_code=503, detail="数据库未绑定（缺少 D1 binding: DB）。")
    return db


def _to_py(value: Any) -> Any:
    if value is None:
        return None
    try:
        return value.to_py()
    except Exception:
        return value


async def db_first(request: Request, sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
    stmt = _get_db(request).prepare(sql)
    if params:
        stmt = stmt.bind(*params)
    row = await stmt.first()
    if row is None or str(row) == "null":
        return None
    return _to_py(row)


async def db_all(request: Request, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    stmt = _get_db(request).prepare(sql)
    if params:
        stmt = stmt.bind(*params)
    res = _to_py(await stmt.all())
    if isinstance(res, dict):
        return list(res.get("results") or [])
    return []


async def db_run(request: Request, sql: str, params: tuple[Any, ...] = ()) -> dict[str, Any]:
    stmt = _get_db(request).prepare(sql)
    if params:
        stmt = stmt.bind(*params)
    res = _to_py(await stmt.run())
    return res if isinstance(res, dict) else {}


# ---------------------------------------------------------------------------
# 时间工具：统一用 ISO-8601 UTC 字符串（毫秒），可按字典序比较
# ---------------------------------------------------------------------------
def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def now_iso() -> str:
    return iso(utcnow())


def parse_iso(text: str) -> datetime | None:
    if not text:
        return None
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# 密码哈希：PBKDF2-HMAC-SHA256（WebCrypto；Pyodide 的 hashlib 没有 pbkdf2_hmac）
# Workers 里 eval 被禁用，所以直接用 pyodide.ffi.to_js 调 crypto.subtle
# ---------------------------------------------------------------------------
def _u8(data: bytes):
    from js import Uint8Array
    from pyodide.ffi import to_js

    return Uint8Array.new(to_js(list(data)))


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


async def _pbkdf2_b64(password: str, salt_b64: str, iterations: int) -> str:
    from js import Object, Uint8Array, crypto
    from pyodide.ffi import to_js

    salt = base64.b64decode(salt_b64)
    key = await crypto.subtle.importKey(
        "raw",
        _u8(password.encode("utf-8")),
        "PBKDF2",
        False,
        to_js(["deriveBits"]),
    )
    algo = to_js(
        {"name": "PBKDF2", "salt": _u8(salt), "iterations": iterations, "hash": "SHA-256"},
        dict_converter=Object.fromEntries,
    )
    bits = await crypto.subtle.deriveBits(algo, key, 256)
    data = bytes(Uint8Array.new(bits).to_py())
    return _b64(data)


async def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest_b64 = await _pbkdf2_b64(password, _b64(salt), PBKDF2_ITERATIONS)
    return f"{PBKDF2_PREFIX}${PBKDF2_ITERATIONS}${_b64(salt)}${digest_b64}"


async def verify_password(password: str, stored: str) -> bool:
    try:
        prefix, iterations, salt_b64, digest_b64 = stored.split("$")
        if prefix != PBKDF2_PREFIX:
            return False
        computed = await _pbkdf2_b64(password, salt_b64, int(iterations))
    except Exception:
        return False
    return hmac.compare_digest(str(computed), digest_b64)


# ---------------------------------------------------------------------------
# 验证码 / 会话 token 的摘要
# ---------------------------------------------------------------------------
def _auth_secret(request: Request) -> str:
    secret = _env(request, "AUTH_SECRET").strip()
    if secret:
        return secret
    if _env(request, "AUTH_DEV_MODE") == "1":
        return "dev-only-insecure-secret"
    raise HTTPException(status_code=503, detail="服务端尚未配置 AUTH_SECRET。")


def _code_hash(request: Request, purpose: str, email: str, code: str) -> str:
    msg = f"{purpose}:{email}:{code}".encode("utf-8")
    return hmac.new(_auth_secret(request).encode("utf-8"), msg, hashlib.sha256).hexdigest()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _ip_hash(request: Request) -> str:
    ip = _client_ip(request)
    key = _env(request, "AUTH_SECRET") or "dev-only-insecure-secret"
    return hmac.new(key.encode("utf-8"), ip.encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def _client_ip(request: Request) -> str:
    for header in ("cf-connecting-ip", "x-real-ip", "x-forwarded-for"):
        value = request.headers.get(header, "").strip()
        if value:
            return value.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


# ---------------------------------------------------------------------------
# 校验工具
# ---------------------------------------------------------------------------
def normalize_email(raw: str) -> str:
    email = (raw or "").strip().lower()
    if len(email) > 254 or not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="邮箱格式不正确。")
    return email


def _has_password_sequence(password: str) -> bool:
    lowered = password.lower()
    for row in PASSWORD_SEQUENCES:
        for seq in (row, row[::-1]):
            for i in range(len(seq) - 3):
                if seq[i : i + 4] in lowered:
                    return True
    return False


def validate_password(password: str, email: str = "") -> str:
    """注册密码强度校验（服务端强制；前端 auth.js 有同一套规则）。

    规则：10–128 位且不含空格；大写字母、小写字母、数字、特殊符号至少三类；
    不含邮箱 @ 前的用户名；不是常见弱密码；不含 4 位以上连续重复或顺序字符。
    """
    if not isinstance(password, str) or len(password) < PASSWORD_MIN_LENGTH:
        raise HTTPException(status_code=400, detail=f"密码至少需要 {PASSWORD_MIN_LENGTH} 位。")
    if len(password) > PASSWORD_MAX_LENGTH:
        raise HTTPException(status_code=400, detail=f"密码不能超过 {PASSWORD_MAX_LENGTH} 位。")
    if any(ch.isspace() for ch in password):
        raise HTTPException(status_code=400, detail="密码不能包含空格。")
    classes = sum(
        (
            any("a" <= ch <= "z" for ch in password),
            any("A" <= ch <= "Z" for ch in password),
            any("0" <= ch <= "9" for ch in password),
            any(not ch.isalnum() for ch in password),
        )
    )
    if classes < 3:
        raise HTTPException(
            status_code=400, detail="密码需包含大写字母、小写字母、数字、特殊符号中的至少三类。"
        )
    lowered = password.lower()
    if lowered in PASSWORD_COMMON:
        raise HTTPException(status_code=400, detail="该密码过于常见，请换一个更难猜的密码。")
    local = (email or "").split("@", 1)[0].strip().lower()
    if len(local) >= 3 and local in lowered:
        raise HTTPException(status_code=400, detail="密码不能包含邮箱地址中的用户名。")
    if PASSWORD_REPEAT_RE.search(password):
        raise HTTPException(status_code=400, detail="密码不能包含 4 位以上连续重复的字符。")
    if _has_password_sequence(password):
        raise HTTPException(status_code=400, detail="密码不能包含 4 位以上连续顺序的字符（如 1234、abcd）。")
    return password


def generate_code() -> str:
    return "".join(secrets.choice("0123456789") for _ in range(CODE_LENGTH))


async def bump_rate_limit(request: Request, bucket: str, limit: int, window_seconds: int) -> bool:
    """固定窗口计数器；返回 False 表示已超限。"""
    now = int(time.time())
    row = await db_first(
        request, "SELECT window_start, count FROM rate_limits WHERE bucket = ?", (bucket,)
    )
    if row is None:
        await db_run(
            request,
            "INSERT INTO rate_limits (bucket, window_start, count, updated_at) VALUES (?, ?, 1, ?)",
            (bucket, now, now_iso()),
        )
        return True
    if now - int(row["window_start"]) >= window_seconds:
        await db_run(
            request,
            "UPDATE rate_limits SET window_start = ?, count = 1, updated_at = ? WHERE bucket = ?",
            (now, now_iso(), bucket),
        )
        return True
    if int(row["count"]) >= limit:
        return False
    await db_run(
        request,
        "UPDATE rate_limits SET count = count + 1, updated_at = ? WHERE bucket = ?",
        (now_iso(), bucket),
    )
    return True


def check_origin(request: Request) -> None:
    """同源校验：存在 Origin 头时必须与当前 Host 一致（防 CSRF）。"""
    origin = request.headers.get("origin", "").strip()
    if not origin:
        return
    try:
        origin_host = urlparse(origin).netloc.lower()
        request_host = request.headers.get("host", "").lower()
        if origin_host and request_host and origin_host != request_host:
            raise HTTPException(status_code=403, detail="非法的请求来源。")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=403, detail="非法的请求来源。")


# ---------------------------------------------------------------------------
# 邮件发送（Resend / Brevo / 开发模式）
# ---------------------------------------------------------------------------
def _verification_email_html(code: str) -> str:
    return (
        '<div style="font-family:-apple-system,Segoe UI,PingFang SC,Microsoft YaHei,sans-serif;'
        'max-width:480px;margin:0 auto;padding:24px;color:#1c1917;">'
        '<h2 style="margin:0 0 8px;font-size:20px;">Leo · AI 全栈作品集</h2>'
        '<p style="margin:0 0 16px;color:#57534e;">你正在注册账号，本次验证码为：</p>'
        f'<p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:8px;">{code}</p>'
        '<p style="margin:0;color:#78716c;font-size:13px;">验证码 10 分钟内有效，请勿转发给他人。'
        "如果这不是你本人的操作，忽略这封邮件即可。</p></div>"
    )


async def send_verification_email(request: Request, to_email: str, code: str) -> str:
    """返回发送渠道名：resend / brevo / dev；失败抛 HTTPException。"""
    resend_key = _env(request, "RESEND_API_KEY").strip()
    brevo_key = _env(request, "BREVO_API_KEY").strip()
    mail_from = _env(request, "MAIL_FROM", "Leo Portfolio <onboarding@resend.dev>").strip()
    subject = "【Leo · AI 全栈作品集】注册验证码"
    html = _verification_email_html(code)

    if resend_key:
        try:
            resp = await fetch(
                "https://api.resend.com/emails",
                method="POST",
                headers={
                    "Authorization": f"Bearer {resend_key}",
                    "Content-Type": "application/json",
                },
                body=json.dumps(
                    {"from": mail_from, "to": [to_email], "subject": subject, "html": html}
                ),
            )
            status = int(resp.status)
            text = await resp.text()
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=502, detail="验证码邮件发送失败，请稍后重试。") from exc
        if status >= 400:
            print(f"[auth] resend error {status}: {text[:200]}")
            raise HTTPException(status_code=502, detail="验证码邮件发送失败，请稍后重试。")
        return "resend"

    if brevo_key:
        sender_email = mail_from
        sender_name = "Leo Portfolio"
        m = re.match(r"^(.*)<(.+)>$", mail_from)
        if m:
            sender_name = m.group(1).strip().strip('"') or sender_name
            sender_email = m.group(2).strip()
        try:
            resp = await fetch(
                "https://api.brevo.com/v3/smtp/email",
                method="POST",
                headers={"api-key": brevo_key, "Content-Type": "application/json"},
                body=json.dumps(
                    {
                        "sender": {"name": sender_name, "email": sender_email},
                        "to": [{"email": to_email}],
                        "subject": subject,
                        "htmlContent": html,
                    }
                ),
            )
            status = int(resp.status)
            text = await resp.text()
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=502, detail="验证码邮件发送失败，请稍后重试。") from exc
        if status >= 400:
            print(f"[auth] brevo error {status}: {text[:200]}")
            raise HTTPException(status_code=502, detail="验证码邮件发送失败，请稍后重试。")
        return "brevo"

    if _env(request, "AUTH_DEV_MODE") == "1":
        print(f"[auth] dev mode verification code for {to_email}: {code}")
        return "dev"

    raise HTTPException(status_code=503, detail="邮件服务尚未配置，请联系站主。")


# ---------------------------------------------------------------------------
# 用户 / 会话
# ---------------------------------------------------------------------------
def public_user(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row.get("id"),
        "email": row.get("email"),
        "display_name": row.get("display_name"),
        "role": row.get("role"),
        "email_verified": bool(row.get("email_verified_at")),
        "created_at": row.get("created_at"),
        "last_login_at": row.get("last_login_at"),
    }


async def create_session(request: Request, user_id: int) -> tuple[str, int]:
    token = secrets.token_urlsafe(32)
    max_age = SESSION_DAYS * 24 * 3600
    expires = iso(utcnow() + timedelta(seconds=max_age))
    await db_run(
        request,
        "INSERT INTO sessions (token_hash, user_id, user_agent, ip_hash, created_at, expires_at, last_seen_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            _token_hash(token),
            user_id,
            (request.headers.get("user-agent") or "")[:300],
            _ip_hash(request),
            now_iso(),
            expires,
            now_iso(),
        ),
    )
    return token, max_age


async def get_user_by_session(request: Request, token: str) -> dict[str, Any] | None:
    if not token:
        return None
    row = await db_first(
        request,
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'",
        (_token_hash(token), now_iso()),
    )
    if row is None:
        return None
    try:
        await db_run(
            request,
            "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?",
            (now_iso(), _token_hash(token)),
        )
    except Exception:
        pass
    return row


async def revoke_session(request: Request, token: str) -> None:
    if token:
        await db_run(
            request,
            "UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
            (now_iso(), _token_hash(token)),
        )


# ---------------------------------------------------------------------------
# 业务动作
# ---------------------------------------------------------------------------
async def register(
    request: Request, email: str, password: str, invitation_code: str | None, agree_terms: bool
) -> dict[str, Any]:
    email = normalize_email(email)
    # 可选注册白名单（逗号分隔）。未配置时所有人可注册；配置后仅白名单邮箱可注册。
    allowlist = {
        item.strip().lower()
        for item in _env(request, "REGISTER_ALLOWLIST").split(",")
        if item.strip()
    }
    if allowlist and email not in allowlist:
        raise HTTPException(status_code=403, detail="当前仅开放给指定邮箱注册。")
    validate_password(password, email)
    if not agree_terms:
        raise HTTPException(status_code=400, detail="请先阅读并同意服务条款与隐私政策。")

    invite = (invitation_code or "").strip()
    if invite:
        inv = await db_first(
            request,
            "SELECT id, max_uses, used_count, expires_at FROM invitation_codes "
            "WHERE code = ? AND (expires_at IS NULL OR expires_at > ?) AND used_count < max_uses",
            (invite, now_iso()),
        )
        if inv is None:
            raise HTTPException(status_code=400, detail="邀请码无效、已过期或已用完。")

    existing = await db_first(request, "SELECT * FROM users WHERE email = ?", (email,))
    if existing is not None and existing.get("status") == "active":
        raise HTTPException(status_code=409, detail="该邮箱已注册，请直接登录。")
    if existing is not None and existing.get("status") == "disabled":
        raise HTTPException(status_code=403, detail="该账号已被禁用。")

    # 限流：同 IP 每小时、同邮箱每天
    ip = _client_ip(request)
    if not await bump_rate_limit(request, f"send_code:ip:{ip}", IP_RATE_LIMIT_PER_HOUR, 3600):
        raise HTTPException(status_code=429, detail="操作太频繁，请稍后再试。")
    if not await bump_rate_limit(
        request, f"send_code:email:{email}", EMAIL_RATE_LIMIT_PER_DAY, 86400
    ):
        raise HTTPException(status_code=429, detail="该邮箱今天获取验证码次数过多，请明天再试。")

    password_hash = await hash_password(password)
    now = now_iso()
    if existing is None:
        await db_run(
            request,
            "INSERT INTO users (email, password_hash, status, invitation_code, created_at, updated_at) "
            "VALUES (?, ?, 'pending', ?, ?, ?)",
            (email, password_hash, invite or None, now, now),
        )
    else:
        await db_run(
            request,
            "UPDATE users SET password_hash = ?, status = 'pending', invitation_code = ?, updated_at = ? WHERE id = ?",
            (password_hash, invite or None, now, existing["id"]),
        )

    # 旧验证码全部作废
    await db_run(
        request,
        "UPDATE email_verification_codes SET consumed_at = ? "
        "WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL",
        (now, email),
    )

    code = generate_code()
    await db_run(
        request,
        "INSERT INTO email_verification_codes (email, purpose, code_hash, expires_at, created_at) "
        "VALUES (?, 'register', ?, ?, ?)",
        (
            email,
            _code_hash(request, "register", email, code),
            iso(utcnow() + timedelta(minutes=CODE_TTL_MINUTES)),
            now,
        ),
    )

    try:
        channel = await send_verification_email(request, email, code)
    except HTTPException:
        # 发信失败把验证码作废，避免占用一次机会
        await db_run(
            request,
            "UPDATE email_verification_codes SET consumed_at = ? "
            "WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL",
            (now_iso(), email),
        )
        raise

    result: dict[str, Any] = {
        "ok": True,
        "message": "验证码已发送，请查收邮箱。",
        "email": email,
        "expires_in": CODE_TTL_MINUTES * 60,
        "resend_after": CODE_RESEND_SECONDS,
        "channel": channel,
    }
    if channel == "dev":
        result["dev_code"] = code
    return result


async def resend_code(request: Request, email: str) -> dict[str, Any]:
    email = normalize_email(email)
    user = await db_first(request, "SELECT * FROM users WHERE email = ?", (email,))
    if user is None:
        raise HTTPException(status_code=404, detail="该邮箱还没有注册，请先注册。")
    if user.get("status") == "active":
        raise HTTPException(status_code=400, detail="该邮箱已完成验证，请直接登录。")

    latest = await db_first(
        request,
        "SELECT created_at FROM email_verification_codes WHERE email = ? AND purpose = 'register' "
        "ORDER BY id DESC LIMIT 1",
        (email,),
    )
    if latest is not None:
        created = parse_iso(latest.get("created_at") or "")
        if created is not None:
            elapsed = (utcnow() - created).total_seconds()
            if elapsed < CODE_RESEND_SECONDS:
                wait = int(CODE_RESEND_SECONDS - elapsed) + 1
                raise HTTPException(status_code=429, detail=f"发送太频繁，请 {wait} 秒后再试。")

    ip = _client_ip(request)
    if not await bump_rate_limit(request, f"send_code:ip:{ip}", IP_RATE_LIMIT_PER_HOUR, 3600):
        raise HTTPException(status_code=429, detail="操作太频繁，请稍后再试。")
    if not await bump_rate_limit(
        request, f"send_code:email:{email}", EMAIL_RATE_LIMIT_PER_DAY, 86400
    ):
        raise HTTPException(status_code=429, detail="该邮箱今天获取验证码次数过多，请明天再试。")

    now = now_iso()
    await db_run(
        request,
        "UPDATE email_verification_codes SET consumed_at = ? "
        "WHERE email = ? AND purpose = 'register' AND consumed_at IS NULL",
        (now, email),
    )
    code = generate_code()
    await db_run(
        request,
        "INSERT INTO email_verification_codes (email, purpose, code_hash, expires_at, created_at) "
        "VALUES (?, 'register', ?, ?, ?)",
        (
            email,
            _code_hash(request, "register", email, code),
            iso(utcnow() + timedelta(minutes=CODE_TTL_MINUTES)),
            now,
        ),
    )
    channel = await send_verification_email(request, email, code)
    result: dict[str, Any] = {
        "ok": True,
        "message": "验证码已重新发送。",
        "email": email,
        "expires_in": CODE_TTL_MINUTES * 60,
        "resend_after": CODE_RESEND_SECONDS,
        "channel": channel,
    }
    if channel == "dev":
        result["dev_code"] = code
    return result


async def verify_email(
    request: Request, email: str, code: str
) -> tuple[dict[str, Any], str, int]:
    email = normalize_email(email)
    code = (code or "").strip()
    if len(code) != CODE_LENGTH or not code.isdigit():
        raise HTTPException(status_code=400, detail="请输入 6 位数字验证码。")

    row = await db_first(
        request,
        "SELECT * FROM email_verification_codes WHERE email = ? AND purpose = 'register' "
        "AND consumed_at IS NULL ORDER BY id DESC LIMIT 1",
        (email,),
    )
    if row is None:
        raise HTTPException(status_code=400, detail="验证码不存在或已失效，请重新获取。")

    expires = parse_iso(row.get("expires_at") or "")
    if expires is None or expires <= utcnow():
        raise HTTPException(status_code=400, detail="验证码已过期，请重新发送。")
    if int(row.get("attempts") or 0) >= CODE_MAX_ATTEMPTS:
        raise HTTPException(status_code=400, detail="验证码错误次数过多，请重新发送。")

    expected = _code_hash(request, "register", email, code)
    if not hmac.compare_digest(expected, str(row.get("code_hash") or "")):
        await db_run(
            request,
            "UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?",
            (row["id"],),
        )
        raise HTTPException(status_code=400, detail="验证码不正确，请检查后重试。")

    user = await db_first(request, "SELECT * FROM users WHERE email = ?", (email,))
    if user is None:
        raise HTTPException(status_code=400, detail="账号不存在，请重新注册。")

    now = now_iso()
    await db_run(
        request,
        "UPDATE email_verification_codes SET consumed_at = ? WHERE id = ?",
        (now, row["id"]),
    )
    await db_run(
        request,
        "UPDATE users SET status = 'active', email_verified_at = ?, last_login_at = ?, "
        "failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
        (now, now, now, user["id"]),
    )
    invite = (user.get("invitation_code") or "").strip()
    if invite:
        await db_run(
            request,
            "UPDATE invitation_codes SET used_count = used_count + 1 WHERE code = ?",
            (invite,),
        )

    token, max_age = await create_session(request, int(user["id"]))
    fresh = await db_first(request, "SELECT * FROM users WHERE id = ?", (user["id"],))
    return public_user(fresh or user), token, max_age


async def login(request: Request, email: str, password: str) -> tuple[dict[str, Any], str, int]:
    email = normalize_email(email)
    if not isinstance(password, str) or not password:
        raise HTTPException(status_code=400, detail="请输入密码。")

    ip = _client_ip(request)
    if not await bump_rate_limit(request, f"login:ip:{ip}", 30, 600):
        raise HTTPException(status_code=429, detail="尝试太频繁，请稍后再试。")

    user = await db_first(request, "SELECT * FROM users WHERE email = ?", (email,))
    generic = HTTPException(status_code=401, detail="邮箱或密码不正确。")
    if user is None:
        raise generic
    if user.get("status") == "disabled":
        raise HTTPException(status_code=403, detail="该账号已被禁用。")

    locked_until = parse_iso(user.get("locked_until") or "")
    if locked_until is not None and locked_until > utcnow():
        minutes = max(1, int((locked_until - utcnow()).total_seconds() // 60) + 1)
        raise HTTPException(status_code=429, detail=f"登录失败次数过多，请约 {minutes} 分钟后再试。")

    if not await verify_password(password, str(user.get("password_hash") or "")):
        failures = int(user.get("failed_login_count") or 0) + 1
        if failures >= LOGIN_MAX_FAILURES:
            await db_run(
                request,
                "UPDATE users SET failed_login_count = 0, locked_until = ?, updated_at = ? WHERE id = ?",
                (
                    iso(utcnow() + timedelta(minutes=LOGIN_LOCK_MINUTES)),
                    now_iso(),
                    user["id"],
                ),
            )
            raise HTTPException(status_code=429, detail="登录失败次数过多，账号已临时锁定 15 分钟。")
        await db_run(
            request,
            "UPDATE users SET failed_login_count = ?, updated_at = ? WHERE id = ?",
            (failures, now_iso(), user["id"]),
        )
        raise generic

    if user.get("status") == "pending":
        raise HTTPException(
            status_code=403,
            detail={"code": "email_not_verified", "message": "该邮箱还没有完成验证，请先验证邮箱。"},
        )

    now = now_iso()
    await db_run(
        request,
        "UPDATE users SET last_login_at = ?, failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
        (now, now, user["id"]),
    )
    token, max_age = await create_session(request, int(user["id"]))
    fresh = await db_first(request, "SELECT * FROM users WHERE id = ?", (user["id"],))
    return public_user(fresh or user), token, max_age