from langchain_core.messages import HumanMessage

from app.graph.state import MAX_OUTPUT_RETRIES, ReplyState
from app.guardrails import GuardResult
from app.guardrails.grounding import check_grounding
from app.guardrails.output_rules import check_output_rules
from app.prompts.captain import RETRY_FEEDBACK_TEMPLATE


def _collect_source_texts(state: ReplyState) -> list[str]:
    docs = [doc.get("content", "") for doc in (state.get("retrieved_docs") or [])]
    tool_outputs = [item.get("output", "") for item in (state.get("tools_used") or []) if item.get("ok")]
    return [text for text in (*docs, *tool_outputs) if text and text.strip()]


def _run_checks(state: ReplyState) -> GuardResult:
    answer = state.get("draft_answer", "")
    guardrails = (state.get("assistant") or {}).get("guardrails") or []
    channel = (state.get("ticket") or {}).get("channel", "web")

    rule_check = check_output_rules(answer, guardrails=guardrails, channel=channel)
    if not rule_check.passed:
        return rule_check

    source_texts = _collect_source_texts(state)
    if source_texts:
        return check_grounding(answer, source_texts, language=state.get("language") or "en")
    return GuardResult(passed=True, reason="ok")


def output_guard_node(state: ReplyState) -> dict:
    result = _run_checks(state)
    if result.passed:
        return {"output_guard_passed": True, "output_guard_reason": "ok", "should_retry": False}

    retries = state.get("output_retries", 0)
    if retries < MAX_OUTPUT_RETRIES:
        feedback = RETRY_FEEDBACK_TEMPLATE.format(reason=result.reason)
        return {
            "output_guard_passed": False,
            "output_guard_reason": result.reason,
            "output_retries": retries + 1,
            "should_retry": True,
            "messages": [HumanMessage(content=feedback)],
        }

    return {"output_guard_passed": False, "output_guard_reason": result.reason, "should_retry": False}
