from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter()

class SandboxRequest(BaseModel):
    query: str
    prompt_override: str = ""

@router.post("")
def test_sandbox(payload: SandboxRequest):
    return {
        "answer": f"Sandbox test response for '{payload.query}'",
        "sources": ["Policy Page #1"],
        "latency_ms": 120
    }
