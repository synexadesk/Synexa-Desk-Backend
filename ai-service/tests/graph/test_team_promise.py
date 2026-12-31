import json

from app.graph.language import ROMAN_UR
from app.graph.nodes.decide import decide_node
from app.prompts.captain import HANDOFF_MESSAGE
from app.prompts.fixed_texts import ROMAN

FOUND = {"name": "find_order", "ok": True, "output": json.dumps({"found": True, "order_number": "#1193"})}


def _suggested(ok: bool):
    return {"name": "suggest_refund_order", "ok": True, "output": json.dumps({"ok": ok, "message": "..."})}


def _state(draft, tools_used, **more):
    return {"input_guard_passed": True, "output_guard_passed": True, "tools_used": tools_used, "messages": [], "confidence": 0.9,
            "draft_answer": draft, "assistant": {"review_on": False}, **more}


def test_a_promise_without_a_suggestion_goes_to_a_person():
    result = decide_node(_state("I found your order #1193. I will forward your refund request to the team for review.", [FOUND]))
    assert result == {"outcome": "handed_off", "final_text": HANDOFF_MESSAGE}


def test_a_promise_with_a_saved_suggestion_is_sent():
    draft = "I have passed your refund request to our team. Our team will review it and confirm."
    assert decide_node(_state(draft, [FOUND, _suggested(True)])) == {"outcome": "replied", "final_text": draft}


def test_a_suggestion_the_store_refused_does_not_count():
    result = decide_node(_state("Our team will review your refund request.", [FOUND, _suggested(False)]))
    assert result["outcome"] == "handed_off"


def test_roman_urdu_promise_is_caught_too():
    result = decide_node(_state("Main aap ki refund request team ko bhej deta hun.", [FOUND], language=ROMAN_UR))
    assert result == {"outcome": "handed_off", "final_text": ROMAN["handoff"]}


def test_normal_answers_are_not_touched():
    for draft in ["Your order #1193 is on its way. I look forward to helping you again!", "Your order is unfulfilled, no tracking number yet."]:
        assert decide_node(_state(draft, [FOUND]))["outcome"] == "replied"
