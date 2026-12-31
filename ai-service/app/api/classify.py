from fastapi import APIRouter
from app.schemas.classify import ClassifyRequest, ClassifyResponse
from app.pipeline.intent import classify_intent
from app.pipeline.sentiment import analyze_sentiment
from app.graph.language import detect_language

router = APIRouter()

@router.post("", response_model=ClassifyResponse)
def classify_text(payload: ClassifyRequest):
    return ClassifyResponse(
        intent=classify_intent(payload.text),
        sentiment=analyze_sentiment(payload.text),
        language=detect_language(payload.text) or "en",
        confidence=0.92
    )
