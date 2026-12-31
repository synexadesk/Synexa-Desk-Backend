"""A ReplyRequest in, a ReplyResponse out, for the v2 flow."""
import time

from app.schemas.reply import GuardStatus, Outcome, ReplyRequest, ReplyResponse, SourceRef, ToolUsage, TriageInfo, UsageInfo
from app.v2.graph import v2_graph
from app.v2.llm import model_name


def _message(payload: ReplyRequest) -> str:
    if payload.new_messages:
        return "\n".join(payload.new_messages)
    if payload.message:
        return payload.message
    for item in reversed(payload.history):
        if item.sender == "customer":
            return item.text
    return ""


def initial_state(payload: ReplyRequest) -> dict:
    return {
        "run_id": payload.run_id,
        "store": payload.store.model_dump(),
        "assistant": payload.assistant.model_dump(),
        "ticket": payload.ticket.model_dump(),
        "contact": payload.contact.model_dump(),
        "message": _message(payload),
        "new_messages": payload.new_messages,
        "attachments": payload.attachments,
        "history": [item.model_dump(by_alias=True) for item in payload.history],
        "chat_summary": payload.chat_summary,
        "ticket_facts": payload.ticket_facts,
        "strikes": payload.strikes,
        "customer_message_count": payload.customer_message_count,
    }


def run_v2(payload: ReplyRequest, config: dict | None = None) -> ReplyResponse:
    started = time.perf_counter()
    state = initial_state(payload)
    # Without new_messages the last customer message of the history is the new one: take it out of the history
    if not payload.new_messages and not payload.message and state["history"] and state["history"][-1].get("from") == "customer":
        state["history"] = state["history"][:-1]
    result = v2_graph.invoke(state, config=config or {})
    latency = int((time.perf_counter() - started) * 1000)
    u = result.get("understand") or {}
    chunks = (result.get("knowledge") or {}).get("used_chunks") or []
    guard_out = result.get("guard_out") or {}
    usage = result.get("usage") or {}
    blocked = any(a.get("type") == "strike" and a.get("reason") == "injection" for a in result.get("actions") or [])
    return ReplyResponse(
        run_id=payload.run_id,
        outcome=Outcome(result.get("outcome") or Outcome.ERROR.value),
        text=result.get("final_text") or "",
        confidence=1.0 if result.get("outcome") == "replied" else 0.0,
        intent=(u.get("intents") or [""])[0],
        sentiment=u.get("sentiment") or "neutral",
        sources=[SourceRef(type="knowledge", id=str(c.get("source_id")), title=c.get("title") or c.get("heading")) for c in chunks],
        tools_used=[ToolUsage(**t) for t in result.get("tools_used") or []],
        guard=GuardStatus(input="blocked" if blocked else "ok", output="failed" if guard_out and not guard_out.get("passed") else "ok", reason=guard_out.get("reason") if guard_out and not guard_out.get("passed") else None),
        usage=UsageInfo(model=model_name(), input_tokens=usage.get("input", 0), output_tokens=usage.get("output", 0), latency_ms=latency),
        triage=TriageInfo(**result["triage"]) if result.get("triage") else None,
        error=result.get("error"),
        pipeline="v2",
        reason=result.get("reason"),
        actions=result.get("actions") or [],
        trace=result.get("trace") or {},
    )
