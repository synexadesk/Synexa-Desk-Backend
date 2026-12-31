"""A store without Shopify cannot look up orders, so the assistant must not ask for order numbers or use the order tools."""
from app.graph.nodes.route import route_node
from app.tools import build_tools_for_state

ORDER_TOOLS = {"find_order", "suggest_cancel_order", "suggest_refund_order"}


def state(orders_enabled=None, **assistant):
    store = {"id": "s1"} if orders_enabled is None else {"id": "s1", "orders_enabled": orders_enabled}
    return {"store": store, "assistant": {"id": "a1", **assistant}, "ticket": {"id": "t1", "channel": "web"}, "intent": "order_status", "masked_message": "where is my order 1234", "messages": []}


def test_order_questions_ask_for_details_when_shopify_is_connected():
    assert route_node(state(True))["route_target"] == "order_details"
    assert route_node(state())["route_target"] == "order_details"  # older callers do not send the flag


def test_without_shopify_the_order_flow_is_skipped():
    assert route_node(state(False))["route_target"] == "retrieve"


def test_order_tools_follow_the_flag():
    flags = {"suggest_cancel_order": True, "suggest_refund_order": True}
    on = {t.name for t in build_tools_for_state(state(True, **flags))}
    off = {t.name for t in build_tools_for_state(state(False, **flags))}
    assert ORDER_TOOLS <= on
    assert not (ORDER_TOOLS & off)
    assert {"handoff_to_human", "add_ticket_label"} <= off  # the other tools stay
