import pytest

from app.config import settings


@pytest.fixture(autouse=True)
def _force_mock_llm_in_tests(monkeypatch):
    # Ensure unit tests never make real network calls even if .env sets LLM_PROVIDER=groq.
    monkeypatch.setattr(settings, "LLM_PROVIDER", "mock")
