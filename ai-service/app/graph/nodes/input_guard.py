from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from app.guardrails.injection import check_prompt_injection
from app.guardrails.pii import mask_sensitive_data
from app.graph.state import ReplyState

MAX_HISTORY_MESSAGES = 10


def _build_initial_messages(history: list[dict], masked_message: str) -> list[BaseMessage]:
    lc_messages: list[BaseMessage] = []
    for item in history[-MAX_HISTORY_MESSAGES:]:
        text = mask_sensitive_data(item.get("text", ""))
        sender = item.get("from") or item.get("sender") or "customer"
        if sender == "customer":
            lc_messages.append(HumanMessage(content=text))
        else:
            lc_messages.append(AIMessage(content=text))

    if masked_message and (not lc_messages or lc_messages[-1].content != masked_message):
        lc_messages.append(HumanMessage(content=masked_message))
    return lc_messages


def input_guard_node(state: ReplyState) -> dict:
    raw_message = state.get("message") or ""
    injection = check_prompt_injection(raw_message)
    masked = mask_sensitive_data(raw_message)
    history = state.get("history") or []

    return {
        "input_guard_passed": injection.passed,
        "input_guard_reason": injection.reason,
        "masked_message": masked,
        "messages": _build_initial_messages(history, masked),
    }
