import time
from fastapi import APIRouter

from app.graph.build_graph import reply_graph
from app.graph.state import ReplyState
from app.schemas.reply import (
    GuardStatus,
    Outcome,
    ReplyRequest,
    ReplyResponse,
    SourceRef,
    ToolUsage,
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
        error=result.get("error"),
    )


@router.post("/reply", response_model=ReplyResponse)
def create_reply(payload: ReplyRequest) -> ReplyResponse:
    started = time.perf_counter()
    try:
        result = reply_graph.invoke(_to_initial_state(payload))
        latency_ms = int((time.perf_counter() - started) * 1000)
        return _to_reply_response(payload, result, latency_ms)
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        return ReplyResponse(
            run_id=payload.run_id,
            outcome=Outcome.ERROR,
            usage=UsageInfo(latency_ms=latency_ms),
            error=str(exc),
        )
