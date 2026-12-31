"""Finds the order number and the email in what the customer wrote: this message and the earlier conversation."""
import re
from dataclasses import dataclass

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from app.graph.language import EN, normalize_digits
from app.prompts.captain import (
    ORDER_REQUEST_BOTH,
    ORDER_REQUEST_CHOOSE_EMAIL,
    ORDER_REQUEST_CHOOSE_EMAIL_STARTS,
    ORDER_REQUEST_EMAIL,
    ORDER_REQUEST_MESSAGES,
    ORDER_REQUEST_NUMBER,
)
from app.prompts.fixed_texts import localized

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")

# "order #1042", "order no. 1042", "order number is 1042", "order ka number 1042 hai", "آرڈر نمبر 1042", "#1042" (3+ digits, there is a label)
# or  "order 1042" (4+ digits: "order 200 hoodies" is a quantity, not an order number)
_ORDER_WORD = r"(?:order|ordar|آرڈر|آڈر)"
_ORDER_NUMBER_RE = re.compile(
    rf"(?:{_ORDER_WORD}(?:\s+(?:ka|ki|ke|کا|کی|کے))?\s*(?:no\.?|number|num|id|nambar|nmbr|نمبر|#)|#)\s*(?:is|hai|:|=)?\s*#?\s*(\d{{3,10}})|\b{_ORDER_WORD}\s+(?:is\s+)?#?(\d{{4,10}})\b",
    re.IGNORECASE,
)
# A bare number ("1042"): only trusted when we have just asked for the order number
_BARE_NUMBER_RE = re.compile(r"(?<![\w.])(\d{3,10})(?![\w.])")

_THING = r"(?:order|orders|parcel|package|shipment|delivery)"
# The same in Roman Urdu and Urdu: saman / cheez = the goods
_THING_RU = r"(?:order|orders|ordar|parcel|package|shipment|delivery|saman|samaan|saaman|cheez|item|آرڈر|پارسل|سامان)"
_MINE_RU = r"(?:mera|meri|mere|meray)"
_NOT_YET_RU = r"(?:nahi|nahin|nhi)\s+(?:aya|aaya|ayi|aayi|mila|mili|pohancha|pohanchi|pahuncha|pahunchi|pohcha)"
# Questions about the status of THEIR order (English + Roman Urdu). "How long does shipping take?" is NOT one.
_ORDER_STATUS_RE = re.compile(
    "|".join(
        [
            rf"where(?:'s|\s+is|\s+are)?\s+(?:is\s+)?(?:my|the)\s+{_THING}",
            rf"(?:status|tracking|track|update)\s+(?:of|on|for)?\s*(?:my|the)?\s*{_THING}",
            rf"{_THING}\s*(?:status|tracking)",
            rf"(?:my|the)\s+{_THING}\s+(?:has\s*n[o']?t|hasn'?t|is\s+(?:late|delayed|lost|missing)|still|not|never|didn'?t|arrived|shipped|delivered)",
            rf"(?:has|have)\s+my\s+{_THING}\s+(?:been\s+)?(?:shipped|dispatched|arrived|delivered)",
            rf"when\s+(?:will|does|is)\s+my\s+{_THING}",
            rf"{_THING}\s*(?:#|no\.?|number|num|id)\s*:?\s*#?\s*\d{{3,10}}",
            r"#\d{3,10}",
            rf"{_MINE_RU}\s+(?:order|orders|ordar|parcel|package|shipment|delivery)",
            rf"{_MINE_RU}\s+{_THING_RU}\s+(?:abhi\s+tak\s+)?(?:kahan|kahaan|kidhar|kab|{_NOT_YET_RU})",
            rf"{_THING_RU}\s+(?:kahan|kahaan|kidhar|kab|ka\s+status|ki\s+tracking)",
            rf"{_THING_RU}\s+(?:abhi\s+tak\s+|ab\s+tak\s+)?{_NOT_YET_RU}",
            rf"{_THING_RU}\s+(?:late|delay|delayed)\s+(?:ho|hai)",
            r"(?:tracking|track)\s*(?:number|no|id|link)",
            r"(?:میرا|میری|میرے)\s+(?:آرڈر|پارسل|سامان)",
            r"(?:آرڈر|پارسل|سامان)\s+(?:کہاں|کب|کا\s+سٹیٹس|ابھی\s+تک)",
        ]
    ),
    re.IGNORECASE,
)


# "1", "2", "first", "second", "pehli", "dusri", "پہلی", "دوسری" … = which saved email (the customer answers our numbered list)
_ORDINALS = {"first": "1", "1st": "1", "pehli": "1", "pehla": "1", "second": "2", "2nd": "2", "dusri": "2", "dusra": "2", "third": "3", "3rd": "3", "teesri": "3", "teesra": "3"}
_URDU_ORDINALS = {"پہلی": "1", "پہلا": "1", "دوسری": "2", "دوسرا": "2", "تیسری": "3", "تیسرا": "3"}


def pick_number(text: str) -> str:
    """The number of the saved email the customer chose ("2", "the second one"), or "" """
    words = re.findall(r"[a-z0-9\u0600-\u06FF]+", normalize_digits(text or "").lower())
    if len(words) <= 4:
        for word in words:
            if re.fullmatch(r"[1-5]", word):
                return word
            if word in _ORDINALS:
                return _ORDINALS[word]
            if word in _URDU_ORDINALS:
                return _URDU_ORDINALS[word]
    return ""


@dataclass(frozen=True)
class OrderDetails:
    order_number: str = ""
    email: str = ""  # an email the customer wrote
    email_choice: str = ""  # or the number of one of their saved emails (they answered our list)

    def missing(self, email_state: str = "none") -> list[str]:
        """What is still needed. The email is not needed when the customer has one saved that can be used."""
        has_email = bool(self.email or self.email_choice or email_state == "ready")
        return [name for name, value in (("order_number", self.order_number), ("email", has_email)) if not value]


def looks_like_order_status_question(text: str) -> bool:
    return bool(_ORDER_STATUS_RE.search(text or ""))


def last_assistant_said(messages: list[BaseMessage], start: str | tuple[str, ...]) -> bool:
    """True when the last thing we said contains `start` (one of our fixed questions; a tuple = the same question in every language)"""
    starts = (start,) if isinstance(start, str) else start
    for message in reversed(messages):
        if isinstance(message, AIMessage):
            return any(item in str(message.content) for item in starts)
    return False


def we_asked_for_order_details(messages: list[BaseMessage]) -> bool:
    """True when the last thing we said was our request for the order number / email (so the next message answers it)."""
    for message in reversed(messages):
        if isinstance(message, AIMessage):
            return any(request in str(message.content) for request in ORDER_REQUEST_MESSAGES)
    return False


def find_order_details(messages: list[BaseMessage]) -> OrderDetails:
    """Looks through everything the customer wrote, newest message first."""
    customer_texts = [normalize_digits(str(m.content)) for m in reversed(messages) if isinstance(m, HumanMessage)]

    email = ""
    for text in customer_texts:
        found = _EMAIL_RE.search(text)
        if found:
            email = found.group(0).lower()
            break

    order_number = ""
    for text in customer_texts:
        found = _ORDER_NUMBER_RE.search(_EMAIL_RE.sub(" ", text))
        if found:
            order_number = found.group(1) or found.group(2)
            break

    # They are answering our question: a lone number in their latest message is the order number
    if not order_number and customer_texts and we_asked_for_order_details(messages):
        found = _BARE_NUMBER_RE.search(_EMAIL_RE.sub(" ", customer_texts[0]))
        if found:
            order_number = found.group(1)

    # They answered "which email did you place the order with?" with a number
    email_choice = ""
    if not email and customer_texts and last_assistant_said(messages, ORDER_REQUEST_CHOOSE_EMAIL_STARTS):
        email_choice = pick_number(customer_texts[0])

    return OrderDetails(order_number=order_number, email=email, email_choice=email_choice)


def numbered(emails: list[dict]) -> str:
    return "\n".join(f"{item['n']}) {item['email']}" for item in emails)


def order_request_text(details: OrderDetails, email_state: str = "none", emails: list[dict] | None = None, language: str = EN) -> str:
    """ONE message that asks for whatever is still missing, in the customer's language"""
    email_ok = bool(details.email or details.email_choice or email_state == "ready")
    if details.order_number and not email_ok:
        # Several emails saved and no default: ask which one (numbers). No email saved: ask for it.
        if email_state == "ask" and emails:
            return localized(language, "order_request_choose_email", ORDER_REQUEST_CHOOSE_EMAIL).format(emails=numbered(emails))
        return localized(language, "order_request_email", ORDER_REQUEST_EMAIL)
    if email_ok and not details.order_number:
        return localized(language, "order_request_number", ORDER_REQUEST_NUMBER)
    return localized(language, "order_request_both", ORDER_REQUEST_BOTH)
