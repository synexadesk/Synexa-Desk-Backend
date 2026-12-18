from app.graph.state import (
    CONFIDENCE_AUTO_REPLY,
    CONFIDENCE_MIN_DRAFT,
    MAX_TOOL_CALLS,
    ReplyState,
    RouteTarget,
)
from app.prompts.captain import (
    HANDOFF_MESSAGE,
    INJECTION_HANDOFF_MESSAGE,
    RESOLUTION_MESSAGE,
)
from app.schemas.reply import Outcome


def decide_node(state: ReplyState) -> dict:
    if not state.get("input_guard_passed", True):
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": INJECTION_HANDOFF_MESSAGE}

    if state.get("route_target") == RouteTarget.HANDED_OFF.value:
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": HANDOFF_MESSAGE}

    tools_used = state.get("tools_used") or []
    if any(item.get("name") == "handoff_to_human" and item.get("ok") for item in tools_used):
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": state.get("draft_answer") or HANDOFF_MESSAGE}

    if not state.get("output_guard_passed", True):
        draft = state.get("draft_answer") or HANDOFF_MESSAGE
        return {"outcome": Outcome.DRAFTED.value, "final_text": draft}

    if state.get("tool_calls_count", 0) >= MAX_TOOL_CALLS and not state.get("draft_answer"):
        return {"outcome": Outcome.DRAFTED.value, "final_text": HANDOFF_MESSAGE}

    if state.get("intent") == "resolved":
        return {"outcome": Outcome.RESOLVED.value, "final_text": state.get("draft_answer") or RESOLUTION_MESSAGE}

    confidence = state.get("confidence", 0.0)
    if any(item.get("ok") for item in tools_used):
        confidence = max(confidence, 0.85)

    if confidence < CONFIDENCE_MIN_DRAFT:
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": HANDOFF_MESSAGE}

    review_on = bool((state.get("assistant") or {}).get("review_on"))
    if review_on or confidence < CONFIDENCE_AUTO_REPLY:
        return {"outcome": Outcome.DRAFTED.value, "final_text": state.get("draft_answer", "")}

    return {"outcome": Outcome.REPLIED.value, "final_text": state.get("draft_answer", "")}
