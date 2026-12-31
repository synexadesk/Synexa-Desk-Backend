from enum import Enum
from typing import Annotated, Any, Optional, TypedDict
from langchain_core.messages import BaseMessage
from langgraph.graph.message import add_messages

MAX_TOOL_CALLS = 5
MAX_OUTPUT_RETRIES = 1
CONFIDENCE_AUTO_REPLY = 0.7
CONFIDENCE_MIN_DRAFT = 0.3


class RouteTarget(str, Enum):
    HANDED_OFF = "handed_off"
    SCENARIO = "scenario"
    RETRIEVE = "retrieve"
    ORDER_DETAILS = "order_details"
    DEFAULT_EMAIL = "default_email"


class ReplyState(TypedDict, total=False):
    run_id: str
    store: dict[str, Any]
    assistant: dict[str, Any]
    ticket: dict[str, Any]
    contact: dict[str, Any]
    message: str
    history: list[dict[str, str]]

    messages: Annotated[list[BaseMessage], add_messages]
    input_guard_passed: bool
    input_guard_reason: str
    masked_message: str

    intent: str
    sentiment: str
    language: str
    confidence: float
    triage: dict[str, Any]  # topic, label, priority, language, source (see graph/ticket_triage.py)

    route_target: str
    order_number: str
    customer_email: str
    order_details_missing: list[str]
    matched_scenario: Optional[dict[str, Any]]
    scenario_instruction: str

    retrieved_docs: list[dict[str, Any]]
    sources: list[dict[str, Any]]

    draft_answer: str
    tool_calls_count: int
    tools_used: list[dict[str, Any]]

    output_guard_passed: bool
    output_guard_reason: str
    output_retries: int
    should_retry: bool

    outcome: str
    final_text: str
    model_name: str
    input_tokens: int
    output_tokens: int
    error: Optional[str]
