"""Thin async client for the ToioTo OpenAI-compatible gateway (Cloudflare Worker build).

Cloudflare Python Workers run on Pyodide, whose ``ssl`` module cannot do TLS, so
``httpx``/``urllib`` cannot open HTTPS connections.  We therefore use the
Workers runtime ``fetch`` (``workers.fetch``), which talks to the network
through the Cloudflare edge on our behalf.
"""
from __future__ import annotations

import json
import time
from typing import Any

from workers import fetch


class UpstreamError(RuntimeError):
    """The model gateway returned a non-2xx response."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _error_text(status_code: int, text: str) -> str:
    try:
        body = json.loads(text)
    except ValueError:
        return (text or "").strip()[:300] or f"HTTP {status_code}"
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict):
        return str(error.get("message") or error)[:300]
    if error:
        return str(error)[:300]
    return (text or "").strip()[:300] or f"HTTP {status_code}"


def _content_text(message: dict[str, Any]) -> str:
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text":
                parts.append(str(part.get("text", "")))
        return "".join(parts)
    return ""


async def chat_completion(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, str]],
    temperature: float = 0.7,
    max_tokens: int = 512,
    timeout: float = 55.0,
) -> dict[str, Any]:
    """POST /chat/completions and normalise the useful fields."""
    started = time.perf_counter()
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        # 网关会拦截默认的 Python-urllib User-Agent，这里显式带上
        "User-Agent": "ai-portfolio-worker/0.1",
    }
    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    resp = await fetch(
        f"{base_url.rstrip('/')}/chat/completions",
        method="POST",
        headers=headers,
        body=json.dumps(payload),
    )
    latency_ms = int((time.perf_counter() - started) * 1000)
    text = await resp.text()
    status = int(resp.status)
    if status >= 400:
        raise UpstreamError(status, _error_text(status, text))

    data = json.loads(text)
    choices = data.get("choices") or [{}]
    message = choices[0].get("message") or {}
    usage = data.get("usage") or {}
    return {
        "content": _content_text(message).strip(),
        "model": data.get("model") or model,
        "usage": {str(k): int(v) for k, v in usage.items() if isinstance(v, (int, float))},
        "latency_ms": latency_ms,
    }