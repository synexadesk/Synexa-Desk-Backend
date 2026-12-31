def classify_intent(text: str) -> str:
    text_lower = text.lower()
    if any(k in text_lower for k in ["order", "track", "shipping", "delivery", "package", "parcel"]):
        return "order_tracking"
    if any(k in text_lower for k in ["refund", "cancel", "return"]):
        return "return_refund"
    return "general_faq"
