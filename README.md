# AI Portfolio

个人求职作品集：**Cloudflare Workers（静态前端 + Python Workers 上的 FastAPI 后端）+ ToioTo 模型网关（OpenAI 兼容）**。

> 线上地址：<https://ai-portfolio.leo-hongyc.workers.dev>（当前采用方案，见下文「上线 → Cloudflare Workers」）。
> 备选方案（Vercel + Cloudflare Pages）仍保留在 `backend/` 目录中，等 Vercel 账号可用时可随时切换。

## 架构

```
访客浏览器
   │  HTTPS
   ▼
Cloudflare Pages（frontend/ 静态站，全球 CDN）
   │  fetch  ${apiBase}/api/chat
   ▼
Vercel Python Functions（backend/main.py，FastAPI）
   │  POST /chat/completions（OpenAI 兼容）
   ▼
ToioTo 网关  https://api-c.reqtoken.com/v1
```

- 前端没有任何构建步骤，纯 HTML / CSS / JS。
- 多页面路径：`/` 主页、`/spark/` Spark 案例页、`/lab03/` Lab03 迷你数据转换框架拆解页、`/demo/` AI 对话 Demo、`/auth.html` 登录注册；页面之间通过顶栏切换，主页不内嵌 Demo 与长文案例。
- Spark 案例页的结构与内容规划记录在 `docs/spark-case-study-structure.md`。
- 后端一个 FastAPI 应用：`/api/health`、`/api/models`、`/api/chat`，以及登录体系的 `/api/auth/*`。
- 账号数据存放在 Cloudflare D1（Serverless SQLite），迁移脚本在 `worker/migrations/`。
- 所有配置走环境变量，核心代码不绑定任何平台专有 API —— 以后可以整套搬到自己的服务器（只改 `apiBase` 和 `TOIOTO_BASE_URL`）。

## 目录

```
ai-portfolio/
├─ docs/
│  └─ spark-case-study-structure.md  # Spark 案例页结构（任务核心）
├─ frontend/              # 静态前端（由 Worker Static Assets 托管）
│  ├─ index.html          # 精简首页（/）
│  ├─ spark/index.html    # Spark 数据转换框架案例页（/spark/）
│  ├─ lab03/index.html    # Lab03 迷你数据转换框架拆解页（/lab03/）
│  ├─ demo/index.html     # AI 在线对话 Demo 页（/demo/）
│  ├─ styles.css
│  ├─ app.js              # 仅 Demo 页使用
│  ├─ auth.html            # 登录 / 注册 / 邮箱验证码页（/auth.html）
│  ├─ auth.js
│  ├─ auth-client.js       # 各页面导航的登录态展示与退出
│  ├─ config.js            # 名字 / 邮箱 / GitHub / apiBase 都在这里改
│  ├─ favicon.svg
│  └─ _headers
├─ worker/                # → Cloudflare Python Worker（当前上线方案）
│  ├─ wrangler.jsonc      # Worker 配置：入口、静态资源目录、D1 绑定、vars
│  ├─ migrations/         # D1 库表迁移
│  │  └─ 0001_init.sql
│  ├─ pyproject.toml      # Python 依赖（uv 管理）
│  ├─ pylock.toml         # Pyodide 平台锁定的依赖版本
│  └─ src/
│     ├─ main.py          # FastAPI 应用 + workers.asgi 入口
│     ├─ auth.py          # 密码哈希、验证码、会话、限流
│     └─ llm.py           # ToioTo 客户端（用 Workers fetch 发 HTTPS 请求）
├─ backend/               # → Vercel（备选，Root Directory 选 backend）
│  ├─ main.py             # FastAPI 入口（Vercel 自动识别 main.py 里的 app）
│  ├─ config.py           # 环境变量
│  ├─ llm.py              # ToioTo 客户端
│  ├─ requirements.txt
│  ├─ requirements-dev.txt
│  ├─ vercel.json
│  ├─ .env.example
│  └─ tests/
└─ README.md
```

## 本地运行

```powershell
cd backend
# 首次：创建虚拟环境并安装依赖（已建好 .venv 可跳过前两行）
D:\python3_12_10\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt

# 配置密钥：复制 .env.example 为 .env，填入 TOIOTO_API_KEY
Copy-Item .env.example .env

# 启动（本地会自动顺带托管 ../frontend）
.\.venv\Scripts\python.exe -m uvicorn main:app --reload --port 8000
```

打开 <http://127.0.0.1:8000> 即可看到页面和在线 Demo；接口文档在 <http://127.0.0.1:8000/api/docs>。

跑测试：

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/models` | 可选文本模型列表 + 默认模型 |
| POST | `/api/chat` | 对话转发（**需登录**：校验会话 Cookie 与同源 Origin；白名单模型、长度限制、每账号每 10 分钟 20 条 / 每天 100 条 + 每 IP 兜底 30 条/10 分钟；未登录返回 401） |
| GET | `/api/docs` | Swagger 文档 |
| POST | `/api/auth/register` | 注册：校验邮箱/密码/邀请码/勾选条款，写入待验证账号并发送 6 位验证码 |
| POST | `/api/auth/resend-code` | 重新发送验证码（60 秒冷却） |
| POST | `/api/auth/verify-email` | 提交邮箱 + 验证码，验证成功后创建会话（HttpOnly Cookie） |
| POST | `/api/auth/login` | 邮箱 + 密码登录（未验证邮箱返回 403） |
| POST | `/api/auth/logout` | 退出并吊销当前会话 |
| GET | `/api/auth/me` | 当前登录用户信息；未登录返回 `{"user": null}` |

`POST /api/chat` 示例：

```json
{
  "model": "gpt-5.6-luna",
  "messages": [{ "role": "user", "content": "你好" }]
}
```

## 环境变量（backend）

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `TOIOTO_API_KEY` | 是 | — | ToioTo 分组密钥（sk-...） |
| `TOIOTO_BASE_URL` | 否 | `https://api-c.reqtoken.com/v1` | 备用：api-a / api-b |
| `CORS_ORIGINS` | 否 | `*` | 允许的前端来源，逗号分隔；上线后建议收紧到自己的域名 |
| `RATE_LIMIT_PER_10MIN` | 否 | `30` | 每 IP 每 10 分钟对话上限，`0` 为不限 |
| `MAX_TOKENS` | 否 | `512` | 单次回答最大 token 数 |
| `CHAT_MODELS` | 否 | 14 个文本模型 | 逗号分隔的自定义白名单 |
| `DEFAULT_MODEL` | 否 | `gpt-6.3-astra` | 默认模型 |
| `SERVE_FRONTEND` | 否 | 本地 `1` / Vercel `0` | 是否顺带托管 `frontend/` |

## 登录体系（邮箱验证码 + 密码）

- **页面**：`/auth`（`frontend/auth.html`），三个视图：注册（邮箱 / 密码 / 确认密码 / 可选邀请码 / 同意条款）→ 邮箱验证码（6 位、60 秒可重发）→ 登录。首页右上角自动显示「登录」或已登录邮箱 + 退出。
- **会话**：随机 token 写入 HttpOnly Cookie `leo_session`（7 天，生产 HTTPS 下加 `Secure`），数据库只存 SHA-256 摘要。
- **密码**：PBKDF2-HMAC-SHA256，100,000 次迭代 + 16 字节随机盐（Cloudflare Workers 的 WebCrypto 对迭代次数上限为 100,000，不能调高）。
- **验证码**：6 位数字，10 分钟有效、一次性、最多错 5 次；数据库只存 `HMAC-SHA256(AUTH_SECRET, 用途:邮箱:验证码)`。
- **AI 接口鉴权**：`/api/chat` 必须携带有效登录会话（HttpOnly Cookie），否则返回 401；同时校验同源 `Origin` 并做两层限流（D1 按账号：每 10 分钟 20 条、每天 100 条，可用 `CHAT_RATE_LIMIT_PER_10MIN` / `CHAT_RATE_LIMIT_PER_DAY` 调整；内存按 IP：每 10 分钟 30 条，`RATE_LIMIT_PER_10MIN`）。首页未登录时只显示「登录后使用 AI 对话」提示，不渲染输入框；登录/验证成功后支持通过 `next` 参数回到 `/#demo`。
- **防护**：同 IP 每小时最多 30 次发码、同邮箱每天 10 次；登录失败 5 次锁定 15 分钟；写接口校验 `Origin` 同源。
- **数据库（Cloudflare D1，Serverless SQLite）**，表结构见 `worker/migrations/0001_init.sql`：

| 表 | 作用 | 关键字段 |
| --- | --- | --- |
| `users` | 账号 | `email`（唯一、大小写不敏感）、`password_hash`、`status`（pending/active/disabled）、`email_verified_at`、`failed_login_count`、`locked_until`、`invitation_code` |
| `email_verification_codes` | 邮箱验证码 | `email`、`purpose`（register/reset_password）、`code_hash`、`expires_at`、`attempts`、`consumed_at` |
| `sessions` | 登录会话 | `token_hash`（主键）、`user_id`、`user_agent`、`ip_hash`、`expires_at`、`last_seen_at`、`revoked_at` |
| `invitation_codes` | 邀请码 | `code`（唯一）、`max_uses`、`used_count`、`expires_at`；种子邀请码 `LEO2026`（1000 次） |
| `rate_limits` | 接口限流 | `bucket`（主键，如 `send_code:ip:1.2.3.4`）、`window_start`、`count` |

### 登录相关环境变量 / 密钥（worker）

| 名称 | 必填 | 说明 |
| --- | --- | --- |
| `AUTH_SECRET` | 是 | 验证码 HMAC 与 IP 摘要用的签名密钥（`wrangler secret put AUTH_SECRET`，32 字节随机串） |
| `RESEND_API_KEY` | 二选一 | Resend 发信 API key；`MAIL_FROM` 默认 `Leo Portfolio <onboarding@resend.dev>`，该测试发件人只能发给 Resend 账号本人邮箱，要发给任意访客需在 Resend 验证自己的域名 |
| `BREVO_API_KEY` | 二选一 | Brevo 发信 API key；`MAIL_FROM` 填已在 Brevo 验证过的发件邮箱（如 `Leo Hong <leo.hongyc@gmail.com>`），免费版每天 300 封，无需域名即可发给任意访客 |
| `AUTH_DEV_MODE` | 否 | `1` 时**不发真邮件**，验证码直接出现在注册接口响应的 `dev_code` 和页面上，仅用于开发/演示；拿到发信 key 后改成 `0` |
| `REGISTER_ALLOWLIST` | 否 | 注册邮箱白名单（逗号分隔）；配置后仅白名单邮箱可注册（当前生产临时填了站长邮箱，防止开发模式被陌生人注册滥用 AI 接口；配好真实发信后删掉） |

### 上线登录体系

```powershell
cd worker
npx wrangler d1 migrations apply ai-portfolio-db --remote   # 建表（只需做一次）
npx wrangler secret put AUTH_SECRET                         # 粘贴一段随机长字符串
npx wrangler secret put RESEND_API_KEY                      # 或 BREVO_API_KEY（拿到后配置）
npx wrangler deploy                                         # 确认 wrangler.jsonc 里 AUTH_DEV_MODE 为 "0"
```

本地开发：在 `worker/.dev.vars` 中写 `AUTH_DEV_MODE=1` 与 `AUTH_SECRET=local-dev-secret-please-change`，`npx wrangler dev --port 8788` 后访问 <http://127.0.0.1:8788/auth>。

## 上线

### 0）Cloudflare Workers（当前采用 ✅）

`worker/` 目录就是一个 Cloudflare Python Worker：它用 Workers Static Assets 托管 `frontend/`，其余 `/api/*` 请求交给运行在 Python Workers（Pyodide）里的同一个 FastAPI 应用处理，因此前后端同源、不需要单独部署两处。

```powershell
cd worker
uv sync                                   # 本地刷新依赖（虚拟环境 .venv）
uv run pywrangler dev --port 8787         # 本地模拟 Cloudflare 运行环境
uv run pywrangler deploy                  # 部署到 https://ai-portfolio.<你的子域>.workers.dev
npx wrangler secret put TOIOTO_API_KEY    # 写入生产环境密钥（只需做一次）
npx wrangler secret put TOIOTO_BASE_URL   # 可选，默认 https://api-c.reqtoken.com/v1
```

- 生产密钥不写在代码里：`wrangler secret` 或 Dashboard → Worker → Settings → Variables and Secrets。
- 本地开发用 `worker/.dev.vars`（已被 `.gitignore` 忽略）。
- 文档：<https://developers.cloudflare.com/workers/languages/python/>、<https://developers.cloudflare.com/workers/static-assets/>。
- Workers 免费计划：每天 10 万次请求。

### 1）后端 → Vercel（备选）

1. 把本目录推到 GitHub 仓库（先 `git init` + commit + push）。
2. <https://vercel.com/new> → Import 该仓库。
3. **Root Directory** 选 `backend`（框架会自动识别为 FastAPI，其他保持默认）。
4. **Environment Variables** 添加：
   - `TOIOTO_API_KEY` = 你的 sk-...
   - `CORS_ORIGINS` = `https://<你的 pages 域名>.pages.dev`（先用 `*` 也行，拿到正式域名后改回来）
5. Deploy，得到 `https://<project>.vercel.app`。
6. 验证：`GET https://<project>.vercel.app/api/health` 应返回 `{"status":"ok"}`。

### 2）前端 → Cloudflare Pages

1. 打开 `frontend/config.js`，把 `apiBase` 改成上一步的 Vercel 地址（如 `https://ai-portfolio-api.vercel.app`），顺便填好 `name`、`email`、`github`，提交并推送。
2. Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git → 选仓库。
3. Build command 留空，Build output directory 填 `frontend`。
4. Deploy，得到 `https://<project>.pages.dev`。
5. 回 Vercel 把 `CORS_ORIGINS` 改成 `https://<project>.pages.dev`（如有自定义域名一并加上），Redeploy。

### 3）自定义域名（可选）

域名几十元/年；在 Cloudflare 添加域名 → 按提示把域名的 NS 改到 Cloudflare → Pages 项目 → Custom domains → 添加 `www.你的域名` → 再回 Vercel 把新域名加进 `CORS_ORIGINS`。

> 备注：大陆访问 `*.vercel.app` / `*.pages.dev` 的线路偶尔不稳定，绑定自己的域名（走 Cloudflare 节点）会好很多。

## 后续路线（升级路径）

- **DB**：Neon Postgres + pgvector —— 给「检验报告解读 RAG」存文档切块和向量；用 `DATABASE_URL` 环境变量接入，以后可原样搬回自己的服务器。
- **Docker**：需要整体搬到腾讯云轻量时，给 `backend/` 加一个 Dockerfile 即可（依赖都在 requirements.txt 里）。
- **换模型**：改 `TOIOTO_API_KEY` / `TOIOTO_BASE_URL` 即可，代码不用动。