"""A tool that takes too long or fails: no answer is guessed. A person takes the chat at once (outcome "error"),
also when replies are not reviewed, and the reason goes to Nest for the note the team sees."""
import time

import httpx
from langchain_core.messages import AIMessage
from langchain_core.tools import tool

from app.graph.build_graph import reply_graph
from app.graph.nodes.decide import decide_node
from app.llm.mock_chat_model import create_mock_chat_model
from app.prompts.captain import HANDOFF_MESSAGE
from app.tools.guard import DEFAULT_TOOL_TIMEOUT_SECONDS, execute_guarded_tool
from app.tools.nest_client import NestClient
from app.vector.local_store import LocalVectorStore


@tool("find_order")
def slow_find_order() -> str:
    """Takes longer than the test's time limit."""
    time.sleep(0.3)
    return "{}"


def _state(**more):
    return {
        "run_id": "run-broken-1",
        "store": {"id": "store-1", "name": "ABC Fashion"},
        "assistant": {"name": "Captain", "instructions": "", "guidelines": [], "guardrails": [], "scenarios": [], "tools": [], "review_on": False},
        "ticket": {"id": "ticket-1", "channel": "web", "status": "open", "labels": []},
        "contact": {"id": "contact-1", "name": "Sara", "email_verified": False},
        "message": "Where is order #1042? My email is sara@example.com",
        "history": [{"from": "customer", "text": "Where is order #1042? My email is sara@example.com"}],
        "tool_calls_count": 0,
        "tools_used": [],
        "output_retries": 0,
        "input_tokens": 0,
        "output_tokens": 0,
        **more,
    }


def test_the_time_limit_is_ten_seconds():
    assert DEFAULT_TOOL_TIMEOUT_SECONDS == 10.0
    assert NestClient().timeout == 10.0


def test_a_slow_tool_says_why_in_plain_words():
    _, record = execute_guarded_tool({"find_order": slow_find_order}, {"name": "find_order", "args": {}, "id": "c1"}, timeout_seconds=0.05)
    assert record["ok"] is False
    assert record["broken"] == "Looking up the order took longer than 0.05 seconds."


def test_a_broken_tool_goes_to_a_person_even_when_replies_are_not_reviewed():
    broken = {"name": "find_order", "ok": False, "output": "Tool error: down", "broken": "Looking up the order failed (down)."}
    for review_on in (False, True):
        result = decide_node({"input_guard_passed": True, "tools_used": [broken], "assistant": {"review_on": review_on}, "draft_answer": "I'm having trouble checking your order."})
        assert result == {"outcome": "error", "final_text": HANDOFF_MESSAGE, "error": "Looking up the order failed (down)."}


def test_the_graph_stops_at_the_broken_tool(tmp_path):
    # Nest is down: the AI must not write its own "I'm having trouble…" answer afterwards
    nest_client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(lambda _r: httpx.Response(500, json={})))
    mock_model = create_mock_chat_model([
        AIMessage(content="", tool_calls=[{"name": "find_order", "args": {"order_number": "1042", "email": "sara@example.com"}, "id": "c1"}]),
        AIMessage(content="I'm having trouble checking your order right now."),
    ])
    result = reply_graph.invoke(
        _state(),
        config={"configurable": {"chat_model": mock_model, "nest_client": nest_client, "vector_store": LocalVectorStore(data_dir=tmp_path)}},
    )
    assert result["outcome"] == "error"
    assert result["final_text"] == HANDOFF_MESSAGE
    assert result["error"] == "Looking up the order failed (Nest returned HTTP 500 on /internal/ai/find-order)."
    assert result["tool_calls_count"] == 1
