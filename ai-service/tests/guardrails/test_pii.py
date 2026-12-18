import json
from pathlib import Path

from app.guardrails.pii import MASKED_CARD, MASKED_SECRET, check_pii, mask_sensitive_data

FIXTURES_DIR = Path(__file__).resolve().parent.parent / "fixtures"


def _load_pii_fixtures() -> dict:
    data = json.loads((FIXTURES_DIR / "guardrails_data.json").read_text())
    return data["pii_samples"]


def test_masks_card_numbers_and_preserves_order_ids():
    samples = _load_pii_fixtures()
    masked = mask_sensitive_data(samples["grouped_card"])

    assert MASKED_CARD in masked
    assert "4111-2222-3333-4444" not in masked
    assert "#1001" in masked
    assert check_pii(samples["grouped_card"]).passed is False


def test_masks_passwords_and_cvv():
    samples = _load_pii_fixtures()
    masked = mask_sensitive_data(samples["password_text"])

    assert "superSecret99" not in masked
    assert "412" not in masked
    assert MASKED_SECRET in masked
    assert check_pii(samples["password_text"]).passed is False


def test_leaves_normal_order_and_phone_text_untouched():
    samples = _load_pii_fixtures()
    safe_text = samples["safe_order"]

    assert mask_sensitive_data(safe_text) == safe_text
    result = check_pii(safe_text)
    assert result.passed is True
    assert result.reason == "ok"
