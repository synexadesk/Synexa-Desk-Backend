from langchain_core.runnables import RunnableConfig

from app.graph.state import ReplyState
from app.graph.ticket_triage import triage_by_rules, triage_with_llm, wants_llm
from app.llm.router import get_chat_model


def triage_node(state: ReplyState, config: RunnableConfig) -> dict:
    """Which topic is this message about and how urgent is it? The answer goes back to Nest, which puts the label and
    the priority on the ticket (and only there: this node changes nothing itself, so the Playground can show it safely)."""
    text = state.get("masked_message") or ""
    rules = triage_by_rules(text, state.get("intent", ""), state.get("sentiment", "neutral"), state.get("language", "en"))
    if not wants_llm(rules, text):
        return {"triage": rules}

    model = (config.get("configurable") or {}).get("triage_model") or get_chat_model()
    return {"triage": triage_with_llm(model, text, rules)}
