from collections.abc import Sequence
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage

from app.config import settings
from app.llm.gemini_provider import GeminiProvider
from app.llm.groq_provider import create_groq_chat_model
from app.llm.mock_chat_model import create_mock_chat_model
from app.llm.mock_provider import MockProvider
from app.llm.openai_chat import create_openai_chat_model
from app.llm.openai_provider import OpenAIProvider


def get_llm_provider():
    if settings.OPENAI_API_KEY:
        return OpenAIProvider(settings.OPENAI_API_KEY)
    if settings.GEMINI_API_KEY:
        return GeminiProvider(settings.GEMINI_API_KEY)
    return MockProvider()


def get_chat_model(
    mock_responses: Sequence[AIMessage | str] | None = None,
    provider: str | None = None,
) -> BaseChatModel:
    active = (provider or settings.LLM_PROVIDER).strip().lower()
    if active == "groq" and settings.GROQ_API_KEY:
        return create_groq_chat_model(model=settings.GROQ_MODEL, api_key=settings.GROQ_API_KEY)
    if active == "openai" and settings.OPENAI_API_KEY:
        return create_openai_chat_model(model=settings.OPENAI_MODEL, api_key=settings.OPENAI_API_KEY)
    return create_mock_chat_model(mock_responses)
