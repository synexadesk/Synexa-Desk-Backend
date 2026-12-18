from pydantic import BaseModel
from typing import Optional, List, Dict, Any

class SuggestRequest(BaseModel):
    tenant_id: str
    conversation_id: str
    user_message: str
    context: Optional[Dict[str, Any]] = None

class SuggestResponse(BaseModel):
    decision: str  # AUTO_SEND | SUGGEST_ONLY | HANDOFF
    suggested_text: str
    confidence: float
    intent: str
    sentiment: str
    sources: List[str] = []
