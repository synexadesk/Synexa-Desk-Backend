from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter()

class TranslateRequest(BaseModel):
    text: str
    target_language: str

@router.post("")
def translate_text(payload: TranslateRequest):
    return {"translated_text": payload.text, "target_language": payload.target_language}
