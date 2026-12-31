"""Fixed texts of the v2 flow (no LLM call), in English, Roman Urdu and Urdu. Other languages get English.
The texts the old flow already has (order questions, order not found, hand-over, resolved) are reused from prompts/fixed_texts."""
from app.prompts.captain import (
    DEFAULT_EMAIL_DONE,
    DEFAULT_EMAIL_UNKNOWN,
    HANDOFF_MESSAGE,
    ORDER_NOT_FOUND,
    ORDER_NOT_FOUND_EMAILS,
    ORDER_REQUEST_BOTH,
    ORDER_REQUEST_CHOOSE_EMAIL,
    ORDER_REQUEST_EMAIL,
    ORDER_REQUEST_NUMBER,
    RESOLUTION_MESSAGE,
)
from app.prompts.fixed_texts import localized

NEW_TEXTS = {
    "refusal": {
        # {store} = the store's name ("ABC Fashion", or "Synexa Desk" on our own website); "this store" when there is none
        "en": "Sorry, I can only help with questions about {store}.",
        "roman_ur": "Maaf kijiye, main sirf {store} ke baare mein sawalon mein madad kar sakta hoon.",
        "ur": "معذرت، میں صرف {store} سے متعلق سوالات میں مدد کر سکتا ہوں۔",
    },
    "clarify": {
        "en": "Happy to help! Is this about an order, a return or refund, or something else?",
        "roman_ur": "Zaroor madad karun ga! Ye kis baare mein hai: order, return ya refund, ya kuch aur?",
        "ur": "ضرور مدد کروں گا! یہ کس بارے میں ہے: آرڈر، واپسی یا ریفنڈ، یا کچھ اور؟",
    },
    "team_will_check": {
        "en": "Thank you! Our team will look into this and reply to you here soon.",
        "roman_ur": "Shukriya! Hamari team is ko dekh kar jald yahin jawab de gi.",
        "ur": "شکریہ! ہماری ٹیم اسے دیکھ کر جلد یہیں جواب دے گی۔",
    },
}

OLD_TEXTS = {
    "handoff": HANDOFF_MESSAGE,
    "resolution": RESOLUTION_MESSAGE,
    "order_request_both": ORDER_REQUEST_BOTH,
    "order_request_number": ORDER_REQUEST_NUMBER,
    "order_request_email": ORDER_REQUEST_EMAIL,
    "order_request_choose_email": ORDER_REQUEST_CHOOSE_EMAIL,
    "order_not_found": ORDER_NOT_FOUND,
    "order_not_found_emails": ORDER_NOT_FOUND_EMAILS,
    "default_email_done": DEFAULT_EMAIL_DONE,
    "default_email_unknown": DEFAULT_EMAIL_UNKNOWN,
}


def text(language: str, key: str) -> str:
    if key in NEW_TEXTS:
        options = NEW_TEXTS[key]
        return options.get(language) or options["en"]
    english = OLD_TEXTS[key]
    return localized(language if language in ("en", "ur", "roman_ur") else "en", key, english)
