import json
import httpx
import pytest

from app.tools.nest_client import NestClient, NestClientError


def test_nest_client_sends_service_token_and_reads_json():
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"order_number": "1042", "status": "shipped"})

    client = NestClient(
        base_url="http://nest.internal",
        service_token="secret-tok",
        transport=httpx.MockTransport(handler),
    )
    data = client.find_order("store-1", "1042", "sara@example.com")

    assert data["status"] == "shipped"
    assert len(captured) == 1
    assert captured[0].method == "POST"
    assert captured[0].headers["x-service-token"] == "secret-tok"
    assert captured[0].url.path == "/internal/ai/find-order"
    assert json.loads(captured[0].content.decode()) == {
        "store_id": "store-1",
        "order_number": "1042",
        "email": "sara@example.com",
    }


def test_nest_client_raises_clear_error_on_http_failure_without_leaking_token():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"message": "Forbidden"})

    client = NestClient(
        base_url="http://nest.internal",
        service_token="super-secret-value",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(NestClientError) as exc_info:
        client.add_label("store-1", "ticket-1", "vip")

    assert "403" in str(exc_info.value)
    assert "super-secret-value" not in str(exc_info.value)


def test_nest_client_handles_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    client = NestClient(
        base_url="http://nest.internal",
        service_token="tok",
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(NestClientError) as exc_info:
        client.get_contact("store-1", "ticket-1", "contact-1")

    assert "timed out" in str(exc_info.value).lower()
