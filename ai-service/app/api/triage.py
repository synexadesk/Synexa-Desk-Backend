import json
import re
from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel

from app.graph.language import EN, detect_language
from app.graph.nodes.classify import _detect_intent, _detect_sentiment
from app.graph.ticket_triage import triage_by_rules, triage_with_llm, wants_llm
from app.guardrails.pii import mask_sensitive_data
from app.llm.router import get_chat_model

router = APIRouter()

CATEGORIES = ("support", "spam", "non_support")

PROMPT = """You sort incoming emails for an online store's support inbox.
Answer with ONE JSON object and nothing else: {"category": "support" | "spam" | "non_support", "confidence": 0.0-1.0}
- support: a customer asks about an order, delivery, return, refund, product, payment or account.
- spam: ads, phishing, mass mailing, SEO / marketing offers, scams.
- non_support: real mail that is not a customer request (newsletters, invoices from suppliers, notifications, job offers).
When you are not sure, choose support with a low confidence."""


class TriageRequest(BaseModel):
    subject: str = ""
    text: str = ""
    from_email: str = ""


class TriageResponse(BaseModel):
    category: str
    confidence: float


def _parse(answer: str) -> TriageResponse:
    """Reads the model's answer. Anything unclear counts as 'support, not sure': a real customer is never hidden by mistake."""
    match = re.search(r"\{.*\}", answer, re.DOTALL)
    try:
        data = json.loads(match.group(0)) if match else {}
        category = data.get("category")
        confidence = float(data.get("confidence", 0))
    except (ValueError, TypeError):
        return TriageResponse(category="support", confidence=0.0)
    if category not in CATEGORIES:
        return TriageResponse(category="support", confidence=0.0)
    return TriageResponse(category=category, confidence=max(0.0, min(1.0, confidence)))


@router.post("/triage", response_model=TriageResponse)
def triage_email(payload: TriageRequest):
    model = get_chat_model()
    email = f"From: {payload.from_email}\nSubject: {payload.subject}\n\n{payload.text[:3000]}"
    try:
        answer = model.invoke([("system", PROMPT), ("human", email)])
    except Exception:  # the AI is down: treat it as a normal support mail
        return TriageResponse(category="support", confidence=0.0)
    return _parse(str(answer.content))


# ---------- How urgent one customer message is (the ticket's priority) ----------

class PriorityRequest(BaseModel):
    text: str = ""


class PriorityResponse(BaseModel):
    priority: str
    topic: Optional[str] = None
    label: Optional[str] = None
    source: str = "rules"


@router.post("/priority", response_model=PriorityResponse)
def message_priority(payload: PriorityRequest):
    """For a chat the AI does not answer (the AI is off, or a person has the chat): the same sorting as the reply's
    triage step. Word rules first; the LLM only for a Roman Urdu / Urdu message the rules could not place."""
    text = mask_sensitive_data(payload.text[:3000])
    low = text.lower()
    rules = triage_by_rules(text, _detect_intent(low), _detect_sentiment(low), detect_language(text) or EN)
    result = rules
    if wants_llm(rules, text):
        try:
            result = triage_with_llm(get_chat_model(), text, rules)
        except Exception:  # no model available: the rules' answer stands
            result = rules
    return PriorityResponse(priority=result["priority"], topic=result["topic"], label=result["label"], source=result["source"])
