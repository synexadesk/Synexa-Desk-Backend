import json
import httpx
import pytest
from pydantic import ValidationError

from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext
from app.tools.store_tools import build_store_tools


def test_store_tools_build_runtime_schema_and_call_nest_route():
    captured_bodies: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/ai/tools/run"
        captured_bodies.append(json.loads(request.content.decode()))
        return httpx.Response(200, json={"tracking": "In transit"})

    client = NestClient(base_url="http://nest.internal", service_token="tok", transport=httpx.MockTransport(handler))
    ctx = ToolRunContext(store_id="store-1", ticket_id="ticket-1", contact_id="contact-1")
    configs = [
        {
            "id": "tool-uuid-1",
            "name": "track_parcel",
            "description": "Track courier shipment",
            "parameters": [
                {"name": "tracking_code", "type": "string", "description": "Courier code", "required": True},
                {"name": "include_history", "type": "boolean", "description": "Verbose", "required": False},
            ],
        }
    ]

    tools = build_store_tools(configs, ctx, client)
    assert len(tools) == 1
    tool_obj = tools[0]
    assert tool_obj.name == "track_parcel"

    result = json.loads(tool_obj.invoke({"tracking_code": "PK-99"}))
    assert result["tracking"] == "In transit"
    assert captured_bodies[0] == {
        "store_id": "store-1",
        "ticket_id": "ticket-1",
        "contact_id": "contact-1",
        "tool_id": "tool-uuid-1",
        "arguments": {"tracking_code": "PK-99"},
    }

    with pytest.raises(ValidationError):
        tool_obj.args_schema.model_validate({})
