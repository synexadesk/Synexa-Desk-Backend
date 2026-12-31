import json

from app.graph.order_details import numbered
from app.graph.plain_text import to_plain_text
from langchain_core.messages import AIMessage, SystemMessage
from langchain_core.runnables import RunnableConfig

from app.graph.state import MAX_TOOL_CALLS, ReplyState
from app.llm.router import get_chat_model
from app.prompts.captain import DEFAULT_EMAIL_QUESTION, build_system_prompt
from app.prompts.fixed_texts import localized
from app.tools import build_tools_for_state


def _extract_usage(ai_msg: AIMessage, state: ReplyState) -> tuple[int, int]:
    meta = getattr(ai_msg, "usage_metadata", None) or {}
    prev_in = state.get("input_tokens", 0)
    prev_out = state.get("output_tokens", 0)
    return prev_in + int(meta.get("input_tokens", 0)), prev_out + int(meta.get("output_tokens", 0))


def _default_email_question(state: ReplyState) -> str:
    """The order was found and the customer has several emails with no default: the answer also asks which one is their default"""
    for item in state.get("tools_used") or []:
        if item.get("name") != "find_order" or not item.get("ok"):
            continue
        try:
            result = json.loads(item.get("output") or "{}")
        except ValueError:
            continue
        if result.get("ask_default") and result.get("emails"):
            return localized(state.get("language") or "en", "default_email_question", DEFAULT_EMAIL_QUESTION).format(emails=numbered(result["emails"]))
    return ""


def agent_node(state: ReplyState, config: RunnableConfig) -> dict:
    configurable = config.get("configurable") or {}
    chat_model = configurable.get("chat_model") or get_chat_model()
    tools = configurable.get("tools")
    if tools is None:
        tools = build_tools_for_state(
            state,
            nest_client=configurable.get("nest_client"),
            vector_store=configurable.get("vector_store"),
        )

    if tools and state.get("tool_calls_count", 0) < MAX_TOOL_CALLS:
        chat_model = chat_model.bind_tools(tools)

    system_prompt = build_system_prompt(
        assistant=state.get("assistant") or {},
        store=state.get("store") or {},
        scenario_instruction=state.get("scenario_instruction", ""),
        retrieved_docs=state.get("retrieved_docs") or [],
        order_details={"order_number": state.get("order_number", ""), "email": state.get("customer_email", "")},
        language=state.get("language") or "en",
    )
    prompt_messages = [SystemMessage(content=system_prompt), *(state.get("messages") or [])]
    ai_msg = chat_model.invoke(prompt_messages)

    input_tokens, output_tokens = _extract_usage(ai_msg, state)
    draft = to_plain_text(str(ai_msg.content or ""))
    question = _default_email_question(state) if draft and not getattr(ai_msg, "tool_calls", None) else ""
    return {
        "messages": [ai_msg],
        "draft_answer": f"{draft}\n\n{question}" if question else draft,
        "model_name": getattr(chat_model, "model_name", "mock-chat"),
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
    }
