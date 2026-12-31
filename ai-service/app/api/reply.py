import time
from fastapi import APIRouter

from app.config import settings
from app.graph.build_graph import reply_graph
import base64

from fastapi import HTTPException
from pydantic import BaseModel, Field

from app.v2.adapter import run_v2
from app.v2.extra import read_attachment, summarize_chat
from app.graph.state import ReplyState
from app.schemas.reply import (
    GuardStatus,
    Outcome,
    ReplyRequest,
    ReplyResponse,
    SourceRef,
    ToolUsage,
    TriageInfo,
    UsageInfo,
)

router = APIRouter()


def _latest_customer_message(payload: ReplyRequest) -> str:
    if payload.message:
        return payload.message
    for item in reversed(payload.history):
        if item.sender == "customer":
            return item.text
    return payload.history[-1].text if payload.history else ""


def _to_initial_state(payload: ReplyRequest) -> ReplyState:
    return {
        "run_id": payload.run_id,
        "store": payload.store.model_dump(),
        "assistant": payload.assistant.model_dump(),
        "ticket": payload.ticket.model_dump(),
        "contact": payload.contact.model_dump(),
        "message": _latest_customer_message(payload),
        "history": [item.model_dump(by_alias=True) for item in payload.history],
        "tool_calls_count": 0,
        "tools_used": [],
        "output_retries": 0,
        "input_tokens": 0,
        "output_tokens": 0,
    }


def _to_reply_response(payload: ReplyRequest, result: ReplyState, latency_ms: int) -> ReplyResponse:
    input_status = "ok" if result.get("input_guard_passed", True) else "blocked"
    output_status = "ok" if result.get("output_guard_passed", True) else "failed"
    guard_reason = None
    if input_status == "blocked":
        guard_reason = result.get("input_guard_reason")
    elif output_status == "failed":
        guard_reason = result.get("output_guard_reason")

    return ReplyResponse(
        run_id=payload.run_id,
        outcome=Outcome(result.get("outcome", Outcome.ERROR.value)),
        text=result.get("final_text", ""),
        confidence=result.get("confidence", 0.0),
        intent=result.get("intent", ""),
        sentiment=result.get("sentiment", "neutral"),
        sources=[SourceRef(**src) for src in (result.get("sources") or [])],
        tools_used=[ToolUsage(**tool) for tool in (result.get("tools_used") or [])],
        guard=GuardStatus(input=input_status, output=output_status, reason=guard_reason),
        usage=UsageInfo(
            model=result.get("model_name", "mock-chat"),
            input_tokens=result.get("input_tokens", 0),
            output_tokens=result.get("output_tokens", 0),
            latency_ms=latency_ms,
        ),
        triage=TriageInfo(**result["triage"]) if result.get("triage") else None,
        error=result.get("error"),
    )


@router.post("/reply", response_model=ReplyResponse)
def create_reply(payload: ReplyRequest) -> ReplyResponse:
    started = time.perf_counter()
    try:
        if (payload.pipeline or settings.CAPTAIN_PIPELINE).strip().lower() == "v2":
            return run_v2(payload)
        result = reply_graph.invoke(_to_initial_state(payload))
        latency_ms = int((time.perf_counter() - started) * 1000)
        return _to_reply_response(payload, result, latency_ms)
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        return ReplyResponse(
            run_id=payload.run_id,
            outcome=Outcome.ERROR,
            usage=UsageInfo(latency_ms=latency_ms),
            error=f"The AI failed ({str(exc)[:150]}).",  # shown to the team in the note under the chat
        )


class SummaryRequest(BaseModel):
    summary: str = ""
    messages: list[dict] = Field(default_factory=list)


@router.post("/summary")
def chat_summary(payload: SummaryRequest):
    """v2: the summary of a chat's older messages (Nest calls it in the background, never while the customer waits)"""
    summary, usage = summarize_chat(payload.summary, payload.messages)
    return {"summary": summary, "usage": usage}


class AttachmentRequest(BaseModel):
    file_name: str = "file"
    content_type: str
    data_base64: str


@router.post("/attachment")
def attachment(payload: AttachmentRequest):
    """v2: one image or PDF read once; Nest saves the short summary on the attachment"""
    try:
        data = base64.b64decode(payload.data_base64)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Not base64") from exc
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File too large")
    try:
        return read_attachment(payload.file_name, payload.content_type, data)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not read the file ({type(exc).__name__})") from exc
