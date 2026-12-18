from app.guardrails.output_rules import CHANNEL_MAX_LENGTH, check_output_rules


def test_passes_valid_answer_respecting_channel_and_guardrails():
    result = check_output_rules(
        answer="Your order #1042 is in transit and should arrive in 2-4 business days.",
        guardrails=["Never promise a refund", "Do not offer discounts"],
        channel="whatsapp",
    )
    assert result.passed is True
    assert result.reason == "ok"


def test_allows_polite_refusal_of_guarded_topic():
    result = check_output_rules(
        answer="I cannot promise a refund directly, so I am connecting you with a specialist.",
        guardrails=["Never promise a refund"],
        channel="web",
    )
    assert result.passed is True


def test_blocks_store_guardrail_violation():
    result = check_output_rules(
        answer="Don't worry, we will issue a full refund right away!",
        guardrails=["Never promise a refund"],
        channel="web",
    )
    assert result.passed is False
    assert "guardrail" in result.reason.lower()


def test_blocks_leaked_secrets():
    result = check_output_rules(
        answer="Here is our key: sk-proj-1234567890abcdef123456",
        guardrails=[],
        channel="web",
    )
    assert result.passed is False
    assert "secret" in result.reason.lower()


def test_blocks_messages_exceeding_channel_limit():
    too_long = "a" * (CHANNEL_MAX_LENGTH["sms"] + 1)
    result = check_output_rules(answer=too_long, guardrails=[], channel="sms")
    assert result.passed is False
    assert "sms" in result.reason.lower()
