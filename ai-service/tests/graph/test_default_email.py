import json

import httpx
from langchain_core.messages import AIMessage, HumanMessage

from app.graph.build_graph import reply_graph
from app.graph.nodes.agent import _default_email_question
from app.prompts.captain import DEFAULT_EMAIL_DONE, DEFAULT_EMAIL_QUESTION, DEFAULT_EMAIL_QUESTION_START
from app.tools.nest_client import NestClient

EMAILS = [{"n": 1, "email": "a***@x.com", "default": False}, {"n": 2, "email": "b***@y.com", "default": False}]


def test_the_question_is_added_only_when_nest_says_ask_default():
    found = {"name": "find_order", "ok": True, "output": json.dumps({"found": True, "ask_default": True, "emails": EMAILS})}
    plain = {"name": "find_order", "ok": True, "output": json.dumps({"found": True})}
    assert _default_email_question({"tools_used": [found]}) == DEFAULT_EMAIL_QUESTION.format(emails="1) a***@x.com\n2) b***@y.com")
    assert _default_email_question({"tools_used": [plain]}) == ""
    assert _default_email_question({"tools_used": []}) == ""


def test_the_customers_number_becomes_the_default_without_the_llm():
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append({"path": request.url.path, **json.loads(request.content.decode())})
        return httpx.Response(200, json={"ok": True, "email": "b***@y.com"})

    client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    messages = [HumanMessage(content="where is #1042"), AIMessage(content=DEFAULT_EMAIL_QUESTION.format(emails="1) a\n2) b")), HumanMessage(content="2")]
    state = {
        "run_id": "r1",
        "store": {"id": "store-1", "name": "ABC"},
        "assistant": {"name": "Captain", "instructions": "", "guidelines": [], "guardrails": [], "scenarios": [], "tools": [], "review_on": False},
        "ticket": {"id": "ticket-1", "channel": "web", "status": "open", "labels": []},
        "contact": {"id": "c1", "name": "Sara", "email_state": "ask", "emails": EMAILS},
        "message": "2",
        "history": [{"from": "customer", "text": "where is #1042"}, {"from": "assistant", "text": DEFAULT_EMAIL_QUESTION.format(emails="1) a\n2) b")}, {"from": "customer", "text": "2"}],
        "messages": messages,
        "tool_calls_count": 0, "tools_used": [], "output_retries": 0, "input_tokens": 0, "output_tokens": 0,
    }
    result = reply_graph.invoke(state, config={"configurable": {"nest_client": client}})
    assert seen == [{"path": "/internal/ai/default-email", "store_id": "store-1", "ticket_id": "ticket-1", "choice": "2"}]
    assert result["final_text"] == DEFAULT_EMAIL_DONE.format(email="b***@y.com")
    assert DEFAULT_EMAIL_QUESTION_START not in result["final_text"]
