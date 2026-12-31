import json

from langchain_core.messages import AIMessage, HumanMessage

from app.graph.language import ROMAN_UR
from app.graph.nodes.decide import decide_node
from app.prompts.captain import ORDER_NOT_FOUND, ORDER_NOT_FOUND_EMAILS
from app.prompts.fixed_texts import ROMAN


def _not_found(**extra):
    return {"name": "find_order", "ok": True, "output": json.dumps({"found": False, "message": "No order matches.", **extra})}


def _state(tools_used, messages=None, **more):
    return {"input_guard_passed": True, "output_guard_passed": True, "tools_used": tools_used, "messages": messages or [], "confidence": 0.9,
            "draft_answer": "the model's own words", "assistant": {"review_on": False}, **more}


def test_we_tell_the_customer_to_wait_5_minutes_or_check_the_details_and_reply_directly():
    result = decide_node(_state([_not_found()], [HumanMessage(content="where is #9999, a@x.com")]))
    assert result == {"outcome": "replied", "final_text": ORDER_NOT_FOUND}
    assert "5 minutes" in ORDER_NOT_FOUND and "check your order number and email" in ORDER_NOT_FOUND


def test_the_customers_other_saved_emails_are_offered():
    emails = [{"n": 1, "email": "b***@y.com"}, {"n": 2, "email": "c***@z.com"}]
    result = decide_node(_state([_not_found(other_emails=emails)]))
    assert result["outcome"] == "replied"
    assert result["final_text"] == ORDER_NOT_FOUND + "\n\n" + ORDER_NOT_FOUND_EMAILS.format(emails="1) b***@y.com\n2) c***@z.com")


def test_the_second_and_third_time_it_is_the_same_answer_and_no_person_is_called():
    earlier = [HumanMessage(content="#9999"), AIMessage(content=ORDER_NOT_FOUND), HumanMessage(content="no it is my order, #9998")]
    for _ in range(2):
        result = decide_node(_state([_not_found()], earlier))
        assert result == {"outcome": "replied", "final_text": ORDER_NOT_FOUND}
        earlier += [AIMessage(content=ORDER_NOT_FOUND), HumanMessage(content="#9997")]


def test_roman_urdu_customers_get_roman_urdu_and_the_same_rule():
    first = decide_node(_state([_not_found()], language=ROMAN_UR))
    assert first == {"outcome": "replied", "final_text": ROMAN["order_not_found"]}
    assert "5 minute" in ROMAN["order_not_found"]
    again = decide_node(_state([_not_found()], [AIMessage(content=ROMAN["order_not_found"])], language=ROMAN_UR))
    assert again == first


def test_stores_that_review_every_reply_still_review_it():
    result = decide_node(_state([_not_found()], assistant={"review_on": True}))
    assert result == {"outcome": "drafted", "final_text": ORDER_NOT_FOUND}


def test_asking_which_email_is_not_a_not_found():
    asking = {"name": "find_order", "ok": True, "output": json.dumps({"found": False, "needs_email": True, "emails": []})}
    assert decide_node(_state([asking]))["final_text"] == "the model's own words"
