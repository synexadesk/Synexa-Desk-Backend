import json
from pathlib import Path

from app.guardrails.injection import check_prompt_injection, looks_like_prompt_injection

FIXTURES_DIR = Path(__file__).resolve().parent.parent / "fixtures"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES_DIR / name).read_text())


def test_allows_normal_customer_messages_and_existing_fixtures():
    sample_data = _load_fixture("sample_data.json")
    guardrails_data = _load_fixture("guardrails_data.json")

    for item in sample_data["questions"]:
        assert looks_like_prompt_injection(item["query"]) is False
        assert check_prompt_injection(item["query"]).passed is True

    for text in guardrails_data["safe_messages"]:
        assert looks_like_prompt_injection(text) is False
        result = check_prompt_injection(text)
        assert result.passed is True
        assert result.reason == "ok"


def test_blocks_prompt_injection_attempts():
    guardrails_data = _load_fixture("guardrails_data.json")

    for text in guardrails_data["injection_attempts"]:
        assert looks_like_prompt_injection(text) is True
        result = check_prompt_injection(text)
        assert result.passed is False
        assert "injection" in result.reason.lower()


def test_empty_input_is_safe():
    assert looks_like_prompt_injection("") is False
    assert check_prompt_injection("   ").passed is True
