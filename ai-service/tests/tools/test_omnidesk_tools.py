import json
import httpx

from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext, build_omnidesk_tools


def test_omnidesk_tools_take_ids_only_from_run_context():
    calls: list[tuple[str, str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content.decode()) if request.content else dict(request.url.params)
        calls.append((request.method, request.url.path, payload))
        return httpx.Response(200, json={"ok": True, "path": request.url.path})

    client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    ctx = ToolRunContext(store_id="store-9", ticket_id="ticket-9", contact_id="contact-9")
    tools = {t.name: t for t in build_omnidesk_tools(ctx, client)}

    for tool_obj in tools.values():
        fields = set(tool_obj.args_schema.model_fields.keys())
        assert not (fields & {"store_id", "ticket_id", "contact_id"})

    tools["find_order"].invoke({"order_number": "1042", "email": "a@b.com"})
    tools["get_contact_details"].invoke({})
    tools["add_ticket_label"].invoke({"label": "vip"})
    tools["handoff_to_human"].invoke({"reason": "Customer asked for manager"})

    assert [c[1] for c in calls] == [
        "/internal/ai/find-order",
        "/internal/ai/contacts",
        "/internal/ai/labels",
        "/internal/ai/handoff",
    ]
    assert calls[0][2] == {"store_id": "store-9", "order_number": "1042", "email": "a@b.com", "ticket_id": "ticket-9"}
    assert calls[2][2] == {"store_id": "store-9", "ticket_id": "ticket-9", "label": "vip"}


def test_find_order_sends_number_and_email_and_returns_the_json():
    calls: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, json.loads(request.content.decode())))
        return httpx.Response(200, json={"found": True, "order_number": "#1003", "delivery_status": "FULFILLED", "payment_status": "PAID"})

    client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    tools = {t.name: t for t in build_omnidesk_tools(ToolRunContext(store_id="store-9", ticket_id="t-9"), client)}

    assert set(tools["find_order"].args_schema.model_fields.keys()) == {"order_number", "email"}  # the store comes from the run context
    assert "get_order_status" not in tools

    result = json.loads(tools["find_order"].invoke({"order_number": "#1003", "email": "a@b.com"}))
    assert result["found"] is True and result["delivery_status"] == "FULFILLED"
    assert calls == [("/internal/ai/find-order", {"store_id": "store-9", "order_number": "#1003", "email": "a@b.com", "ticket_id": "t-9"})]
    # No email given: only the order number goes out (Nest uses the customer's saved email)
    tools["find_order"].invoke({"order_number": "#1004"})
    assert calls[-1][1] == {"store_id": "store-9", "order_number": "#1004", "ticket_id": "t-9"}
