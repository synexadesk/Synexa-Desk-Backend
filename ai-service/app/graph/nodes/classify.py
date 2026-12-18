from app.graph.order_details import looks_like_order_status_question, we_asked_for_order_details
from app.graph.state import ReplyState

_HUMAN_PHRASES = ("talk to a human", "speak to an agent", "real person", "human agent", "manager", "supervisor")
_SENSITIVE_KEYWORDS = ("lawyer", "attorney", "lawsuit", "sue", "chargeback", "fraud", "police", "hacked", "data breach")
_RESOLVED_PHRASES = ("that solved it", "issue is resolved", "problem solved", "all good now", "sorted now", "resolved my issue")
_ANGRY_WORDS = ("furious", "unacceptable", "scam", "terrible", "worst", "horrible", "hate", "pathetic")
_POSITIVE_WORDS = ("great", "thank", "thanks", "awesome", "good", "love")


def _detect_intent(text_lower: str, answering_order_request: bool = False) -> str:
    if any(phrase in text_lower for phrase in _HUMAN_PHRASES):
        return "human_handoff"
    if any(word in text_lower for word in _SENSITIVE_KEYWORDS):
        return "sensitive_topic"
    if any(phrase in text_lower for phrase in _RESOLVED_PHRASES):
        return "resolved"
    # "Where is my order?", or the customer is answering our question for the order number / email
    if answering_order_request or looks_like_order_status_question(text_lower):
        return "order_status"
    if any(word in text_lower for word in ("order", "track", "shipping", "delivery", "package")):
        return "order_tracking"
    if any(word in text_lower for word in ("refund", "cancel", "return")):
        return "return_refund"
    return "general_faq"


def _detect_sentiment(text_lower: str) -> str:
    if any(word in text_lower for word in _ANGRY_WORDS):
        return "very_negative"
    if any(word in text_lower for word in ("bad", "broken", "damaged", "late", "disappointed")):
        return "negative"
    if any(word in text_lower for word in _POSITIVE_WORDS):
        return "positive"
    return "neutral"


def classify_node(state: ReplyState) -> dict:
    text_lower = (state.get("masked_message") or "").lower()
    intent = _detect_intent(text_lower, we_asked_for_order_details(state.get("messages") or []))
    sentiment = _detect_sentiment(text_lower)
    confidence = 0.85 if intent != "general_faq" or len(text_lower.split()) >= 3 else 0.75

    return {
        "intent": intent,
        "sentiment": sentiment,
        "language": "en",
        "confidence": confidence,
    }
