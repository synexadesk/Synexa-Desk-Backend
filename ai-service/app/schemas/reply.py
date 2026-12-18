from enum import Enum
from typing import Any, Optional
from pydantic import BaseModel, ConfigDict, Field


class Outcome(str, Enum):
    REPLIED = "replied"
    DRAFTED = "drafted"
    HANDED_OFF = "handed_off"
    RESOLVED = "resolved"
    ERROR = "error"


class StoreInfo(BaseModel):
    id: str
    name: str = ""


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
    emails: list[dict] = Field(default_factory=list)  # [{n, email (masked), default}]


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
    error: Optional[str] = None
