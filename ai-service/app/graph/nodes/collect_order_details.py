from app.graph.order_details import find_order_details, order_request_text
from app.graph.state import ReplyState


def collect_order_details_node(state: ReplyState) -> dict:
    """The customer asks about their order: look for the order number and the email in the whole conversation.
    Something missing → ask for it in ONE message (no LLM). Both found → the agent goes on and checks the order."""
    details = find_order_details(state.get("messages") or [])
    contact = state.get("contact") or {}
    email_state = contact.get("email_state") or "none"  # ready: an email is saved and can be used without asking
    missing = details.missing(email_state)
    update: dict = {
        "order_number": details.order_number,
        "customer_email": details.email or details.email_choice,  # an email, or the number of a saved email, or "" (the saved one is used)
        "order_details_missing": missing,
    }
    if missing:
        update["draft_answer"] = order_request_text(details, email_state, contact.get("emails") or [], state.get("language") or "en")
        update["output_guard_passed"] = True  # our own fixed text, nothing to check
        update["confidence"] = 0.9
    return update
