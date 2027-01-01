"""The order lane, in code: O1 details → O2 find the order → O3 the 5 default rules → O4 policy check (LLM) → O5 the merchant's
setting → O6 a waiting card for the team. Auto is not in the plan: nothing here changes Shopify; a person approves every card."""
import json
from datetime import datetime, timezone
from typing import Any, Optional

from app.graph.order_details import _BARE_NUMBER_RE, _EMAIL_RE, _ORDER_NUMBER_RE, pick_number
from app.graph.language import normalize_digits
from app.tools.nest_client import NestClient, NestClientError
from app.v2.llm import call_json
from app.v2.prompts import POLICY_SYSTEM
from app.v2.schemas import PolicyOut

ACTION_NAMES = {"cancel": "cancel_order", "refund": "refund_order"}


def details(state: dict) -> dict[str, Any]:
    """O1: the order number and the email, each checked on its own. Missing ones are asked for, nothing else."""
    guard = state.get("guard") or {}
    facts = state.get("ticket_facts") or {}
    contact = state.get("contact") or {}
    message = normalize_digits(state.get("message") or "")
    number = (guard.get("order_number") or "").strip()
    if not number:  # the guard missed it: the order-number pattern, or a bare number when we had just asked for it
        found = _ORDER_NUMBER_RE.search(message)
        number = next((g for g in (found.groups() if found else ()) if g), "")
        if not number and facts.get("awaiting") == "order_details":
            bare = _BARE_NUMBER_RE.search(message)
            number = bare.group(1) if bare else ""
    number = number or (facts.get("order_number") or "").strip()
    email = (guard.get("order_email") or "").strip()
    if not email:
        found_email = _EMAIL_RE.search(message)
        email = found_email.group(0) if found_email else ""
    if not email and facts.get("awaiting") == "choose_email":
        email = pick_number(message)  # "2" = the customer's second saved email (Nest reads it so)
    email = email or (facts.get("order_email") or "").strip()
    email_state = contact.get("email_state") or "none"
    missing = []
    if not number:
        missing.append("order_number")
    # No email from the chat: Nest uses the customer's own one when it is clear (ready) and asks which one when there are several
    if not email and email_state == "none":
        missing.append("email")
    return {"number": number, "email": email, "missing": missing}


def fetch(state: dict, configurable: dict, number: str, email: str) -> dict[str, Any]:
    """O2: find_order through Nest (live from Shopify, read only). A technical error is raised to the caller."""
    nest = configurable.get("nest_client") or NestClient()
    store_id = (state.get("store") or {}).get("id", "")
    ticket = state.get("ticket") or {}
    ticket_id = ticket.get("id", "") if (not ticket.get("playground") or ticket.get("real")) else ""
    return nest.find_order(store_id, number, email, ticket_id)


def _shipped(order: dict) -> bool:
    status = str(order.get("delivery_status") or "").upper()
    return bool(order.get("shipments")) or status in ("FULFILLED", "PARTIALLY_FULFILLED")


def default_rules(action: str, order: dict, facts: dict) -> Optional[str]:
    """O3: the 5 default rules, the same for every store. Returns why the action is not allowed, or None."""
    if order.get("cancelled_at"):
        return "already_cancelled"
    payment = str(order.get("payment_status") or "").upper()
    if action == "cancel" and _shipped(order):
        return "already_shipped"
    if action == "refund" and payment == "REFUNDED":
        return "already_refunded"
    if facts.get("waiting_card"):
        return "card_waiting"
    return None


def refund_means_cancel(order: dict) -> bool:
    """A refund asked for an order that has not shipped, is not cancelled and has no refund yet: cancelling it gives the money back."""
    payment = str(order.get("payment_status") or "").upper()
    return not order.get("cancelled_at") and not _shipped(order) and payment not in ("REFUNDED", "PARTIALLY_REFUNDED")


def order_facts(order: dict, now: Optional[datetime] = None) -> dict[str, Any]:
    """Numbers the code works out for the policy check (the LLM never does date maths)."""
    now = now or datetime.now(timezone.utc)
    facts: dict[str, Any] = {
        "order_number": order.get("order_number"),
        "payment_status": order.get("payment_status"),
        "delivery_status": order.get("delivery_status"),
        "shipped": _shipped(order),
        "total": order.get("total"),
        "currency": order.get("currency"),
        "items": [i.get("title") for i in (order.get("items") or [])][:10],
    }
    try:
        placed = datetime.fromisoformat(str(order.get("placed_at")).replace("Z", "+00:00"))
        facts["hours_since_order"] = round((now - placed).total_seconds() / 3600, 1)
    except (TypeError, ValueError):
        facts["hours_since_order"] = None
    delivered = [s.get("delivered_at") for s in (order.get("shipments") or []) if s.get("delivered_at")]
    try:
        last = max(datetime.fromisoformat(str(d).replace("Z", "+00:00")) for d in delivered) if delivered else None
        facts["days_since_delivery"] = round((now - last).total_seconds() / 86400, 1) if last else None
    except (TypeError, ValueError):
        facts["days_since_delivery"] = None
    return facts


def policy_check(state: dict, configurable: dict, action: str, facts: dict, policy_chunks: list[dict], scenario_hits: list[dict]) -> tuple[dict, dict, Optional[str]]:
    """O4: the LLM reads the store's policy and the facts. A quote that is not really in the policy turns the answer into unclear."""
    if not policy_chunks:
        return {"verdict": "unclear", "quote": "", "reason": "no policy text found"}, {"input": 0, "output": 0}, None
    scenarios = {s.get("id"): s for s in ((state.get("assistant") or {}).get("scenarios") or [])}
    sc_lines = [f"- {scenarios[h['source_id']].get('title', '')}: {scenarios[h['source_id']].get('instruction', '')}" for h in scenario_hits if h.get("source_id") in scenarios]
    history = "\n".join(f"{m.get('from')}: {m.get('text')}" for m in (state.get("history") or [])[-5:])
    user = (
        f"Action asked for: {action}\n"
        f"<order>{json.dumps(facts, ensure_ascii=False)}</order>\n"
        "<chunks>\n" + "\n".join(f"- {c.get('heading') or c.get('title')}: {c.get('content')}" for c in policy_chunks) + "\n</chunks>\n"
        f"<scenarios>\n{chr(10).join(sc_lines) or '(none)'}\n</scenarios>\n"
        f"<messages>\n{history}\ncustomer: {state.get('message', '')}\n</messages>\n"
        f"An offer from a scenario was already made in this chat: {'yes' if (state.get('ticket_facts') or {}).get('offer_made') else 'no'}"
    )
    out, usage, error = call_json("policy", PolicyOut, POLICY_SYSTEM, user, configurable)
    if out is None:
        return {"verdict": "error", "quote": "", "reason": error or "policy check failed"}, usage, error
    result = out.model_dump()
    if result["verdict"] == "hold" and (state.get("ticket_facts") or {}).get("offer_made"):
        # The scenario's offer was made once already, so the request goes on, but never further than the policy itself:
        # with a policy sentence that allows it, it is allowed (checked just below); without one the team decides (unclear).
        result["verdict"] = "allowed" if result["quote"].strip() else "unclear"
    if result["verdict"] in ("allowed", "not_allowed"):
        policy_text = " ".join(c.get("content", "") for c in policy_chunks)
        quote = " ".join(result["quote"].split())
        if not quote or quote.lower()[:80] not in " ".join(policy_text.split()).lower():
            result = {"verdict": "unclear", "quote": "", "reason": "the quote was not found in the policy"}
    return result, usage, None


def propose(state: dict, configurable: dict, action: str, number: str, email: str, reason: str) -> dict[str, Any]:
    """O6: a waiting card for the team (Nest checks the order again and never makes a double). Playground: pretend only."""
    ticket = state.get("ticket") or {}
    if ticket.get("playground"):
        return {"ok": True, "playground": True, "message": "Test only: a card would be made for the team."}
    nest = configurable.get("nest_client") or NestClient()
    store_id = (state.get("store") or {}).get("id", "")
    try:
        return nest.propose_action(store_id, ticket.get("id", ""), ACTION_NAMES[action], number, reason[:300] or f"The customer asked to {action} the order", email)
    except NestClientError as exc:
        return {"ok": False, "error": str(exc)}
