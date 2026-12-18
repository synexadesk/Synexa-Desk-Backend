import time
import httpx
from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from pydantic import BaseModel, Field

from app.graph.build_graph import reply_graph
from app.llm.mock_chat_model import create_mock_chat_model
from app.schemas.reply import Outcome
from app.tools.guard import execute_guarded_tool
from app.tools.nest_client import NestClient
from app.vector.local_store import LocalVectorStore


class _StrictArgs(BaseModel):
    count: int = Field(gt=0)


@tool("strict_tool", args_schema=_StrictArgs)
def strict_tool(count: int) -> str:
    """Strictly typed test tool."""
    return f"ok:{count}"


@tool("slow_tool")
def slow_tool() -> str:
    """Sleeps longer than test timeout."""
    time.sleep(0.3)
    return "done"


def test_guard_rejects_disallowed_tool():
    msg, record = execute_guarded_tool(
        tool_map={"strict_tool": strict_tool},
        call={"name": "delete_database", "args": {}, "id": "c1"},
    )
    assert record["ok"] is False
    assert "not allowed" in msg.content.lower()


def test_guard_rejects_invalid_schema_arguments():
    msg, record = execute_guarded_tool(
        tool_map={"strict_tool": strict_tool},
        call={"name": "strict_tool", "args": {"count": -5}, "id": "c2"},
    )
    assert record["ok"] is False
    assert "invalid arguments" in msg.content.lower()


def test_guard_enforces_timeout():
    msg, record = execute_guarded_tool(
        tool_map={"slow_tool": slow_tool},
        call={"name": "slow_tool", "args": {}, "id": "c3"},
        timeout_seconds=0.05,
    )
    assert record["ok"] is False
    assert "timed out" in msg.content.lower()


def test_graph_runs_omnidesk_tool_against_fake_nest_server(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/ai/find-order"
        assert request.headers["x-service-token"] == "tok"
        return httpx.Response(200, json={"found": True, "order_number": "#1042", "delivery_status": "out for delivery"})

    nest_client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    store = LocalVectorStore(data_dir=tmp_path)
    mock_model = create_mock_chat_model([
        AIMessage(content="", tool_calls=[{"name": "find_order", "args": {"order_number": "1042", "email": "sara@example.com"}, "id": "c1"}]),
        AIMessage(content="Your order #1042 is currently out for delivery."),
    ])

    state = {
        "run_id": "run-tool-1",
        "store": {"id": "store-1", "name": "ABC Fashion"},
        "assistant": {"name": "Captain", "instructions": "", "guidelines": [], "guardrails": [], "scenarios": [], "tools": [], "review_on": False},
        "ticket": {"id": "ticket-1", "channel": "whatsapp", "status": "open", "labels": []},
        "contact": {"id": "contact-1", "name": "Sara", "email_verified": False},
        "message": "Where is order #1042? My email is sara@example.com",
        "history": [{"from": "customer", "text": "Where is order #1042? My email is sara@example.com"}],
        "tool_calls_count": 0,
        "tools_used": [],
        "output_retries": 0,
        "input_tokens": 0,
        "output_tokens": 0,
    }
    result = reply_graph.invoke(
        state,
        config={"configurable": {"chat_model": mock_model, "nest_client": nest_client, "vector_store": store}},
    )

    assert result["tool_calls_count"] == 1
    assert result["tools_used"][0]["name"] == "find_order"
    assert result["tools_used"][0]["ok"] is True
    assert result["outcome"] == Outcome.REPLIED.value
    assert "out for delivery" in result["final_text"]
