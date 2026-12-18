def determine_decision(guard_result: dict, confidence: float, sentiment: str) -> str:
    if not guard_result.get("passed") or sentiment == "negative":
        return "HANDOFF"
    if confidence >= 0.9:
        return "AUTO_SEND"
    return "SUGGEST_ONLY"
