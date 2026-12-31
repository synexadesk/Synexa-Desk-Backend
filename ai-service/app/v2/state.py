from typing import Any, Optional, TypedDict

# A rewrite after the output guard (or a store-tool round) runs only while the run has used fewer LLM calls than this.
# The usual calls: guard, understand, relevance, policy, reply, QA (the long-chat review is not counted).
CALL_CAP = 6
STRIKES_FOR_ACTION = 3  # the 3rd strike in 24 hours: a person (injection) or muted (only junk)
UNCLEAR_FOR_HANDOFF = 3
FAILED_LOOKUPS_FOR_HANDOFF = 3
REVIEW_AFTER_MESSAGES = 10  # the review of a long chat: at the 11th customer message, then every 5th
REVIEW_EVERY = 5


class V2State(TypedDict, total=False):
    run_id: str
    store: dict[str, Any]
    assistant: dict[str, Any]
    ticket: dict[str, Any]
    contact: dict[str, Any]
    message: str  # the new message(s), joined
    new_messages: list[str]
    attachments: list[str]  # one line per attachment of the new messages: "[image: photo.jpg · Broken bottle]"
    history: list[dict[str, str]]  # [{from, text}]: the last messages before the new ones
    chat_summary: str
    ticket_facts: dict[str, Any]
    strikes: list[dict[str, Any]]  # this customer's strikes in the last 24 hours: [{reason, at}]
    customer_message_count: int

    language: str
    guard: dict[str, Any]
    understand: dict[str, Any]
    review: dict[str, Any]
    triage: dict[str, Any]
    lanes: list[str]
    action: str  # none | cancel | refund

    knowledge: dict[str, Any]  # answer_chunks, policy_chunks, scenario_hits
    relevance: dict[str, Any]
    order: dict[str, Any]  # what the order lane found and did
    situation: dict[str, Any]
    fixed: Optional[dict[str, Any]]  # a fixed text answer: {key, text, reason}
    stop: Optional[dict[str, Any]]  # the flow ends early: {outcome, reason, text}

    draft: str
    rewrite_note: str
    guard_out: dict[str, Any]
    output_retries: int
    qa: dict[str, Any]

    needs_team: list[str]
    actions: list[dict[str, Any]]  # for Nest: strikes, flags, ticket facts, labels, notes
    sources: list[dict[str, Any]]
    tools_used: list[dict[str, Any]]
    calls: int
    usage: dict[str, int]
    trace: dict[str, Any]
    errors: list[str]

    canary: str
    situation_scenarios: list[dict[str, Any]]

    outcome: str
    final_text: str
    reason: str
    error: Optional[str]
