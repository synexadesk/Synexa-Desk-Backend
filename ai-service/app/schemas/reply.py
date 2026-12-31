from enum import Enum
from typing import Any, Optional
from pydantic import BaseModel, ConfigDict, Field


class Outcome(str, Enum):
    REPLIED = "replied"
    DRAFTED = "drafted"
    HANDED_OFF = "handed_off"
    RESOLVED = "resolved"
    ERROR = "error"
    MUTED = "muted"  # v2: three junk strikes in 24 hours: no reply, no agent


class StoreInfo(BaseModel):
    id: str
    name: str = ""
    orders_enabled: bool = True  # False: no Shopify is connected, so no order can be looked up (and none is asked for)
    domains: list[str] = Field(default_factory=list)  # v2: the store's own web domains (a link in a reply must be on one of them)


class ScenarioConfig(BaseModel):
    id: Optional[str] = None
    title: str
    description: str = ""
    instruction: str


class ToolParameter(BaseModel):
    name: str
    type: str = "string"
    description: str = ""
    required: bool = False


class StoreToolConfig(BaseModel):
    id: str
    name: str
    description: str = ""
    parameters: list[ToolParameter] = Field(default_factory=list)
    require_email_verification: bool = False


class AssistantConfig(BaseModel):
    id: Optional[str] = None
    name: str = "Captain"
    instructions: str = ""
    guidelines: list[str] = Field(default_factory=list)
    guardrails: list[str] = Field(default_factory=list)
    scenarios: list[ScenarioConfig] = Field(default_factory=list)
    tools: list[StoreToolConfig] = Field(default_factory=list)
    review_on: bool = False
    suggest_cancel_order: bool = False  # the AI may SUGGEST cancelling an order (a person approves)
    suggest_refund_order: bool = False  # the AI may SUGGEST refunding an order (a person approves)


class TicketInfo(BaseModel):
    id: str
    channel: str
    status: str = "open"
    labels: list[str] = Field(default_factory=list)
    real: bool = False  # Playground only: the ticket id is a real ticket, used to read that customer's orders
    playground: bool = False  # a test from the Playground: the tools may only READ, nothing real is changed


class ContactInfo(BaseModel):
    id: Optional[str] = None
    name: str = ""
    email: Optional[str] = None
    phone: Optional[str] = None
    email_verified: bool = False
    # ready = orders can be looked up (one email, or a default the customer chose); ask = several emails, none chosen; none = no email yet
    email_state: str = "none"
    emails: list[dict] = Field(default_factory=list)  # [{n, email, default}]


class HistoryMessage(BaseModel):
    # Contract JSON uses `"from"`, which is a reserved keyword in Python.
    model_config = ConfigDict(populate_by_name=True)

    sender: str = Field(alias="from")
    text: str


class ReplyRequest(BaseModel):
    run_id: str
    store: StoreInfo
    assistant: AssistantConfig = Field(default_factory=AssistantConfig)
    ticket: TicketInfo
    contact: ContactInfo = Field(default_factory=ContactInfo)
    message: Optional[str] = None
    history: list[HistoryMessage] = Field(default_factory=list)
    # v2 (all optional, so the old flow keeps working)
    pipeline: Optional[str] = None  # "v2" = the new flow
    new_messages: list[str] = Field(default_factory=list)  # the customer's new message(s) joined in one run (the 2.5 s wait)
    attachments: list[str] = Field(default_factory=list)  # one line per attachment of the new messages
    chat_summary: str = ""
    ticket_facts: dict[str, Any] = Field(default_factory=dict)
    strikes: list[dict[str, Any]] = Field(default_factory=list)  # this customer's strikes in the last 24 hours
    customer_message_count: int = 0


class SourceRef(BaseModel):
    type: str
    id: str
    title: Optional[str] = None


class ToolUsage(BaseModel):
    name: str
    ok: bool = True
    input: Optional[dict[str, Any]] = None
    output: Optional[str] = None
    ms: Optional[int] = None


class GuardStatus(BaseModel):
    input: str = "ok"
    output: str = "ok"
    reason: Optional[str] = None


class UsageInfo(BaseModel):
    model: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: int = 0


class TriageInfo(BaseModel):
    """What the AI thinks the ticket is about. Nest puts the label and the priority on the ticket (a raise only)."""
    language: str = "en"  # en | ur | roman_ur
    topic: Optional[str] = None
    label: Optional[str] = None  # the label to put on the ticket, or none
    priority: str = "normal"  # low | normal | high | urgent
    source: str = "rules"  # rules | llm


class ReplyResponse(BaseModel):
    run_id: str
    outcome: Outcome
    text: str = ""
    confidence: float = 0.0
    intent: str = ""
    sentiment: str = "neutral"
    sources: list[SourceRef] = Field(default_factory=list)
    tools_used: list[ToolUsage] = Field(default_factory=list)
    guard: GuardStatus = Field(default_factory=GuardStatus)
    usage: UsageInfo = Field(default_factory=UsageInfo)
    triage: Optional[TriageInfo] = None
    error: Optional[str] = None
    # v2
    pipeline: Optional[str] = None
    reason: Optional[str] = None  # why decide picked this outcome (a reason code)
    actions: list[dict[str, Any]] = Field(default_factory=list)  # for Nest: strikes, flags, ticket facts, labels, notes, activity lines
    trace: dict[str, Any] = Field(default_factory=dict)  # what each step decided
