import json
import re

from fastapi import APIRouter
from pydantic import BaseModel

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
