import re

from app.graph.language import conversation_language
from app.graph.order_details import looks_like_order_status_question, we_asked_for_order_details
from app.graph.state import ReplyState


def _words(*alternatives: str) -> re.Pattern[str]:
    """One pattern for a list of words / phrases (regex pieces). They must stand alone: "sue" must not match inside "issue"."""
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(alternatives) + r")(?![a-z0-9])", re.IGNORECASE)


# English first, then Roman Urdu (Urdu in English letters), then Urdu letters
_HUMAN = _words(
    r"talk\s+to\s+a\s+human", r"speak\s+to\s+an\s+agent", r"real\s+person", r"human\s+agent", r"manager", r"supervisor",
    r"(?:insan|insaan|banda|bande|agent|manager|supervisor|owner|malik)\s+se\s+(?:baat|bat|rabta|contact)", r"kisi\s+(?:insan|insaan|agent|banda)\s+se", r"real\s+(?:insan|banda)",
    r"(?:انسان|ایجنٹ|مینیجر|منیجر|مالک)\s+سے\s+(?:بات|رابطہ)",
)
_SENSITIVE = _words(
    r"lawyer", r"attorney", r"lawsuit", r"sue", r"chargeback", r"fraud", r"police", r"hacked", r"data\s+breach",
    r"wakeel", r"vakeel", r"court", r"qanooni", r"legal\s+action", r"fia", r"cyber\s*crime",
    r"وکیل", r"عدالت", r"پولیس",
)
_RESOLVED = _words(
    r"that\s+solved\s+it", r"issue\s+is\s+resolved", r"problem\s+solved", r"all\s+good\s+now", r"sorted\s+now", r"resolved\s+my\s+issue",
    r"(?:masla|problem|issue)\s+(?:hal|solve|solved)\s+ho\s+(?:gaya|gya|gaye)", r"ab\s+theek\s+(?:hai|ho\s+gaya)",
    r"مسئلہ\s+حل\s+ہو\s+گیا",
)
_ANGRY = _words(
    r"furious", r"unacceptable", r"scam", r"terrible", r"worst", r"horrible", r"hate", r"pathetic",
    r"bakwas", r"ghatiya", r"behuda", r"lanat", r"dhoka", r"dhokha", r"dhokebaz",
    r"بکواس", r"گھٹیا", r"بیہودہ", r"لعنت", r"دھوکہ", r"دھوکا",
)
_NEGATIVE = _words(
    r"bad", r"broken", r"damaged", r"late", r"disappointed",
    r"kharab", r"kharaab", r"toot(?:a|i|e)", r"tuta", r"tuti", r"phat(?:a|i|e)", r"ghalat", r"galat", r"pareshan", r"naraz", r"shikayat",
    r"(?:nahi|nahin|nhi)\s+(?:aya|aaya|mila|pohancha|pahuncha)",
    r"خراب", r"ٹوٹ[اےی]", r"پھٹ[اےی]", r"غلط", r"پریشان", r"ناراض", r"شکایت", r"نہیں\s+(?:آیا|ملا|پہنچا)",
)
_POSITIVE = _words(
    r"great", r"thank\w*", r"awesome", r"good", r"love",
    r"shukriya", r"shukria", r"meherbani", r"zabardast", r"mashallah",
    r"شکریہ", r"زبردست",
)
_ORDER_WORDS = _words(r"orders?", r"track\w*", r"shipping", r"delivery", r"package", r"parcel", r"آرڈر", r"پارسل")
# refund / cancel / return: words that START like this ("refunds", "cancelled", "returning")
_RETURN_REFUND = re.compile(
    r"(?<![a-z0-9])(?:refund|cancel|return)|"
    r"(?<![a-z0-9])(?:exchange|replace)|"
    r"(?<![a-z0-9])pais(?:ay|e|ey|a)\s+(?:wapis|wapas|waapis|waapas)|"
    r"(?<![a-z0-9])(?:wapis|wapas|waapis)\s+(?:chahiye|karo|kardo|kar\s+do|karna)|(?<![a-z0-9])wapsi|"
    r"ریفنڈ|کینسل|منسوخ|واپس|ایکسچینج",
    re.IGNORECASE,
)


def _detect_intent(text_lower: str, answering_order_request: bool = False) -> str:
    if _HUMAN.search(text_lower):
        return "human_handoff"
    if _SENSITIVE.search(text_lower):
        return "sensitive_topic"
    if _RESOLVED.search(text_lower):
        return "resolved"
    # "Where is my order?", or the customer is answering our question for the order number / email
    if answering_order_request or looks_like_order_status_question(text_lower):
        return "order_status"
    if _ORDER_WORDS.search(text_lower):
        return "order_tracking"
    if _RETURN_REFUND.search(text_lower):
        return "return_refund"
    return "general_faq"


def _detect_sentiment(text_lower: str) -> str:
    if _ANGRY.search(text_lower):
        return "very_negative"
    if _NEGATIVE.search(text_lower):
        return "negative"
    if _POSITIVE.search(text_lower):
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
        "language": conversation_language(state.get("messages") or []),
        "confidence": confidence,
    }
