"""One place that calls the LLM for every v2 step. Each step has its own model settings (temperature, max output, timeout).
JSON steps use OpenAI structured output (a strict JSON schema), so the answer always fits the schema. The mock model (tests)
answers plain text, which is read as JSON. Any failure returns None plus the error, and the caller decides what that means."""
import json
import re
from typing import Any, Optional, TypeVar

from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage
from pydantic import BaseModel

from app.config import settings
from app.llm.mock_chat_model import create_mock_chat_model

T = TypeVar("T", bound=BaseModel)

# role: (temperature, max output tokens, timeout in seconds)
ROLE_SETTINGS: dict[str, tuple[float, int, float]] = {
    "guard": (0.0, 300, 5.0),
    "understand": (0.0, 300, 5.0),
    "review": (0.0, 300, 8.0),
    "relevance": (0.0, 300, 6.0),
    "policy": (0.0, 400, 8.0),
    "reply": (0.3, 400, 10.0),
    "qa": (0.0, 200, 5.0),
    "summary": (0.2, 500, 15.0),
    "attachment": (0.0, 400, 20.0),
}

_CACHE: dict[str, Any] = {}


def role_model(role: str, configurable: Optional[dict] = None):
    """The model for one step. Tests pass their own (configurable["<role>_model"])."""
    given = (configurable or {}).get(f"{role}_model")
    if given is not None:
        return given
    provider = settings.LLM_PROVIDER.strip().lower()
    if provider == "openai" and settings.OPENAI_API_KEY:
        if role not in _CACHE:
            from langchain_openai import ChatOpenAI

            temperature, max_tokens, timeout = ROLE_SETTINGS[role]
            _CACHE[role] = ChatOpenAI(
                model=settings.OPENAI_MODEL,
                api_key=settings.OPENAI_API_KEY,
                temperature=temperature,
                max_tokens=max_tokens,
                timeout=timeout,
                max_retries=0,
            )
        return _CACHE[role]
    return create_mock_chat_model()


def _usage(message: Any) -> dict[str, int]:
    meta = getattr(message, "usage_metadata", None) or {}
    return {"input": int(meta.get("input_tokens", 0) or 0), "output": int(meta.get("output_tokens", 0) or 0)}


_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _parse(schema: type[T], text: str) -> Optional[T]:
    cleaned = _FENCE.sub("", (text or "").strip())
    try:
        return schema.model_validate(json.loads(cleaned))
    except Exception:
        return None


def call_json(role: str, schema: type[T], system: str, user: str, configurable: Optional[dict] = None) -> tuple[Optional[T], dict[str, int], Optional[str]]:
    """(parsed answer or None, token usage, error text or None)"""
    model = role_model(role, configurable)
    messages: list[BaseMessage] = [SystemMessage(content=system), HumanMessage(content=user)]
    try:
        if type(model).__name__ == "ChatOpenAI":
            structured = model.with_structured_output(schema, method="json_schema", strict=True, include_raw=True)
            result = structured.invoke(messages)
            usage = _usage(result.get("raw"))
            parsed = result.get("parsed")
            if parsed is None:
                return None, usage, f"{role}: the answer did not fit the schema"
            return parsed, usage, None
        answer = model.invoke(messages)
        parsed = _parse(schema, str(getattr(answer, "content", answer)))
        return parsed, _usage(answer), None if parsed is not None else f"{role}: the answer was not valid JSON"
    except Exception as exc:  # timeout, network, provider error
        return None, {"input": 0, "output": 0}, f"{role}: {type(exc).__name__}: {str(exc)[:120]}"


def call_text(role: str, messages: list[BaseMessage], configurable: Optional[dict] = None) -> tuple[Optional[str], dict[str, int], Optional[str]]:
    model = role_model(role, configurable)
    try:
        answer = model.invoke(messages)
        text = str(getattr(answer, "content", answer) or "").strip()
        return (text or None), _usage(answer), None if text else f"{role}: empty answer"
    except Exception as exc:
        return None, {"input": 0, "output": 0}, f"{role}: {type(exc).__name__}: {str(exc)[:120]}"


def model_name() -> str:
    provider = settings.LLM_PROVIDER.strip().lower()
    return settings.OPENAI_MODEL if provider == "openai" and settings.OPENAI_API_KEY else "mock-chat"
