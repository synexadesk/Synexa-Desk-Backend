from fastapi import APIRouter
from pydantic import BaseModel
from typing import List

router = APIRouter()

class SummarizeRequest(BaseModel):
    messages: List[str]

@router.post("")
def summarize_conversation(payload: SummarizeRequest):
    return {"summary": "Customer asked about order status and delivery timeline."}
