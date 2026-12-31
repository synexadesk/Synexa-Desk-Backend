from typing import Any, Optional
import httpx

from app.config import settings


class NestClientError(RuntimeError):
    """Raised when an internal Nest API call fails or times out."""


class NestClient:
    """Small HTTP client for NestJS /internal/ai/* endpoints."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        service_token: Optional[str] = None,
        timeout: Optional[float] = None,
        transport: Optional[httpx.BaseTransport] = None,
    ):
        self.base_url = (base_url or settings.NEST_INTERNAL_URL).rstrip("/")
        self.service_token = settings.SERVICE_TOKEN if service_token is None else service_token
        self.timeout = timeout if timeout is not None else settings.NEST_TOOL_TIMEOUT_SECONDS
        self.transport = transport

    def _request(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        headers = {"x-service-token": self.service_token}
        try:
            with httpx.Client(base_url=self.base_url, timeout=self.timeout, transport=self.transport) as client:
                response = client.request(method, path, headers=headers, **kwargs)
        except httpx.TimeoutException as exc:
            raise NestClientError(f"Nest request timed out on {path}") from exc
        except httpx.HTTPError as exc:
            raise NestClientError(f"Nest request failed on {path}: {exc}") from exc

        if response.status_code >= 400:
            raise NestClientError(f"Nest returned HTTP {response.status_code} on {path}")
        return response.json() if response.content else {}

    def find_order(self, store_id: str, order_number: str, email: str = "", ticket_id: str = "") -> dict[str, Any]:
        body: dict[str, Any] = {"store_id": store_id, "order_number": order_number}
        if email:
            body["email"] = email
        if ticket_id:
            body["ticket_id"] = ticket_id
        return self._request("POST", "/internal/ai/find-order", json=body)

    def propose_action(self, store_id: str, ticket_id: str, action: str, order_number: str, reason: str, email: str = "", amount: Optional[float] = None) -> dict[str, Any]:
        body: dict[str, Any] = {"store_id": store_id, "ticket_id": ticket_id, "action": action, "order_number": order_number, "reason": reason}
        if email:
            body["email"] = email
        if amount is not None:
            body["amount"] = amount
        return self._request("POST", "/internal/ai/propose-action", json=body)

    def set_default_email(self, store_id: str, ticket_id: str, choice: str) -> dict[str, Any]:
        body = {"store_id": store_id, "ticket_id": ticket_id, "choice": choice}
        return self._request("POST", "/internal/ai/default-email", json=body)

    def get_contact(self, store_id: str, ticket_id: str, contact_id: str = "") -> dict[str, Any]:
        body = {"store_id": store_id, "ticket_id": ticket_id, "contact_id": contact_id or None}
        return self._request("POST", "/internal/ai/contacts", json=body)

    def add_label(self, store_id: str, ticket_id: str, label: str) -> dict[str, Any]:
        body = {"store_id": store_id, "ticket_id": ticket_id, "label": label}
        return self._request("POST", "/internal/ai/labels", json=body)

    def handoff(self, store_id: str, ticket_id: str, reason: str) -> dict[str, Any]:
        body = {"store_id": store_id, "ticket_id": ticket_id, "reason": reason}
        return self._request("POST", "/internal/ai/handoff", json=body)

    def knowledge_search(self, store_id: str, assistant_id: str, query: str, embedding: Optional[list[float]] = None, kinds: Optional[list[str]] = None, top_k: int = 5) -> list[dict[str, Any]]:
        """v2: hybrid knowledge / scenario search (meaning + words) in Nest"""
        body: dict[str, Any] = {"store_id": store_id, "assistant_id": assistant_id, "query": query[:1000], "kinds": kinds or ["faq", "document"], "top_k": top_k}
        if embedding:
            body["embedding"] = embedding
        return self._request("POST", "/internal/ai/knowledge/search", json=body).get("results") or []

    def run_store_tool(
        self,
        store_id: str,
        ticket_id: str,
        contact_id: str,
        tool_id: str,
        arguments: dict[str, Any],
    ) -> dict[str, Any]:
        body = {
            "store_id": store_id,
            "ticket_id": ticket_id,
            "contact_id": contact_id,
            "tool_id": tool_id,
            "arguments": arguments,
        }
        return self._request("POST", "/internal/ai/tools/run", json=body)
