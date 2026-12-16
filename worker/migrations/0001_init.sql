-- 0001_init.sql —— 登录体系初始表结构（Cloudflare D1 / SQLite）
-- 时间统一存 ISO-8601 UTC 字符串（如 2026-12-16T03:50:14.123Z），可直接按字典序比较大小

-- 用户表
CREATE TABLE IF NOT EXISTS users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  email             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash     TEXT    NOT NULL,                 -- pbkdf2_sha256$迭代次数$盐(base64)$摘要(base64)
  display_name      TEXT,
  role              TEXT    NOT NULL DEFAULT 'user'   CHECK (role IN ('user', 'admin')),
  status            TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
  email_verified_at TEXT,
  invitation_code   TEXT,                              -- 注册时使用的邀请码（可空）
  failed_login_count INTEGER NOT NULL DEFAULT 0,       -- 连续登录失败次数
  locked_until      TEXT,                              -- 锁定到期时间（UTC）
  last_login_at     TEXT,
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);

-- 邮箱验证码表（只存 HMAC 摘要，不存明文验证码）
CREATE TABLE IF NOT EXISTS email_verification_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT    NOT NULL COLLATE NOCASE,
  purpose     TEXT    NOT NULL DEFAULT 'register' CHECK (purpose IN ('register', 'reset_password')),
  code_hash   TEXT    NOT NULL,                        -- HMAC-SHA256(secret, purpose + ':' + email + ':' + code)
  expires_at  TEXT    NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,              -- 已校验失败次数，超过 5 次作废
  consumed_at TEXT,                                    -- 已使用时间（一次性）
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_evc_email_purpose
  ON email_verification_codes (email, purpose, created_at DESC);

-- 会话表（Cookie 里是随机 token，库里只存它的 SHA-256）
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  user_agent   TEXT,
  ip_hash      TEXT,                                   -- 客户端 IP 的 HMAC，不落明文 IP
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at   TEXT    NOT NULL,
  last_seen_at TEXT,
  revoked_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

-- 邀请码表（注册时的可选邀请码）
CREATE TABLE IF NOT EXISTS invitation_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT    NOT NULL UNIQUE,
  max_uses   INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,                                     -- NULL 表示永不过期
  note       TEXT,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 通用限流表（发验证码 / 登录尝试等，按 bucket 记录固定窗口计数）
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       TEXT    PRIMARY KEY,                    -- 如 'send_code:ip:1.2.3.4' / 'send_code:email:a@b.com'
  window_start INTEGER NOT NULL,                       -- Unix 秒
  count        INTEGER NOT NULL,
  updated_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 种子数据：一个公开邀请码，注册时可不填邀请码，填了也会校验
INSERT OR IGNORE INTO invitation_codes (code, max_uses, used_count, note)
VALUES ('LEO2026', 1000, 0, '公开演示邀请码');