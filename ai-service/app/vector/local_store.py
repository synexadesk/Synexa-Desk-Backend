from dataclasses import dataclass
import json
from pathlib import Path
import re
from typing import Any, Optional

from app.vector.chunking import chunk_text

MAX_CHUNK_CHARS = 500
DEFAULT_DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "knowledge"
_TOKEN_RE = re.compile(r"[a-z0-9]{2,}")
_SAFE_STORE_ID_RE = re.compile(r"[^A-Za-z0-9_.-]")


@dataclass(frozen=True)
class Source:
    title: str
    text: str
    score: float
    source_id: str


def _stem(word: str) -> str:
    """A plain plural ends in "s": price / prices, store / stores. Both sides are cut the same way."""
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def _tokenize(text: str) -> set[str]:
    return {_stem(word) for word in _TOKEN_RE.findall(text.lower())}


def _score_chunk(query: str, query_tokens: set[str], text: str, title: str = "") -> float:
    if not query_tokens:
        return 0.0
    haystack = f"{title} {text}".strip()
    chunk_tokens = _tokenize(haystack)
    if not chunk_tokens:
        return 0.0
    overlap = len(query_tokens & chunk_tokens)
    if overlap == 0:
        return 0.0
    score = overlap / len(query_tokens)
    if query.strip().lower() in haystack.lower():
        score += 0.25
    return round(min(score, 1.0), 4)


def _trim_text(text: str, max_chars: int = MAX_CHUNK_CHARS) -> str:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[: max_chars - 3].rstrip() + "..."


class LocalVectorStore:
    """Disk-backed per-store knowledge index (one JSON file per store_id)."""

    def __init__(self, data_dir: Optional[Path] = None):
        self.data_dir = Path(data_dir) if data_dir else DEFAULT_DATA_DIR
        self._cache: dict[str, list[dict[str, Any]]] = {}

    def _store_path(self, store_id: str) -> Path:
        safe_id = _SAFE_STORE_ID_RE.sub("_", store_id.strip())
        if not safe_id or safe_id in {".", ".."}:
            raise ValueError("Invalid store_id")
        return self.data_dir / f"{safe_id}.json"

    def _load(self, store_id: str) -> list[dict[str, Any]]:
        if store_id in self._cache:
            return self._cache[store_id]
        path = self._store_path(store_id)
        if not path.exists():
            self._cache[store_id] = []
            return self._cache[store_id]
        self._cache[store_id] = json.loads(path.read_text(encoding="utf-8"))
        return self._cache[store_id]

    def _save(self, store_id: str, records: list[dict[str, Any]]) -> None:
        path = self._store_path(store_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
        self._cache[store_id] = records

    def index_document(
        self,
        store_id: str,
        doc_id: str,
        content: str,
        title: str = "",
        metadata: Optional[dict[str, Any]] = None,
    ) -> int:
        existing = [item for item in self._load(store_id) if item.get("doc_id") != doc_id]
        chunks = chunk_text(content)
        doc_title = title or (metadata or {}).get("title") or doc_id
        for idx, chunk in enumerate(chunks):
            existing.append({
                "doc_id": doc_id,
                "chunk_id": f"{doc_id}#{idx}",
                "title": doc_title,
                "text": chunk,
                "metadata": metadata or {},
            })
        self._save(store_id, existing)
        return len(chunks)

    def delete_document(self, store_id: str, doc_id: str) -> int:
        records = self._load(store_id)
        remaining = [item for item in records if item.get("doc_id") != doc_id]
        removed = len(records) - len(remaining)
        if removed:
            self._save(store_id, remaining)
        return removed

    def search(self, store_id: str, query: str, top_k: int = 4, assistant_id: Optional[str] = None) -> list[Source]:
        """assistant_id: only that assistant's FAQs and documents (each assistant has its own knowledge)."""
        query_tokens = _tokenize(query)
        scored: list[Source] = []
        for item in self._load(store_id):
            if assistant_id and (item.get("metadata") or {}).get("assistant_id") != assistant_id:
                continue
            score = _score_chunk(query, query_tokens, item.get("text", ""), item.get("title", ""))
            if score <= 0:
                continue
            scored.append(
                Source(
                    title=item.get("title", item.get("doc_id", "")),
                    text=_trim_text(item.get("text", "")),
                    score=score,
                    source_id=item.get("doc_id", ""),
                )
            )
        scored.sort(key=lambda src: src.score, reverse=True)
        return scored[:top_k]


local_store = LocalVectorStore()


def search_knowledge(
    store_id: str,
    question: str,
    top_k: int = 4,
    store: Optional[LocalVectorStore] = None,
    assistant_id: Optional[str] = None,
) -> list[Source]:
    # Keeps one stable interface so Pinecone or pgvector embeddings can plug in later.
    # assistant_id: only that assistant's knowledge; None = the whole store (e.g. an admin search)
    if not store_id or not question.strip():
        return []
    active_store = store or local_store
    return active_store.search(store_id=store_id, query=question, top_k=top_k, assistant_id=assistant_id)
