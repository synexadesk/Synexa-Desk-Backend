"""LangChain tools, Nest client, and tool guard package."""

from typing import Any, Optional
from langchain_core.tools import BaseTool

from app.tools.knowledge_tool import make_knowledge_tool
from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext, build_omnidesk_tools
from app.tools.store_tools import build_store_tools
from app.vector.local_store import LocalVectorStore

ORDER_TOOL_NAMES = frozenset({"find_order", "suggest_cancel_order", "suggest_refund_order"})


def build_tools_for_state(
    state: dict[str, Any],
    nest_client: Optional[NestClient] = None,
    vector_store: Optional[LocalVectorStore] = None,
) -> list[BaseTool]:
    store_id = str((state.get("store") or {}).get("id") or "")
    ticket = state.get("ticket") or {}
    playground = bool(ticket.get("playground"))
    # A playground test without a chosen customer has no real ticket: its id is only a placeholder
    ticket_id = "" if playground and not ticket.get("real") else str(ticket.get("id") or "")
    contact_id = str((state.get("contact") or {}).get("id") or "")

    assistant_cfg = state.get("assistant") or {}
    context = ToolRunContext(
        store_id=store_id,
        ticket_id=ticket_id,
        contact_id=contact_id,
        playground=playground,
        suggest_cancel_order=bool(assistant_cfg.get("suggest_cancel_order")),
        suggest_refund_order=bool(assistant_cfg.get("suggest_refund_order")),
    )
    client = nest_client or NestClient()

    assistant_id = (state.get("assistant") or {}).get("id")
    tools: list[BaseTool] = [make_knowledge_tool(store_id=store_id, vector_store=vector_store, assistant_id=assistant_id)]
    omnidesk_tools = build_omnidesk_tools(context=context, client=client)
    if not (state.get("store") or {}).get("orders_enabled", True):  # no Shopify connected: nothing to look up or to suggest on
        omnidesk_tools = [t for t in omnidesk_tools if t.name not in ORDER_TOOL_NAMES]
    tools.extend(omnidesk_tools)
    store_tool_configs = (state.get("assistant") or {}).get("tools") or []
    tools.extend(build_store_tools(tool_configs=store_tool_configs, context=context, client=client))
    return tools
