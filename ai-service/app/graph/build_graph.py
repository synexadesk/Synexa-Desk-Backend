from langchain_core.messages import AIMessage
from langgraph.graph import END, START, StateGraph

from app.graph.nodes.add_scenario import add_scenario_node
from app.graph.nodes.agent import agent_node
from app.graph.nodes.classify import classify_node
from app.graph.nodes.collect_order_details import collect_order_details_node
from app.graph.nodes.decide import decide_node
from app.graph.nodes.default_email import default_email_node
from app.graph.nodes.input_guard import input_guard_node
from app.graph.nodes.output_guard import output_guard_node
from app.graph.nodes.retrieve import retrieve_node
from app.graph.nodes.route import route_node
from app.graph.nodes.run_tools import run_tools_node
from app.graph.nodes.triage import triage_node
from app.graph.state import MAX_TOOL_CALLS, ReplyState, RouteTarget
from app.tools.guard import broken_tool


def _after_input_guard(state: ReplyState) -> str:
    return "classify" if state.get("input_guard_passed", True) else "decide"


def _after_route(state: ReplyState) -> str:
    target = state.get("route_target", RouteTarget.RETRIEVE.value)
    if target == RouteTarget.HANDED_OFF.value:
        return "decide"
    if target == RouteTarget.DEFAULT_EMAIL.value:
        return "default_email"
    if target == RouteTarget.ORDER_DETAILS.value:
        return "collect_order_details"
    if target == RouteTarget.SCENARIO.value:
        return "add_scenario"
    return "retrieve"


def _after_collect_order_details(state: ReplyState) -> str:
    if state.get("order_details_missing"):
        return "decide"  # we ask for them now; the customer's next message continues
    return "add_scenario" if state.get("matched_scenario") else "retrieve"


def _after_agent(state: ReplyState) -> str:
    messages = state.get("messages") or []
    last_msg = messages[-1] if messages else None
    has_tool_calls = isinstance(last_msg, AIMessage) and bool(getattr(last_msg, "tool_calls", None))

    if has_tool_calls and state.get("tool_calls_count", 0) < MAX_TOOL_CALLS:
        return "run_tools"
    if has_tool_calls and not state.get("draft_answer"):
        return "decide"
    return "output_guard"


def _after_run_tools(state: ReplyState) -> str:
    # A tool broke (took too long, or failed): stop here, a person takes the chat (see decide)
    return "decide" if broken_tool(state.get("tools_used")) else "agent"


def _after_output_guard(state: ReplyState) -> str:
    return "agent" if state.get("should_retry") else "decide"


def build_reply_graph():
    graph = StateGraph(ReplyState)

    graph.add_node("input_guard", input_guard_node)
    graph.add_node("classify", classify_node)
    graph.add_node("triage", triage_node)
    graph.add_node("route", route_node)
    graph.add_node("collect_order_details", collect_order_details_node)
    graph.add_node("default_email", default_email_node)
    graph.add_node("add_scenario", add_scenario_node)
    graph.add_node("retrieve", retrieve_node)
    graph.add_node("agent", agent_node)
    graph.add_node("run_tools", run_tools_node)
    graph.add_node("output_guard", output_guard_node)
    graph.add_node("decide", decide_node)

    graph.add_edge(START, "input_guard")
    graph.add_conditional_edges("input_guard", _after_input_guard, {"classify": "classify", "decide": "decide"})
    graph.add_edge("classify", "triage")
    graph.add_edge("triage", "route")
    graph.add_conditional_edges(
        "route",
        _after_route,
        {"decide": "decide", "default_email": "default_email", "collect_order_details": "collect_order_details", "add_scenario": "add_scenario", "retrieve": "retrieve"},
    )
    graph.add_edge("default_email", "decide")
    graph.add_conditional_edges(
        "collect_order_details",
        _after_collect_order_details,
        {"decide": "decide", "add_scenario": "add_scenario", "retrieve": "retrieve"},
    )
    graph.add_edge("add_scenario", "retrieve")
    graph.add_edge("retrieve", "agent")
    graph.add_conditional_edges(
        "agent",
        _after_agent,
        {"run_tools": "run_tools", "output_guard": "output_guard", "decide": "decide"},
    )
    graph.add_conditional_edges("run_tools", _after_run_tools, {"agent": "agent", "decide": "decide"})
    graph.add_conditional_edges("output_guard", _after_output_guard, {"agent": "agent", "decide": "decide"})
    graph.add_edge("decide", END)

    return graph.compile()


reply_graph = build_reply_graph()
