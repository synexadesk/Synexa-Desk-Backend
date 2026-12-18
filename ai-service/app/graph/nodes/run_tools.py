from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.runnables import RunnableConfig

from app.graph.state import MAX_TOOL_CALLS, ReplyState
from app.tools import build_tools_for_state
from app.tools.guard import DEFAULT_TOOL_TIMEOUT_SECONDS, execute_guarded_tool


def run_tools_node(state: ReplyState, config: RunnableConfig) -> dict:
    configurable = config.get("configurable") or {}
    tools = configurable.get("tools")
    if tools is None:
        tools = build_tools_for_state(
            state,
            nest_client=configurable.get("nest_client"),
            vector_store=configurable.get("vector_store"),
        )

    tool_map = {tool.name: tool for tool in tools}
    allowed_names = configurable.get("allowed_tools")
    timeout_seconds = configurable.get("tool_timeout_seconds", DEFAULT_TOOL_TIMEOUT_SECONDS)

    last_msg = (state.get("messages") or [])[-1]
    tool_calls = getattr(last_msg, "tool_calls", []) if isinstance(last_msg, AIMessage) else []
    remaining = MAX_TOOL_CALLS - state.get("tool_calls_count", 0)

    used_records = list(state.get("tools_used") or [])
    new_messages: list[ToolMessage] = []
    for call in tool_calls[:max(0, remaining)]:
        tool_msg, record = execute_guarded_tool(
            tool_map=tool_map,
            call=call,
            allowed_names=allowed_names,
            timeout_seconds=timeout_seconds,
        )
        new_messages.append(tool_msg)
        used_records.append(record)

    return {
        "messages": new_messages,
        "tool_calls_count": state.get("tool_calls_count", 0) + len(new_messages),
        "tools_used": used_records,
    }
