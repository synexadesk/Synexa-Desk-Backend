from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter()

class EvalRequest(BaseModel):
    response_text: str
    expected_tone: str = "polite"

@router.post("")
def evaluate_reply(payload: EvalRequest):
    return {"score": 0.94, "passed": True, "feedback": "Accurate and polite"}
