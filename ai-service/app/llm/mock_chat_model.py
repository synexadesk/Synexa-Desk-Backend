from collections.abc import Iterator, Sequence
import re
from typing import Any, Callable
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import Runnable
from langchain_core.tools import BaseTool

_REFERENCE_RE = re.compile(r"<reference>\s*(.*?)\s*</reference>", re.DOTALL)


def _extract_reference_snippet(messages: list[BaseMessage]) -> str:
    for msg in messages:
        if msg.type != "system":
            continue
        match = _REFERENCE_RE.search(str(msg.content))
        if match:
            first_line = match.group(1).strip().splitlines()[0].lstrip("- ").strip()
            return re.sub(r"^\[[^\]]+\]\s*", "", first_line)
    return ""


def _default_mock_reply(messages: list[BaseMessage]) -> AIMessage:
    snippet = _extract_reference_snippet(messages)
    if snippet:
        content = snippet
    else:
        last_human = next((str(m.content) for m in reversed(messages) if m.type == "human"), "")
        content = (
            f"Thanks for reaching out about '{last_human}'. "
            "We have received your message and are happy to help."
        )
    return AIMessage(
        content=content,
        usage_metadata={"input_tokens": 40, "output_tokens": 20, "total_tokens": 60},
    )


class MockChatModel(GenericFakeChatModel):
    """LangChain GenericFakeChatModel subclass that supports bind_tools for LangGraph."""

    bound_tools: list[Any] = []

    def bind_tools(
        self,
        tools: Sequence[dict[str, Any] | type | Callable[..., Any] | BaseTool],
        *,
        tool_choice: str | None = None,
        **kwargs: Any,
    ) -> Runnable[Any, AIMessage]:
        self.bound_tools = list(tools)
        return self

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        try:
            message = next(self.messages)
            ai_message = AIMessage(content=message) if isinstance(message, str) else message
        except StopIteration:
            ai_message = _default_mock_reply(messages)
        return ChatResult(generations=[ChatGeneration(message=ai_message)])


def create_mock_chat_model(responses: Sequence[AIMessage | str] | None = None) -> MockChatModel:
    iterator: Iterator[AIMessage | str] = iter(responses or ())
    return MockChatModel(messages=iterator)
