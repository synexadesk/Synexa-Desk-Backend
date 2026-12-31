from langchain_core.runnables import RunnableConfig

from app.graph.order_details import pick_number
from app.graph.state import ReplyState
from app.prompts.captain import DEFAULT_EMAIL_DONE, DEFAULT_EMAIL_UNKNOWN
from app.prompts.fixed_texts import localized
from app.tools.nest_client import NestClient


def default_email_node(state: ReplyState, config: RunnableConfig) -> dict:
    """The customer answered "which email should I use by default?" (a number): save it, no LLM involved."""
    configurable = config.get("configurable") or {}
    client = configurable.get("nest_client") or NestClient()
    choice = pick_number(state.get("masked_message") or "")
    ticket = state.get("ticket") or {}
    language = state.get("language") or "en"
    answer = localized(language, "default_email_unknown", DEFAULT_EMAIL_UNKNOWN)
    if choice and ticket.get("id") and not ticket.get("playground"):
        result = client.set_default_email((state.get("store") or {}).get("id", ""), str(ticket["id"]), choice)
        if result.get("ok"):
            answer = localized(language, "default_email_done", DEFAULT_EMAIL_DONE).format(email=result.get("email", ""))
    return {"draft_answer": answer, "output_guard_passed": True, "confidence": 0.9}
