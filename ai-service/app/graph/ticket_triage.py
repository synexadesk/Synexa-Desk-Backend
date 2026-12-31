"""Sorts a customer message: which TOPIC it is about (becomes a label on the ticket) and how URGENT it is (the ticket's priority).
Plain rules first, in English, Roman Urdu and Urdu. When the rules find no topic in a Roman Urdu / Urdu message (the spelling
varies too much for a word list), the LLM is asked once. Anything unclear gives "no label, normal priority": a wrong label is worse than none.

Priority:
  urgent  a lawyer, court, police, chargeback or fraud · the customer says urgent / foran / asap · charged twice, or paid with no order · swearing or threats
  high    broken or wrong goods · cancel · refund or return · a payment problem · a complaint · very angry or in a hurry · an order that is late or missing
  normal  everything else: where is my order, product, size, stock, address, delivery time ...
  low     only a greeting, a thank-you or an "ok", or "the problem is solved"
(Nest also makes a ticket high when the customer wrote 3 times without an answer, and lets "low" change only a new ticket.)"""
import json
import re
from typing import Optional

from app.graph.language import EN

PRIORITIES = ("low", "normal", "high", "urgent")

# topic → the label put on the ticket (slugs, like the other automatic labels: ai-reply, escalated ...)
TOPIC_LABELS = {
    "damaged_item": "damaged-item",
    "cancellation": "cancellation",
    "refund_return": "refund-return",
    "payment": "payment",
    "order_status": "order-status",
    "wholesale": "wholesale",
    "complaint": "complaint",
}
TRIAGE_LABELS = tuple(TOPIC_LABELS.values())


def _rx(*alternatives: str) -> re.Pattern[str]:
    """One pattern for a list of words / phrases (regex pieces) that must stand alone: "sue" must not match inside "issue"."""
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(alternatives) + r")(?![a-z0-9])", re.IGNORECASE)


_DAMAGED = _rx(
    r"damag\w*", r"broken", r"torn", r"ripped", r"defect\w*", r"faulty", r"stain\w*", r"cracked", r"not\s+working",
    r"wrong\s+(?:item|size|colou?r|product|piece|one)", r"not\s+what\s+i\s+ordered", r"different\s+(?:item|product|colou?r)", r"missing\s+(?:item|piece|part)s?",
    r"toot(?:a|i|e)", r"tuta", r"tuti", r"phat(?:a|i|e)", r"(?:ghalat|galat)\s+(?:item|saman|samaan|size|product|cheez|color|colour|rang|piece)", r"alag\s+(?:item|cheez|saman)",
    r"ٹوٹ[اےی]", r"پھٹ[اےی]", r"غلط\s+(?:آئٹم|سائز|چیز|سامان|رنگ|پروڈکٹ)",
)
# "kharab" (bad / broken) is only about the goods when the customer is not talking about the service
_DAMAGED_WEAK = _rx(r"kharab", r"kharaab", r"خراب")
_ABOUT_SERVICE = _rx(r"service", r"behaviou?r", r"rawaiya", r"rawayya", r"staff", r"support", r"سروس", r"رویہ")
_CANCEL = _rx(r"cancel\w*", r"cancal", r"cancl", r"کینسل", r"منسوخ")
_REFUND = _rx(
    r"refund\w*", r"return(?:s|ed|ing)?", r"exchange", r"money\s+back", r"replace\w*",
    r"pais(?:ay|e|ey|a)\s+(?:wapis|wapas|waapis|waapas)", r"(?:wapis|wapas|waapis)\s+(?:chahiye|karo|kardo|kar\s+do|karna|kr)", r"wapsi",
    r"ریفنڈ", r"واپس", r"ایکسچینج",
)
_PAYMENT = _rx(
    r"payment", r"paid", r"charged", r"double\s+charge\w*", r"transaction", r"billing", r"invoice", r"deducted", r"easypaisa", r"jazzcash", r"bank\s+transfer",
    r"pais(?:ay|e|ey|a)\s+(?:kat|cut|deduct|le\s+liye)", r"transfer\s+kar\w*",
    r"ادائیگی", r"پیمنٹ", r"پیسے\s+کٹ",
)
_WHOLESALE = _rx(
    r"wholesale", r"bulk", r"reseller", r"distributor", r"dealer(?:ship)?", r"b2b", r"retailer", r"boutique", r"\d{2,}\s*(?:pcs|pieces|items|units)",
    r"thok", r"hol\s*sale",
    r"ہول\s*سیل", r"تھوک", r"ڈیلر",
)
_COMPLAINT = _rx(
    r"complain\w*", r"unacceptable", r"disappointed", r"poor\s+service", r"bad\s+service", r"worst", r"terrible", r"horrible", r"pathetic", r"rude", r"never\s+again", r"scam",
    r"shikay(?:at|et)", r"bakwas", r"ghatiya", r"behuda", r"naraz", r"rawaiya", r"rawayya", r"service\s+(?:\w+\s+)?(?:kharab|bakwas|buri|bura|ghatiya)",
    r"شکایت", r"بکواس", r"گھٹیا", r"ناراض",
)

# Priority
_URGENT = _rx(r"urgent\w*", r"asap", r"emergency", r"foran", r"fori", r"abhi\s+ke\s+abhi", r"فوری", r"ہنگامی")
_HURRY = _rx(r"immediately", r"right\s+now", r"jaldi", r"zaroori", r"ضروری", r"جلدی")
_DELAY = _rx(
    r"late", r"delay\w*", r"lost", r"missing", r"still\s+(?:not|waiting)", r"(?:not|haven'?t|hasn'?t)\s+(?:arrived|received|delivered|got)", r"never\s+(?:arrived|came)",
    r"(?:nahi|nahin|nhi)\s+(?:aya|aaya|ayi|aayi|mila|mili|pohancha|pohanchi|pahuncha|pahunchi|pohcha)", r"der\s+ho", r"hafta|haftay|hafte", r"kai\s+din", r"kitne\s+din",
    r"نہیں\s+(?:آیا|ملا|پہنچا)", r"دیر",
)
# Urgent: the money was taken twice, or taken with no order to show for it
_MONEY_TAKEN = _rx(
    r"charged\s+(?:me\s+)?twice", r"double\s+(?:charge\w*|payment|deduct\w*)", r"(?:paid|charged|deducted)\s+(?:two|2)\s+times",
    r"paid\s+but\s+(?:\w+\s+)?(?:no|not|never|didn'?t)\s+(?:\w+\s+)?(?:order|confirmation)",
    r"do\s+(?:baar|bar|dafa|dafah)\s+(?:pais\w*|payment|charge\w*|kat\w*)", r"pais\w*\s+do\s+(?:baar|bar|dafa|dafah)",
    r"pais\w*\s+(?:kat|cut)\s+(?:gaye|gae|gye|gaya|gya)\s+(?:lekin|magar|par|but)\s+order\s+(?:nahi|nahin|nhi)",
    r"دو\s+(?:بار|دفعہ)\s+(?:پیسے|پیمنٹ)", r"پیسے\s+کٹ\s+گئے\s+(?:لیکن|مگر)\s+آرڈر\s+نہیں",
)
# Urgent: swearing at the store, or a threat
_ABUSE = _rx(
    r"f+u+c+k\w*", r"bitch\w*", r"bastard\w*", r"idiots?", r"morons?",
    r"i\s+will\s+(?:report|expose|destroy)\w*", r"(?:expose|report)\s+(?:you|your\s+(?:store|shop|brand|page))",
    r"kutt?(?:a|e|ay|ey)", r"kamin(?:a|e|ay|ey)", r"harami\w*", r"ullu\s+k[ae]\s+path?th?(?:a|e)", r"be\s*ghairat",
    r"social\s+media\s+(?:pe|par|per)\s+(?:daal|dal|post|viral)\w*",
    r"کتے", r"کمینے", r"حرامی", r"بے\s*غیرت",
)
# Low: the whole message is only a greeting, a thank-you or an "ok"
_SMALL_TALK = re.compile(
    r"^\W*(?:(?:hi+|hello+|hey+|salam|salaam|assalam\w*(?:\s+o)?\s*alaikum|aoa|ok(?:ay)?|okk+|thanks?(?:\s+(?:you|a\s+lot|so\s+much))?"
    r"|thank\s+you(?:\s+so\s+much)?|thx|ty|shukriya|shukria|jazakallah\w*|great|perfect|done|th?ee?k\s+hai|good\s+(?:morning|evening|night|afternoon)|bye)\W*)+$"
    r"|^\W*(?:(?:سلام|السلام\s+علیکم|شکریہ|ٹھیک\s+ہے)\W*)+$",
    re.IGNORECASE,
)


def pick_topic(text: str, intent: str) -> Optional[str]:
    """The topic the message is about, or None. The first that fits wins: money and broken goods matter more than a plain question."""
    damaged = _DAMAGED.search(text) or (_DAMAGED_WEAK.search(text) and not _ABOUT_SERVICE.search(text))
    if damaged:
        return "damaged_item"
    if _CANCEL.search(text):
        return "cancellation"
    if _REFUND.search(text):
        return "refund_return"
    if _PAYMENT.search(text):
        return "payment"
    if intent == "order_status":  # the same check Captain uses to ask for the order number
        return "order_status"
    if _WHOLESALE.search(text):
        return "wholesale"
    if _COMPLAINT.search(text):
        return "complaint"
    return None


def pick_priority(text: str, topic: Optional[str], intent: str, sentiment: str) -> str:
    """low | normal | high | urgent (the table at the top of this file). Nest only ever raises a ticket, except "low" on a new one."""
    if intent == "sensitive_topic" or _URGENT.search(text) or _MONEY_TAKEN.search(text) or _ABUSE.search(text):
        return "urgent"
    if sentiment == "very_negative" or _HURRY.search(text):
        return "high"
    if topic in ("damaged_item", "payment", "cancellation", "refund_return", "complaint"):
        return "high"
    if topic == "order_status" and (sentiment == "negative" or _DELAY.search(text)):
        return "high"  # late or missing
    if topic is None and (intent == "resolved" or _SMALL_TALK.match(text)):
        return "low"  # only a greeting / thank-you, or the problem is solved
    return "normal"


def triage_by_rules(text: str, intent: str, sentiment: str, language: str = EN) -> dict:
    text = text.lower()
    topic = pick_topic(text, intent)
    return {
        "topic": topic,
        "label": TOPIC_LABELS.get(topic) if topic else None,
        "priority": pick_priority(text, topic, intent, sentiment),
        "language": language,
        "source": "rules",
    }


# ---------- the LLM, only for Roman Urdu / Urdu messages the rules could not place ----------

LLM_PROMPT = """You sort a customer message sent to an online store's support inbox. The customer writes in Urdu or Roman Urdu (Urdu in English letters).
Answer with ONE JSON object and nothing else: {"topic": "<topic>", "priority": "normal" | "high"}
Topics:
- damaged_item: the goods arrived broken, torn, wrong or missing something
- cancellation: wants to cancel an order
- refund_return: wants money back, a return or an exchange
- payment: a problem with a payment or a charge
- order_status: asks where an order is or when it arrives
- wholesale: wants to buy in bulk or as a shop
- complaint: unhappy with the service or the store
- general: anything else (a question about products, prices, hours ...)
Use priority "high" only when the customer is upset, has lost money or is waiting too long. Otherwise "normal". When you are not sure, answer {"topic": "general", "priority": "normal"}."""

MIN_WORDS_FOR_LLM = 4


def parse_llm_triage(answer: str) -> Optional[tuple[Optional[str], str]]:
    """(topic or None, priority) from the model's answer, or None when the answer is not what we asked for"""
    match = re.search(r"\{.*\}", answer or "", re.DOTALL)
    try:
        data = json.loads(match.group(0)) if match else {}
    except ValueError:
        return None
    topic = data.get("topic") if isinstance(data, dict) else None
    priority = data.get("priority") if isinstance(data, dict) else None
    if topic != "general" and topic not in TOPIC_LABELS:
        return None
    return (None if topic == "general" else topic, priority if priority in ("normal", "high") else "normal")


def triage_with_llm(model, text: str, rules: dict) -> dict:
    """Asks the model once. Any problem (the AI is down, a strange answer) keeps what the rules said."""
    try:
        answer = model.invoke([("system", LLM_PROMPT), ("human", text[:1000])])
    except Exception:
        return rules
    parsed = parse_llm_triage(str(getattr(answer, "content", answer)))
    if not parsed or not parsed[0]:
        return rules
    topic, priority = parsed
    return {**rules, "topic": topic, "label": TOPIC_LABELS[topic], "priority": priority if PRIORITIES.index(priority) > PRIORITIES.index(rules["priority"]) else rules["priority"], "source": "llm"}


def wants_llm(rules: dict, text: str) -> bool:
    return rules["topic"] is None and rules["language"] != EN and len(text.split()) >= MIN_WORDS_FOR_LLM
