"""Thin async client for the ToioTo OpenAI-compatible gateway."""
from __future__ import annotations

import time
from typing import Any

import httpx


class UpstreamError(RuntimeError):
    """The model gateway returned a non-2xx response."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _error_text(resp: httpx.Response) -> str:
    try:
        body = resp.json()
    except ValueError:
        return (resp.text or "").strip()[:300] or f"HTTP {resp.status_code}"
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(error, dict):
        return str(error.get("message") or error)[:300]
    if error:
        return str(error)[:300]
    return (resp.text or "").strip()[:300] or f"HTTP {resp.status_code}"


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
    timeout: float = 50.0,
) -> dict[str, Any]:
    """POST /chat/completions and normalise the useful fields."""
    started = time.perf_counter()
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        # 网关会拦截默认的 Python-urllib User-Agent，这里显式带上
        "User-Agent": "ai-portfolio-api/0.1",
    }
    payload = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=10.0)) as client:
        resp = await client.post(f"{base_url.rstrip('/')}/chat/completions", headers=headers, json=payload)
    latency_ms = int((time.perf_counter() - started) * 1000)
    if resp.status_code >= 400:
        raise UpstreamError(resp.status_code, _error_text(resp))

    data = resp.json()
    choices = data.get("choices") or [{}]
    message = choices[0].get("message") or {}
    usage = data.get("usage") or {}
    return {
        "content": _content_text(message).strip(),
        "model": data.get("model") or model,
        "usage": {str(k): int(v) for k, v in usage.items() if isinstance(v, (int, float))},
        "latency_ms": latency_ms,
    }