from fastapi.testclient import TestClient

from app.config import settings
from app.main import app
from app.schemas.reply import Outcome, ReplyResponse

client = TestClient(app)


def _sample_payload() -> dict:
    return {
        "run_id": "run-123",
        "store": {"id": "store-1", "name": "ABC Fashion"},
        "assistant": {
            "instructions": "Help customers politely.",
            "guidelines": ["Be short and friendly"],
            "guardrails": ["Never promise a refund"],
            "scenarios": [{"title": "Late order", "instruction": "Check tracking."}],
            "tools": [
                {
                    "id": "tool-1",
                    "name": "track_parcel",
                    "description": "Track parcel status",
                    "parameters": [
                        {
                            "name": "order_id",
                            "type": "string",
                            "description": "Order ID",
                            "required": True,
                        }
                    ],
                }
            ],
            "review_on": True,
        },
        "ticket": {
            "id": "ticket-1",
            "channel": "whatsapp",
            "status": "open",
            "labels": ["vip"],
        },
        "contact": {"name": "Sara", "email_verified": False},
        "history": [{"from": "customer", "text": "Where is order 1042?"}],
    }


def test_reply_requires_token_missing(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", "test-secret-token")
    resp = client.post("/v1/reply", json=_sample_payload())
    assert resp.status_code == 401


def test_reply_rejects_wrong_token(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", "test-secret-token")
    resp = client.post(
        "/v1/reply",
        json=_sample_payload(),
        headers={"x-service-token": "wrong-token"},
    )
    assert resp.status_code == 401


def test_reply_rejects_when_service_token_unconfigured(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", "")
    resp = client.post(
        "/v1/reply",
        json=_sample_payload(),
        headers={"x-service-token": ""},
    )
    assert resp.status_code == 401


def test_reply_returns_drafted_contract_with_valid_token(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "SERVICE_TOKEN", "test-secret-token")

    resp = client.post(
        "/v1/reply",
        json=_sample_payload(),
        headers={"x-service-token": "test-secret-token"},
    )
    assert resp.status_code == 200

    parsed = ReplyResponse.model_validate(resp.json())
    assert parsed.run_id == "run-123"
    assert parsed.outcome == Outcome.DRAFTED
    assert parsed.text != ""
    assert parsed.error is None


def test_outcome_enum_matches_database_values():
    assert [item.value for item in Outcome] == [
        "replied",
        "drafted",
        "handed_off",
        "resolved",
        "error",
        "muted",  # migration 023
    ]


def test_existing_suggest_endpoint_still_works(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    resp = client.post(
        "/suggest",
        json={
            "tenant_id": "tenant-1",
            "conversation_id": "conv-1",
            "user_message": "Where is my package?",
        },
    )
    assert resp.status_code == 200
    assert "suggested_text" in resp.json()
