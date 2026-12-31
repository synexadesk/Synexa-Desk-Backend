import re

from langchain_core.runnables import RunnableConfig

from app.graph.language import EN
from app.graph.state import ReplyState
from app.guardrails.injection import looks_like_prompt_injection
from app.llm.router import get_chat_model
from app.vector.local_store import Source, search_knowledge

NO_KNOWLEDGE_CONFIDENCE = 0.55
TOP_K = 4
MIN_WORDS_TO_TRANSLATE = 2

# The knowledge (FAQs, documents) is written in English and found by shared words. A Roman Urdu or Urdu question shares
# none, so it is first turned into a short English search query.
SEARCH_QUERY_PROMPT = """Rewrite the customer's message (Urdu, or Roman Urdu = Urdu in English letters) as a short English search query for a help centre.
Keep product, plan and channel names as they are. Reply with the query only: no quotes, no explanation."""

# A greeting or a thank-you needs no knowledge, so finding nothing is no reason to doubt the answer.
_SMALL_TALK = re.compile(
    r"^\W*(?:hi+|hello+|hey+|hola|salam|salaam|assalam(?:u|o)?\s*(?:alaikum|o\s*alaikum)?|aoa|thanks?(?:\s+you)?|thank\s+you|shukriya|shukria|ok(?:ay)?|good\s+(?:morning|evening|afternoon)|bye)\W*(?:there|team|sir|madam)?\W*$"
    r"|^\W*(?:سلام|السلام\s+علیکم|شکریہ|ہیلو)\W*$",
    re.IGNORECASE,
)


def english_search_query(model, text: str) -> str:
    """A short English query for a non-English message. Any trouble gives "" (the search then uses the original words only)."""
    try:
        answer = model.invoke([("system", SEARCH_QUERY_PROMPT), ("human", text[:500])])
        query = str(getattr(answer, "content", answer)).strip().strip("\"'")
        return query[:200] if query and "\n" not in query else ""
    except Exception:
        return ""


def _best(found: list[Source]) -> list[Source]:
    """The same passage can be found by both queries: keep the better score once."""
    unique: dict[tuple[str, str], Source] = {}
    for src in found:
        key = (src.source_id, src.text)
        if key not in unique or src.score > unique[key].score:
            unique[key] = src
    return sorted(unique.values(), key=lambda src: src.score, reverse=True)[:TOP_K]


def retrieve_node(state: ReplyState, config: RunnableConfig) -> dict:
    configurable = config.get("configurable") or {}
    vector_store = configurable.get("vector_store")
    store_id = (state.get("store") or {}).get("id", "")
    question = state.get("masked_message") or state.get("message") or ""
    assistant_id = (state.get("assistant") or {}).get("id")  # only this assistant's FAQs and documents

    found = search_knowledge(store_id=store_id, question=question, store=vector_store, assistant_id=assistant_id)
    language = state.get("language") or EN
    if language != EN and len(question.split()) >= MIN_WORDS_TO_TRANSLATE:
        model = configurable.get("triage_model") or get_chat_model()
        english = english_search_query(model, question)
        if english:
            found = _best(found + search_knowledge(store_id=store_id, question=english, store=vector_store, assistant_id=assistant_id))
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
    small_talk = bool(_SMALL_TALK.match(question.strip()))
    if not retrieved_docs and not small_talk and not state.get("scenario_instruction") and state.get("intent") != "resolved":
        updates["confidence"] = min(state.get("confidence", NO_KNOWLEDGE_CONFIDENCE), NO_KNOWLEDGE_CONFIDENCE)
    return updates
