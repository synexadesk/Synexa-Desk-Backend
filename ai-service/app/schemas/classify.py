from pydantic import BaseModel
from typing import List

class ClassifyRequest(BaseModel):
    text: str

class ClassifyResponse(BaseModel):
    intent: str
    sentiment: str
    language: str
    confidence: float
