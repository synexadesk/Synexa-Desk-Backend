import json

from app.tools import build_tools_for_state


class ExplodingClient:
    """A Nest client that fails the test if any tool talks to the real backend."""

    def __getattr__(self, name):
        raise AssertionError(f"the Playground must not call Nest: {name}")


def _tools(ticket: dict, assistant_tools=None):
    state = {"store": {"id": "s1"}, "ticket": ticket, "contact": {"id": "c1"}, "assistant": {"tools": assistant_tools or []}}
    return {t.name: t for t in build_tools_for_state(state, nest_client=ExplodingClient())}


def test_write_tools_only_pretend_in_the_playground():
    tools = _tools({"id": "playground", "channel": "web", "playground": True})
    label = json.loads(tools["add_ticket_label"].invoke({"label": "vip"}))
    handoff = json.loads(tools["handoff_to_human"].invoke({"reason": "angry customer"}))
    assert label["playground"] and handoff["playground"]


def test_read_tools_need_a_test_customer():
    tools = _tools({"id": "playground", "channel": "web", "playground": True})
    assert "no test customer" in tools["get_contact_details"].invoke({}).lower()


def test_store_tools_are_not_called_without_a_test_customer():
    cfg = [{"id": "t1", "name": "track_parcel", "description": "Track", "parameters": [{"name": "code", "type": "string", "required": True}]}]
    tools = _tools({"id": "playground", "channel": "web", "playground": True}, cfg)
    assert "not called" in tools["track_parcel"].invoke({"code": "X1"})
