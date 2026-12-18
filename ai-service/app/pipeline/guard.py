def evaluate_guardrails(reply: str, intent: str, confidence: float) -> dict:
    if confidence < 0.7:
        return {"passed": False, "reason": "Low confidence score"}
    return {"passed": True, "reason": "Safe to proceed"}
