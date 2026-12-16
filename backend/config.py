"""Application settings, read from environment variables.

Local development reads ``backend/.env`` (if present); on Vercel the variables
are configured in Project Settings -> Environment Variables.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv

# 本地开发：自动读取 backend/.env（文件不存在则忽略）
load_dotenv(Path(__file__).resolve().parent / ".env")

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


def _csv(name: str, default: str = "") -> tuple[str, ...]:
    raw = os.environ.get(name, default)
    return tuple(part.strip() for part in raw.split(",") if part.strip())


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)))
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    toioto_base_url: str
    toioto_api_key: str
    chat_models: tuple[str, ...]
    default_model: str
    cors_origins: tuple[str, ...]
    rate_limit_per_10min: int
    max_tokens: int
    upstream_timeout: float
    system_prompt: str


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    models = _csv("CHAT_MODELS") or DEFAULT_CHAT_MODELS
    default_model = os.environ.get("DEFAULT_MODEL", "").strip()
    if default_model not in models:
        default_model = models[0]
    return Settings(
        toioto_base_url=os.environ.get("TOIOTO_BASE_URL", DEFAULT_BASE_URL).rstrip("/"),
        toioto_api_key=os.environ.get("TOIOTO_API_KEY", "").strip(),
        chat_models=models,
        default_model=default_model,
        cors_origins=_csv("CORS_ORIGINS", "*"),
        rate_limit_per_10min=_int("RATE_LIMIT_PER_10MIN", 30),
        max_tokens=_int("MAX_TOKENS", 512),
        upstream_timeout=float(os.environ.get("UPSTREAM_TIMEOUT", "55")),
        system_prompt=os.environ.get("SYSTEM_PROMPT", DEFAULT_SYSTEM_PROMPT),
    )