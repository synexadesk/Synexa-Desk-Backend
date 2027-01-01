"""08 Output guard: the plain code checks on a reply."""
from app.v2.checks import run_output_checks

CANCEL_SCENARIO = {
    "title": "Customer wants to cancel",
    "instruction": "Before the cancellation is sent to the team, offer once a 10% discount code SAVE10 for their next order if they keep this one.",
}
ORDER = {"items": ["Linen Kurta"], "total": "500.0", "currency": "AED", "order_number": "#1211", "payment_status": "PAID", "delivery_status": "UNFULFILLED"}
OFFER = "I see you want to cancel your order #1211. Before I do, I can offer you a 10% discount code SAVE10 for your next order if you keep this one."


def _state(scenarios: list[dict]) -> dict:
    return {
        "message": "Please cancel my order #1211", "history": [], "language": "en",
        "assistant": {"instructions": "Be kind.", "guidelines": [], "guardrails": []}, "ticket": {"channel": "api"},
        "order": {"data": ORDER}, "situation": {"action": "cancel", "policy_verdict": "hold", "policy_reason": "offer SAVE10 first"},
        "situation_scenarios": scenarios, "knowledge": {}, "store": {"domains": []},
    }


def test_a_number_from_the_stores_scenario_is_grounded():
    # The 10% comes from the store's cancel scenario, not from the order or the FAQs: the reply must still pass
    result = run_output_checks(_state([CANCEL_SCENARIO]), OFFER)
    assert result["passed"], result["reason"]


def test_a_number_from_nowhere_is_still_caught():
    result = run_output_checks(_state([]), OFFER)
    assert not result["passed"]
    assert "10" in result["reason"]
