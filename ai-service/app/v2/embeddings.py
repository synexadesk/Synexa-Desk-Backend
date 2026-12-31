"""Embeddings: a text turned into 1536 numbers, so texts with the same meaning end up close together (pgvector search).
No OpenAI key, or the mock provider (tests): no embedding at all, and the search falls back to keywords only."""
from typing import Optional

from app.config import settings

EMBED_MODEL = "text-embedding-3-small"
EMBED_DIMENSIONS = 1536
MAX_INPUT_CHARS = 8000  # one chunk or one query; longer text is cut (the model takes about 8000 tokens)


def embeddings_enabled() -> bool:
    return bool(settings.OPENAI_API_KEY) and settings.LLM_PROVIDER.strip().lower() != "mock"


def embed_texts(texts: list[str]) -> Optional[list[list[float]]]:
    """One embedding per text, in the same order. None when embeddings are off or the call fails (keyword search still works)."""
    if not texts or not embeddings_enabled():
        return None
    try:
        from openai import OpenAI

        client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=10.0, max_retries=1)
        response = client.embeddings.create(model=EMBED_MODEL, input=[t[:MAX_INPUT_CHARS] or " " for t in texts])
        return [item.embedding for item in sorted(response.data, key=lambda d: d.index)]
    except Exception:
        return None


def embed_query(text: str) -> Optional[list[float]]:
    found = embed_texts([text])
    return found[0] if found else None
