from langchain_core.runnables import RunnableConfig

from app.graph.state import ReplyState
from app.guardrails.injection import looks_like_prompt_injection
from app.vector.local_store import search_knowledge

NO_KNOWLEDGE_CONFIDENCE = 0.55


def retrieve_node(state: ReplyState, config: RunnableConfig) -> dict:
    configurable = config.get("configurable") or {}
    vector_store = configurable.get("vector_store")
    store_id = (state.get("store") or {}).get("id", "")
    question = state.get("masked_message") or state.get("message") or ""
    assistant_id = (state.get("assistant") or {}).get("id")  # only this assistant's FAQs and documents

    found = search_knowledge(store_id=store_id, question=question, store=vector_store, assistant_id=assistant_id)
    safe_sources = [src for src in found if not looks_like_prompt_injection(src.text)]

    retrieved_docs = [
        {"id": src.source_id, "title": src.title, "content": src.text, "score": src.score}
        for src in safe_sources
    ]
    sources = [
        {"type": "knowledge", "id": src.source_id, "title": src.title}
        for src in safe_sources
    ]

    updates: dict = {"retrieved_docs": retrieved_docs, "sources": sources}
    if not retrieved_docs and not state.get("scenario_instruction") and state.get("intent") != "resolved":
        updates["confidence"] = min(state.get("confidence", NO_KNOWLEDGE_CONFIDENCE), NO_KNOWLEDGE_CONFIDENCE)
    return updates
