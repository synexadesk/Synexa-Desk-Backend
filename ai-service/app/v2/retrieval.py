"""K1 (find knowledge) and S (scenario search). One embedding call for all queries of a run, then Nest's hybrid search
(meaning + words, inside the store's row-level security). Nest unreachable: the old local keyword index is used instead."""
import re
from typing import Any, Optional

from app.tools.nest_client import NestClient, NestClientError
from app.v2.embeddings import embed_texts

ANSWER_TOP_K = 5
POLICY_TOP_K = 5
SCENARIO_TOP_K = 2
POLICY_QUERIES = {
    "cancel": "cancellation policy time limit conditions shipped orders",
    "refund": "refund and return policy time limit conditions final sale",
    "damaged_item": "damaged or wrong item policy report photo replacement refund",
}


def _local_answer(store_id: str, question: str, assistant_id: Optional[str]) -> list[dict]:
    from app.vector.local_store import search_knowledge

    found = search_knowledge(store_id=store_id, question=question, top_k=ANSWER_TOP_K, assistant_id=assistant_id)
    return [{"chunk_id": f"{s.source_id}#{i}", "source_id": s.source_id, "kind": "faq", "title": s.title, "heading": "", "content": s.text, "score": s.score} for i, s in enumerate(found)]


def _local_scenarios(scenarios: list[dict], text: str) -> list[dict]:
    words = set(re.findall(r"[a-z]{4,}", (text or "").lower()))
    scored = []
    for sc in scenarios:
        hay = set(re.findall(r"[a-z]{4,}", f"{sc.get('title', '')} {sc.get('description', '')}".lower()))
        overlap = len(words & hay)
        if overlap and sc.get("id"):
            scored.append((overlap, {"chunk_id": f"s-{sc['id']}", "source_id": sc["id"], "kind": "scenario", "title": sc.get("title", ""), "heading": "", "content": sc.get("description", ""), "score": overlap}))
    return [hit for _, hit in sorted(scored, key=lambda x: -x[0])[:SCENARIO_TOP_K]]


def retrieve(state: dict, configurable: dict, *, want_answer: bool, policy_for: Optional[str], want_scenarios: bool) -> dict[str, Any]:
    store_id = (state.get("store") or {}).get("id", "")
    assistant = state.get("assistant") or {}
    assistant_id = assistant.get("id")
    search_text = ((state.get("understand") or {}).get("search") or "").strip() or (state.get("message") or "")[:300]
    nest = configurable.get("nest_client") or NestClient()
    embedder = configurable.get("embedder") or embed_texts

    queries: list[tuple[str, str, list[str], int]] = []
    if want_answer:
        queries.append(("answer", search_text, ["faq", "document"], ANSWER_TOP_K))
    if policy_for in POLICY_QUERIES:
        queries.append(("policy", POLICY_QUERIES[policy_for], ["faq", "document"], POLICY_TOP_K))
    if policy_for == "refund":  # an unshipped order's refund goes on as a cancellation (flow.lanes), so its policy is needed too
        queries.append(("policy", POLICY_QUERIES["cancel"], ["faq", "document"], POLICY_TOP_K))
    if want_scenarios and assistant.get("scenarios"):
        queries.append(("scenario", search_text, ["scenario"], SCENARIO_TOP_K))
    out: dict[str, Any] = {"answer_chunks": [], "policy_chunks": [], "scenario_hits": [], "errors": [], "queries": [q[1] for q in queries]}
    if not queries or not store_id:
        return out

    vectors = embedder([q[1] for q in queries]) if assistant_id else None
    for i, (purpose, text, kinds, top_k) in enumerate(queries):
        hits: list[dict] = []
        try:
            if not assistant_id:
                raise NestClientError("no assistant id")
            hits = nest.knowledge_search(store_id=store_id, assistant_id=assistant_id, query=text, embedding=vectors[i] if vectors else None, kinds=kinds, top_k=top_k)
        except (NestClientError, AttributeError) as exc:
            out["errors"].append(f"{purpose}: {exc}")
            if purpose == "scenario":
                hits = _local_scenarios(assistant.get("scenarios") or [], text)
            else:
                hits = _local_answer(store_id, text, assistant_id)
        key = {"answer": "answer_chunks", "policy": "policy_chunks", "scenario": "scenario_hits"}[purpose]
        seen = {h.get("chunk_id") or h.get("content") for h in out[key]}
        out[key] = out[key] + [h for h in hits if (h.get("chunk_id") or h.get("content")) not in seen]  # two policy searches (refund + cancel): no doubles
    return out
