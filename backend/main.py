"""AI Portfolio API — FastAPI 入口。

Vercel 的 Python 运行时会自动查找本文件里名为 ``app`` 的 FastAPI 实例。
本地运行：  python -m uvicorn main:app --reload --port 8000
"""
from __future__ import annotations

import os
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Deque, Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from config import get_settings
from llm import UpstreamError, chat_completion

settings = get_settings()

app = FastAPI(
    title="AI Portfolio API",
    version="0.1.0",
    description="个人作品集站点后端：模型列表与对话演示。",
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    redoc_url=None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# ---------------------------------------------------------------------------
# 简单的内存限流：每个 IP 每 10 分钟最多 N 次对话请求（公开演示防刷）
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


def _check_rate_limit(ip: str) -> None:
    limit = settings.rate_limit_per_10min
    if limit <= 0:
        return
    now = time.monotonic()
    queue = _hits[ip]
    while queue and now - queue[0] > _WINDOW_SECONDS:
        queue.popleft()
    if len(queue) >= limit:
        raise HTTPException(status_code=429, detail="请求太频繁了，休息几分钟再试试。")
    queue.append(now)
    # 防止字典无限增长
    if len(_hits) > 5000:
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


# ---------------------------------------------------------------------------
# 路由
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "service": "ai-portfolio-api",
        "version": app.version,
        "time": int(time.time()),
    }


@app.get("/api/models")
async def list_models() -> dict[str, object]:
    return {"default": settings.default_model, "models": list(settings.chat_models)}


@app.post("/api/chat", response_model=ChatResponse)
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    _check_rate_limit(_client_ip(request))

    model = payload.model or settings.default_model
    if model not in settings.chat_models:
        raise HTTPException(status_code=400, detail=f"不支持的模型：{model}")
    if payload.messages[-1].role != "user":
        raise HTTPException(status_code=400, detail="最后一条消息必须来自用户。")
    if not settings.toioto_api_key:
        raise HTTPException(status_code=503, detail="服务端尚未配置模型密钥（TOIOTO_API_KEY）。")

    messages = [{"role": "system", "content": settings.system_prompt}]
    messages += [{"role": m.role, "content": m.content} for m in payload.messages]

    try:
        result = await chat_completion(
            base_url=settings.toioto_base_url,
            api_key=settings.toioto_api_key,
            model=model,
            messages=messages,
            temperature=payload.temperature,
            max_tokens=settings.max_tokens,
            timeout=settings.upstream_timeout,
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
# 本地开发时顺手托管 frontend/（在 Vercel 上不会启用）
# ---------------------------------------------------------------------------
_serve_frontend = os.environ.get("SERVE_FRONTEND", "0" if os.environ.get("VERCEL") else "1") == "1"
_frontend_dir = Path(__file__).resolve().parent.parent / "frontend"
if _serve_frontend and _frontend_dir.is_dir():
    app.mount("/", StaticFiles(directory=str(_frontend_dir), html=True), name="frontend")