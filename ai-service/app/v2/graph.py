"""The v2 flow as a LangGraph: prepare → analyze (guard + understand + review, together) → early decision → route →
lanes (knowledge + order, together) → reply → output guard (one rewrite) → QA → decide."""
from langgraph.graph import END, START, StateGraph

from app.v2 import flow
from app.v2.state import V2State


def _ended(state: V2State) -> bool:
    return bool(state.get("stop") or state.get("fixed"))


def build_v2_graph():
    g = StateGraph(V2State)
    for name in ("prepare", "analyze", "early", "route", "lanes", "reply", "output_guard", "qa", "decide"):
        g.add_node(name, getattr(flow, name))
    g.add_edge(START, "prepare")
    g.add_conditional_edges("prepare", lambda s: "decide" if _ended(s) else "analyze", {"decide": "decide", "analyze": "analyze"})
    g.add_conditional_edges("analyze", lambda s: "decide" if _ended(s) else "early", {"decide": "decide", "early": "early"})
    g.add_conditional_edges("early", lambda s: "decide" if _ended(s) else "route", {"decide": "decide", "route": "route"})
    g.add_edge("route", "lanes")
    g.add_conditional_edges("lanes", lambda s: "decide" if _ended(s) else "reply", {"decide": "decide", "reply": "reply"})
    g.add_conditional_edges("reply", lambda s: "decide" if s.get("stop") else "output_guard", {"decide": "decide", "output_guard": "output_guard"})
    g.add_conditional_edges("output_guard", lambda s: "reply" if s.get("rewrite_note") else "qa", {"reply": "reply", "qa": "qa"})
    g.add_edge("qa", "decide")
    g.add_edge("decide", END)
    return g.compile()


v2_graph = build_v2_graph()
