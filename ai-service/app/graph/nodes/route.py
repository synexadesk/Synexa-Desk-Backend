import re
from typing import Optional

from app.graph.order_details import last_assistant_said, pick_number
from app.graph.state import ReplyState, RouteTarget
from app.prompts.captain import DEFAULT_EMAIL_QUESTION_STARTS

_HANDOFF_INTENTS = frozenset({"human_handoff", "sensitive_topic"})


def _find_matching_scenario(text: str, scenarios: list[dict]) -> Optional[dict]:
    words = set(re.findall(r"[a-z0-9]{3,}", text.lower()))
    if not words:
        return None

    for scenario in scenarios:
        haystack = f"{scenario.get('title', '')} {scenario.get('description', '')}".lower()
        scenario_words = set(re.findall(r"[a-z0-9]{3,}", haystack))
        if len(words & scenario_words) >= 1 and scenario.get("instruction"):
            return scenario
    return None


def route_node(state: ReplyState) -> dict:
    intent = state.get("intent", "")
    sentiment = state.get("sentiment", "neutral")
    if intent in _HANDOFF_INTENTS or sentiment == "very_negative":
        return {"route_target": RouteTarget.HANDED_OFF.value}

    # The customer is answering "which email should I use by default?" with a number
    if last_assistant_said(state.get("messages") or [], DEFAULT_EMAIL_QUESTION_STARTS) and pick_number(state.get("masked_message") or ""):
        return {"route_target": RouteTarget.DEFAULT_EMAIL.value}

    scenarios = (state.get("assistant") or {}).get("scenarios") or []
    matched = _find_matching_scenario(state.get("masked_message", ""), scenarios)
    if intent == "order_status" and (state.get("store") or {}).get("orders_enabled", True):
        # First the order number and the email; a matching scenario is used after that
        return {"route_target": RouteTarget.ORDER_DETAILS.value, "matched_scenario": matched}
    if matched:
        return {"route_target": RouteTarget.SCENARIO.value, "matched_scenario": matched}

    return {"route_target": RouteTarget.RETRIEVE.value}
