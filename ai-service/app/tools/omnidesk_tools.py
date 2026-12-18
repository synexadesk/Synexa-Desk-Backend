from dataclasses import dataclass
import json
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field

from app.tools.nest_client import NestClient


@dataclass(frozen=True)
class ToolRunContext:
    store_id: str
    ticket_id: str
    contact_id: str = ""
    playground: bool = False  # Playground test: write tools only pretend, and there may be no test customer


class FindOrderInput(BaseModel):
    order_number: str = Field(min_length=1, max_length=64, description="The order number exactly as the customer wrote it, e.g. '#1003' or '1003'.")
    email: str = Field(default="", max_length=200, description="Only when the customer gave an email for this order: that email address, or the number (1, 2 ...) of one of their saved emails. Leave it empty otherwise: the customer's saved email is used.")


class GetContactInput(BaseModel):
    pass


class AddLabelInput(BaseModel):
    label: str = Field(min_length=1, max_length=64, description="Label name to add to the ticket.")


class HandoffInput(BaseModel):
    reason: str = Field(min_length=1, max_length=300, description="Short reason for handing off to a human agent.")


NO_TEST_CUSTOMER = json.dumps({"note": "Playground: no test customer was chosen, so there is no real order or contact data."})


def build_omnidesk_tools(context: ToolRunContext, client: NestClient) -> list[BaseTool]:
    # store_id, ticket_id and contact_id come from context, never from LLM arguments.
    @tool("find_order", args_schema=FindOrderInput)
    def find_order(order_number: str, email: str = "") -> str:
        """Find an order in the Shopify store by its order number and the customer's email, and return its details as JSON
        (status, items, total, tracking). Use it every time the conversation is about finding or checking an order
        (where is it, track it, return it, cancel it, change it) and the customer has given the order number.
        Pass an email only when the customer gave one for this order; otherwise leave it out, the customer's saved email is used.
        Call it again whenever they give a different order number or email. If the result says needs_email, ask which email."""
        data = client.find_order(context.store_id, order_number, email, context.ticket_id)  # Nest looks it up live in Shopify
        return json.dumps(data, ensure_ascii=False)

    @tool("get_contact_details", args_schema=GetContactInput)
    def get_contact_details() -> str:
        """Get the current customer's contact details for this ticket."""
        if context.playground and not context.ticket_id:
            return NO_TEST_CUSTOMER
        data = client.get_contact(context.store_id, context.ticket_id, context.contact_id)
        return json.dumps(data, ensure_ascii=False)

    @tool("add_ticket_label", args_schema=AddLabelInput)
    def add_ticket_label(label: str) -> str:
        """Add a descriptive label to the current ticket."""
        if context.playground:  # a test never changes a real ticket
            return json.dumps({"ok": True, "playground": True, "note": f"Test only: the label '{label}' would be added."})
        data = client.add_label(context.store_id, context.ticket_id, label)
        return json.dumps(data, ensure_ascii=False)

    @tool("handoff_to_human", args_schema=HandoffInput)
    def handoff_to_human(reason: str) -> str:
        """Hand the conversation over to a human support agent."""
        if context.playground:
            return json.dumps({"ok": True, "playground": True, "note": f"Test only: the chat would be handed to a person ({reason})."})
        data = client.handoff(context.store_id, context.ticket_id, reason)
        return json.dumps(data, ensure_ascii=False)

    return [find_order, get_contact_details, add_ticket_label, handoff_to_human]
