"""LangChain tools, Nest client, and tool guard package."""

from typing import Any, Optional
from langchain_core.tools import BaseTool

from app.tools.knowledge_tool import make_knowledge_tool
from app.tools.nest_client import NestClient
from app.tools.omnidesk_tools import ToolRunContext, build_omnidesk_tools
from app.tools.store_tools import build_store_tools
from app.vector.local_store import LocalVectorStore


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

    context = ToolRunContext(store_id=store_id, ticket_id=ticket_id, contact_id=contact_id, playground=playground)
    client = nest_client or NestClient()

    assistant_id = (state.get("assistant") or {}).get("id")
    tools: list[BaseTool] = [make_knowledge_tool(store_id=store_id, vector_store=vector_store, assistant_id=assistant_id)]
    tools.extend(build_omnidesk_tools(context=context, client=client))
    store_tool_configs = (state.get("assistant") or {}).get("tools") or []
    tools.extend(build_store_tools(tool_configs=store_tool_configs, context=context, client=client))
    return tools
