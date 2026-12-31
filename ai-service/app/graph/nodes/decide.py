import json
import re

from app.graph.order_details import numbered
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
    ORDER_NOT_FOUND,
    ORDER_NOT_FOUND_EMAILS,
    RESOLUTION_MESSAGE,
)
from app.prompts.fixed_texts import localized
from app.schemas.reply import Outcome
from app.tools.guard import broken_tool


def _order_not_found(tools_used: list[dict]) -> dict | None:
    """The last find_order result when no order matches (not when we only still need to ask which email)"""
    for item in reversed(tools_used):
        if item.get("name") != "find_order" or not item.get("ok"):
            continue
        try:
            result = json.loads(item.get("output") or "{}")
        except ValueError:
            return None
        return result if result.get("found") is False and not result.get("needs_email") else None
    return None


# The reply tells the customer the team will take care of it ("I will forward your request to the team")
_TEAM_PROMISE = re.compile(
    r"\bforward(?:ed|ing)?\b"
    r"|\bpass(?:ed|ing)?\s+(?:it|this|that|your\s+\w+)\s+(?:on|along|to)\b"
    r"|\b(?:send|sent|sending)\s+(?:it|this|that|your\s+\w+)\s+to\s+(?:the|our)\s+team\b"
    r"|\b(?:the|our)\s+team\s+will\s+(?:review|look|check|confirm|process|handle)\b"
    r"|\bteam\s+ko\s+(?:bhej|forward)"
    r"|ٹیم\s+کو",
    re.IGNORECASE,
)
_LOOK_FORWARD = re.compile(r"\blook(?:ing)?\s+forward\b", re.IGNORECASE)  # "I look forward to …" is no promise


def _promises_the_team(text: str) -> bool:
    return bool(_TEAM_PROMISE.search(_LOOK_FORWARD.sub("", text)))


def _made_a_suggestion(tools_used: list[dict]) -> bool:
    """A cancel or refund suggestion was saved for the team (the tool ran and its answer says ok)"""
    for item in tools_used:
        if not str(item.get("name", "")).startswith("suggest_") or not item.get("ok"):
            continue
        try:
            if json.loads(item.get("output") or "{}").get("ok"):
                return True
        except ValueError:
            continue
    return False


def decide_node(state: ReplyState) -> dict:
    language = state.get("language") or "en"  # our own fixed texts follow the customer's language
    handoff_text = localized(language, "handoff", HANDOFF_MESSAGE)
    if not state.get("input_guard_passed", True):
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": INJECTION_HANDOFF_MESSAGE}

    if state.get("route_target") == RouteTarget.HANDED_OFF.value:
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": handoff_text}

    tools_used = state.get("tools_used") or []
    # A tool broke (took too long, or failed): a person takes the chat at once, also when replies are not reviewed.
    # Nest writes the reason in a note for the team, with a Retry button.
    broken = broken_tool(tools_used)
    if broken:
        return {"outcome": Outcome.ERROR.value, "final_text": handoff_text, "error": broken}

    if any(item.get("name") == "handoff_to_human" and item.get("ok") for item in tools_used):
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": state.get("draft_answer") or handoff_text}

    # No order matches: always the same fixed answer (just placed? try in 5 minutes, otherwise check the details). Never a hand-off for this.
    not_found = _order_not_found(tools_used)
    if not_found is not None:
        text = localized(language, "order_not_found", ORDER_NOT_FOUND)
        if not_found.get("other_emails"):
            text += "\n\n" + localized(language, "order_not_found_emails", ORDER_NOT_FOUND_EMAILS).format(emails=numbered(not_found["other_emails"]))
        review_on = bool((state.get("assistant") or {}).get("review_on"))
        return {"outcome": (Outcome.DRAFTED if review_on else Outcome.REPLIED).value, "final_text": text}

    if not state.get("output_guard_passed", True):
        draft = state.get("draft_answer") or handoff_text
        return {"outcome": Outcome.DRAFTED.value, "final_text": draft}

    # The AI told the customer the team will take care of it, but saved no suggestion for the team and did not hand the chat over:
    # nobody would ever see it. A person takes the chat instead, so the promise is kept.
    if _promises_the_team(state.get("draft_answer") or "") and not _made_a_suggestion(tools_used):
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": handoff_text}

    if state.get("tool_calls_count", 0) >= MAX_TOOL_CALLS and not state.get("draft_answer"):
        return {"outcome": Outcome.DRAFTED.value, "final_text": handoff_text}

    if state.get("intent") == "resolved":
        return {"outcome": Outcome.RESOLVED.value, "final_text": state.get("draft_answer") or localized(language, "resolution", RESOLUTION_MESSAGE)}

    confidence = state.get("confidence", 0.0)
    if any(item.get("ok") for item in tools_used):
        confidence = max(confidence, 0.85)

    if confidence < CONFIDENCE_MIN_DRAFT:
        return {"outcome": Outcome.HANDED_OFF.value, "final_text": handoff_text}

    review_on = bool((state.get("assistant") or {}).get("review_on"))
    if review_on or confidence < CONFIDENCE_AUTO_REPLY:
        return {"outcome": Outcome.DRAFTED.value, "final_text": state.get("draft_answer", "")}

    return {"outcome": Outcome.REPLIED.value, "final_text": state.get("draft_answer", "")}
