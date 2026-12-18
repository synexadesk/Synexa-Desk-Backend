from langchain_groq import ChatGroq

from app.config import settings
from app.llm.mock_chat_model import MockChatModel
from app.llm.router import get_chat_model


def test_router_defaults_to_mock_chat_model(monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDER", "mock")
    assert isinstance(get_chat_model(), MockChatModel)


def test_router_falls_back_to_mock_if_groq_key_missing(monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDER", "groq")
    monkeypatch.setattr(settings, "GROQ_API_KEY", "")
    assert isinstance(get_chat_model(), MockChatModel)


def test_router_returns_chat_groq_when_enabled_with_key(monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDER", "groq")
    monkeypatch.setattr(settings, "GROQ_API_KEY", "gsk-dummy-test-key")
    monkeypatch.setattr(settings, "GROQ_MODEL", "openai/gpt-oss-120b")

    model = get_chat_model()
    assert isinstance(model, ChatGroq)
    assert model.model_name == "openai/gpt-oss-120b"
    assert model.max_retries == 1
