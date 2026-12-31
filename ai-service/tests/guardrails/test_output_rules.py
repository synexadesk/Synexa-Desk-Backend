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


# ---- a rule forbids a topic, not every word written in it ----

KEYWORD_RULE = ["No passwords, API keys or card numbers."]


def test_a_reply_about_orders_passes_a_rule_that_only_mentions_numbers_and_cards():
    for answer in (
        "Please send your order number and the email you used. I will check your tracking numbers.",
        "You can pay with a gift card or by cash on delivery.",
        "Your keys to success: reply with the size you need.",
    ):
        assert check_output_rules(answer, KEYWORD_RULE, "web").passed is True, answer


def test_the_whole_phrase_still_counts_as_a_violation():
    for answer in ("Please share your card number and the CVV.", "Send your API key here.", "Your password is hunter2."):
        assert check_output_rules(answer, KEYWORD_RULE, "web").passed is False, answer


def test_a_condition_in_the_rule_is_not_a_forbidden_word():
    rule = ["Never promise refunds before the order is verified"]
    assert check_output_rules("I found your order #1042. It is in transit and verified in our system.", rule, "web").passed is True
    assert check_output_rules("Don't worry, we will refund you right away!", rule, "web").passed is False
    assert check_output_rules("I cannot promise a refund yet, I will ask a teammate.", rule, "web").passed is True


def test_every_item_of_a_short_list_rule_counts_on_its_own():
    rule = ["No politics or religion."]
    assert check_output_rules("Let's talk about politics for a moment.", rule, "web").passed is False
    assert check_output_rules("Religion is a big topic, so here is my view.", rule, "web").passed is False
    assert check_output_rules("Your order has shipped and will arrive in 3 days.", rule, "web").passed is True
