from app.pipeline.guard import evaluate_guardrails

def test_guardrails():
    res = evaluate_guardrails("Test reply", "order_tracking", 0.95)
    assert res["passed"] is True
