"""Cloudflare Python Worker 入口：FastAPI + workers.asgi 桥接。

- 静态前端（../frontend）由 Workers Static Assets 托管，命中静态文件时不会进入这里
- 其余请求（/api/*）进入本 FastAPI 应用
- 本地开发：uv run pywrangler dev
- 部署：uv run pywrangler deploy
"""
from __future__ import annotations

import os
import time
from collections import defaultdict, deque
from typing import Deque, Literal

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import auth as auth_service
from llm import UpstreamError, chat_completion

DEFAULT_BASE_URL = "https://api-c.reqtoken.com/v1"

# 聊天窗口可选的文本模型（图像模型 gpt-image-* 不用于对话）
# 第一个为默认模型：实测 gpt-6.3-astra 响应最快（~7s）
DEFAULT_CHAT_MODELS: tuple[str, ...] = (
    "gpt-6.3-astra",
    "gpt-6-luna",
    "gpt-6-sol",
    "gpt-6-astra",
    "gpt-6",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6.2-astra",
    "gpt-6.2-sol",
    "gpt-5.6-luna",
    "gpt-5.6-terra",
    "gpt-5.6",
    "gpt-5.6-sol",
    "codex-auto-review",
)

DEFAULT_SYSTEM_PROMPT = (
    "你是「AI 全栈工程师作品集」网站上的在线演示助手。"
    "请用简洁、友好的中文回答访客的问题（如果对方用其他语言提问，就跟随对方的语言）。"
    "如果问题涉及站主本人的经历而你并不了解，不要编造，直接说明你不掌握这些信息，"
    "并建议对方通过邮件联系站主。"
)

app = FastAPI(
    title="AI Portfolio API",
    version="0.1.0",
    description="个人作品集站点后端（Cloudflare Python Workers）：模型列表与对话演示。",
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    redoc_url=None,
)

# 同源部署（静态资源与 API 同一个域名），CORS 全开以便需要时单独接 Pages
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# ---------------------------------------------------------------------------
# Worker 环境变量：从 request.scope["env"] 读取（wrangler secret / vars / dashboard）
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


def _env_int(request: Request, name: str, default: int) -> int:
    try:
        return int(_env(request, name, str(default)))
    except ValueError:
        return default


def _env_float(request: Request, name: str, default: float) -> float:
    try:
        return float(_env(request, name, str(default)))
    except ValueError:
        return default


# ---------------------------------------------------------------------------
# 简单的内存限流：每个 isolate 内每 IP 每 10 分钟最多 N 次对话请求（尽力而为）
# ---------------------------------------------------------------------------
_WINDOW_SECONDS = 600.0
_hits: dict[str, Deque[float]] = defaultdict(deque)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = request.headers.get("x-real-ip", "").strip()
    if real_ip:
        return real_ip
    return request.client.host if request.client else "unknown"


def _check_rate_limit(request: Request) -> None:
    limit = _env_int(request, "RATE_LIMIT_PER_10MIN", 30)
    if limit <= 0:
        return
    ip = _client_ip(request)
    now = time.monotonic()
    queue = _hits[ip]
    while queue and now - queue[0] > _WINDOW_SECONDS:
        queue.popleft()
    if len(queue) >= limit:
        raise HTTPException(status_code=429, detail="请求太频繁了，休息几分钟再试试。")
    queue.append(now)
    if len(_hits) > 2000:
        stale = [key for key, q in _hits.items() if not q or now - q[-1] > _WINDOW_SECONDS]
        for key in stale:
            _hits.pop(key, None)


# ---------------------------------------------------------------------------
# 请求 / 响应模型
# ---------------------------------------------------------------------------
class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    model: str | None = None
    messages: list[ChatMessage] = Field(..., min_length=1, max_length=20)
    temperature: float = Field(default=0.7, ge=0.0, le=1.5)


class ChatResponse(BaseModel):
    reply: str
    model: str
    usage: dict[str, int] = Field(default_factory=dict)
    latency_ms: int


class RegisterRequest(BaseModel):
    email: str = Field(..., max_length=254)
    # 长度与强度统一交给 auth.validate_password 校验，返回中文的 400 提示
    password: str = Field(..., min_length=1, max_length=128)
    invitation_code: str | None = Field(default=None, max_length=64)
    agree_terms: bool = False


class VerifyEmailRequest(BaseModel):
    email: str = Field(..., max_length=254)
    code: str = Field(..., min_length=6, max_length=6)


class ResendCodeRequest(BaseModel):
    email: str = Field(..., max_length=254)


class LoginRequest(BaseModel):
    email: str = Field(..., max_length=254)
    password: str = Field(..., min_length=1, max_length=128)


def _models(request: Request) -> tuple[tuple[str, ...], str]:
    raw = _env(request, "CHAT_MODELS")
    models = tuple(part.strip() for part in raw.split(",") if part.strip()) or DEFAULT_CHAT_MODELS
    default_model = _env(request, "DEFAULT_MODEL").strip()
    if default_model not in models:
        default_model = models[0]
    return models, default_model


# ---------------------------------------------------------------------------
# 路由
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "ai-portfolio-api",
        "runtime": "cloudflare-python-workers",
        "version": app.version,
        "time": int(time.time()),
    }


@app.get("/api/models")
async def list_models(request: Request) -> dict[str, object]:
    models, default_model = _models(request)
    return {"default": default_model, "models": list(models)}


async def _require_user(request: Request) -> dict[str, object]:
    """AI 接口鉴权：必须携带有效的登录会话（HttpOnly Cookie）。"""
    token = request.cookies.get(auth_service.COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="请先登录后再使用 AI 对话功能。")
    row = await auth_service.get_user_by_session(request, token)
    if row is None:
        raise HTTPException(status_code=401, detail="登录状态已失效，请重新登录。")
    return row


@app.post("/api/chat", response_model=ChatResponse)
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    # 防 CSRF + 必须登录；未登录一律 401，不消耗模型额度
    auth_service.check_origin(request)
    user = await _require_user(request)

    # 双层限流：进程内按 IP 兜底 + D1 按账号统计（跨实例生效）
    _check_rate_limit(request)
    user_id = user.get("id")
    limit_10min = _env_int(request, "CHAT_RATE_LIMIT_PER_10MIN", 20)
    if limit_10min > 0 and not await auth_service.bump_rate_limit(
        request, f"chat:user:{user_id}:10m", limit_10min, 600
    ):
        raise HTTPException(
            status_code=429, detail=f"对话太频繁了：每 10 分钟最多 {limit_10min} 条，请稍后再试。"
        )
    limit_day = _env_int(request, "CHAT_RATE_LIMIT_PER_DAY", 100)
    if limit_day > 0 and not await auth_service.bump_rate_limit(
        request, f"chat:user:{user_id}:day", limit_day, 86400
    ):
        raise HTTPException(
            status_code=429, detail=f"今天的对话次数已达上限（{limit_day} 条），请明天再试。"
        )

    models, default_model = _models(request)
    model = payload.model or default_model
    if model not in models:
        raise HTTPException(status_code=400, detail=f"不支持的模型：{model}")
    if payload.messages[-1].role != "user":
        raise HTTPException(status_code=400, detail="最后一条消息必须来自用户。")

    api_key = _env(request, "TOIOTO_API_KEY").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="服务端尚未配置模型密钥（TOIOTO_API_KEY）。")

    messages = [{"role": "system", "content": _env(request, "SYSTEM_PROMPT", DEFAULT_SYSTEM_PROMPT)}]
    messages += [{"role": m.role, "content": m.content} for m in payload.messages]

    try:
        result = await chat_completion(
            base_url=_env(request, "TOIOTO_BASE_URL", DEFAULT_BASE_URL).rstrip("/"),
            api_key=api_key,
            model=model,
            messages=messages,
            temperature=payload.temperature,
            max_tokens=_env_int(request, "MAX_TOKENS", 512),
            timeout=_env_float(request, "UPSTREAM_TIMEOUT", 55.0),
        )
    except UpstreamError as exc:
        raise HTTPException(status_code=502, detail=f"模型服务返回错误（{exc.status_code}），请稍后再试。") from exc
    except httpx.TimeoutException as exc:
        raise HTTPException(status_code=504, detail="模型响应超时，请稍后再试。") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="模型服务暂时不可用，请稍后再试。") from exc

    return ChatResponse(
        reply=result["content"] or "（模型没有返回内容）",
        model=result["model"],
        usage=result["usage"],
        latency_ms=result["latency_ms"],
    )


# ---------------------------------------------------------------------------
# 认证路由：/api/auth/*（注册 → 邮箱验证码 → 验证并登录 / 登录 / 退出 / 当前用户）
# ---------------------------------------------------------------------------
def _set_session_cookie(response: Response, request: Request, token: str, max_age: int) -> None:
    response.set_cookie(
        key=auth_service.COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="lax",
        path="/",
    )


@app.post("/api/auth/register")
async def auth_register(payload: RegisterRequest, request: Request) -> dict[str, object]:
    auth_service.check_origin(request)
    return await auth_service.register(
        request,
        email=payload.email,
        password=payload.password,
        invitation_code=payload.invitation_code,
        agree_terms=payload.agree_terms,
    )


@app.post("/api/auth/resend-code")
async def auth_resend_code(payload: ResendCodeRequest, request: Request) -> dict[str, object]:
    auth_service.check_origin(request)
    return await auth_service.resend_code(request, payload.email)


@app.post("/api/auth/verify-email")
async def auth_verify_email(
    payload: VerifyEmailRequest, request: Request, response: Response
) -> dict[str, object]:
    auth_service.check_origin(request)
    user, token, max_age = await auth_service.verify_email(request, payload.email, payload.code)
    _set_session_cookie(response, request, token, max_age)
    return {"message": "邮箱验证成功。", "user": user}


@app.post("/api/auth/login")
async def auth_login(
    payload: LoginRequest, request: Request, response: Response
) -> dict[str, object]:
    auth_service.check_origin(request)
    user, token, max_age = await auth_service.login(request, payload.email, payload.password)
    _set_session_cookie(response, request, token, max_age)
    return {"message": "登录成功。", "user": user}


@app.post("/api/auth/logout")
async def auth_logout(request: Request, response: Response) -> dict[str, object]:
    auth_service.check_origin(request)
    token = request.cookies.get(auth_service.COOKIE_NAME)
    if token:
        await auth_service.revoke_session(request, token)
    response.delete_cookie(auth_service.COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/auth/me")
async def auth_me(request: Request) -> dict[str, object]:
    token = request.cookies.get(auth_service.COOKIE_NAME)
    if not token:
        return {"user": None}
    row = await auth_service.get_user_by_session(request, token)
    return {"user": auth_service.public_user(row) if row else None}


# ---------------------------------------------------------------------------
# Cloudflare Python Workers 入口
# ---------------------------------------------------------------------------
from workers import asgi  # noqa: E402

Default = asgi.entrypoint(app)