"""English, Urdu and Roman Urdu: which language is it, and does the AI answer in it?"""
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel

from app.graph.build_graph import reply_graph
from app.graph.language import EN, ROMAN_UR, UR, conversation_language, detect_language, language_hint, normalize_digits
from app.graph.nodes.classify import _detect_intent, _detect_sentiment
from app.graph.order_details import find_order_details, looks_like_order_status_question, pick_number
from app.guardrails.grounding import check_grounding
from app.prompts.captain import ORDER_REQUEST_BOTH, build_system_prompt
from app.prompts.fixed_texts import ROMAN, URDU
from app.schemas.reply import Outcome
from app.vector.local_store import LocalVectorStore


def _state(message: str, history: list[dict] | None = None) -> dict:
    return {
        "run_id": "run-lang-1",
        "store": {"id": "store-1", "name": "ABC Fashion"},
        "assistant": {"name": "Captain", "instructions": "", "guidelines": [], "guardrails": [], "scenarios": [], "tools": [], "review_on": False},
        "ticket": {"id": "ticket-1", "channel": "whatsapp", "status": "open", "labels": []},
        "contact": {"name": "Sara"},
        "message": message,
        "history": [*(history or []), {"from": "customer", "text": message}],
        "tool_calls_count": 0,
        "tools_used": [],
        "output_retries": 0,
        "input_tokens": 0,
        "output_tokens": 0,
    }


def _run(state: dict, tmp_path) -> dict:
    return reply_graph.invoke(state, config={"configurable": {"vector_store": LocalVectorStore(data_dir=tmp_path)}})


# ---------- which language ----------

def test_roman_urdu_is_found():
    for text in ["Mera order kahan hai?", "order cancel kar do", "item toota hua aya hai", "paisay wapis chahiye", "bhai mera order #1042 kahan hai pls update"]:
        assert detect_language(text) == ROMAN_UR, text


def test_urdu_letters_are_found():
    for text in ["میرا آرڈر کہاں ہے؟", "مجھے ریفنڈ چاہیے", "آرڈر ٹوٹا ہوا آیا ہے"]:
        assert detect_language(text) == UR, text


def test_english_stays_english():
    for text in ["Where is my order #1042? My email is sara@example.com", "Thanks, the item was damaged", "I want to order 200 hoodies", "Do you ship to Lahore?", "ok"]:
        assert detect_language(text) == EN, text


def test_arabic_only_text_is_not_called_urdu():
    assert detect_language("مرحبا كيف حالك") == EN  # no Urdu-only letters


def test_a_lone_number_or_email_follows_the_chat():
    assert detect_language("1042 sara@example.com") is None
    messages = [HumanMessage(content="mera order kahan hai"), AIMessage(content="..."), HumanMessage(content="1042 sara@example.com")]
    assert conversation_language(messages) == ROMAN_UR


def test_urdu_digits_become_normal_digits():
    assert normalize_digits("آرڈر ۱۰۴۲") == "آرڈر 1042"


# ---------- intent and mood in Roman Urdu / Urdu ----------

def test_intent_in_roman_urdu_and_urdu():
    assert _detect_intent("mera order kahan hai") == "order_status"
    assert _detect_intent("میرا آرڈر کہاں ہے") == "order_status"
    assert _detect_intent("paisay wapis chahiye") == "return_refund"
    assert _detect_intent("مجھے ریفنڈ چاہیے") == "return_refund"
    assert _detect_intent("mujhe agent se baat karni hai") == "human_handoff"
    assert _detect_intent("shukriya, masla hal ho gaya") == "resolved"
    assert _detect_intent("masla hal nahi ho gaya") != "resolved"  # "not solved" is not "solved"
    assert _detect_intent("mere wakeel se baat karen ge") == "sensitive_topic"


def test_a_word_inside_another_word_is_not_a_match():
    assert _detect_intent("i have an issue with the colour") == "general_faq"  # "sue" is inside "issue"
    assert _detect_sentiment("nice badge") == "neutral"  # "bad" is inside "badge"


def test_mood_in_roman_urdu():
    assert _detect_sentiment("ye bakwas service hai") == "very_negative"
    assert _detect_sentiment("item toota hua aya hai") == "negative"
    assert _detect_sentiment("bohat shukriya") == "positive"


def test_order_status_questions_in_roman_urdu_and_urdu():
    for text in ["mera order kahan hai", "meri parcel abhi tak nahi aya", "mera saman kahan hai", "order late ho gaya hai", "tracking number do", "میرا آرڈر کہاں ہے", "آرڈر کب آئے گا"]:
        assert looks_like_order_status_question(text), text
    for text in ["mera item toota hua hai", "item toota hua aya hai", "paisay wapis chahiye"]:
        assert not looks_like_order_status_question(text), text


def test_order_number_in_roman_urdu_and_urdu():
    def number(text: str) -> str:
        return find_order_details([HumanMessage(content=text)]).order_number

    assert number("order ka number 1042 hai") == "1042"
    assert number("mera order 1042 kahan hai") == "1042"
    assert number("آرڈر نمبر ۱۰۴۲ ہے") == "1042"
    assert number("آرڈر 1042 کہاں ہے") == "1042"
    assert number("mujhe 200 hoodies chahiye") == ""


def test_which_saved_email_in_urdu():
    assert pick_number("دوسری") == "2"
    assert pick_number("۲") == "2"
    assert pick_number("dusri wali") == "2"


# ---------- the answer is in the customer's language ----------

def test_the_ai_is_told_to_answer_in_the_customers_language():
    base = dict(assistant={"name": "Captain"}, store={"name": "ABC Fashion"})
    assert "Roman Urdu" in build_system_prompt(**base, language=ROMAN_UR)
    assert "Urdu" in build_system_prompt(**base, language=UR)
    assert build_system_prompt(**base, language=EN) == build_system_prompt(**base)  # English: nothing added
    assert language_hint(EN) == ""


def test_the_asking_for_the_order_number_is_in_roman_urdu(tmp_path):
    result = _run(_state("Mera order kahan hai?"), tmp_path)
    assert result["language"] == ROMAN_UR
    assert result["intent"] == "order_status"
    assert result["final_text"] == ROMAN["order_request_both"]
    assert result["outcome"] == Outcome.REPLIED.value
    assert result["tools_used"] == []  # fixed text, no LLM


def test_the_asking_for_the_order_number_is_in_urdu(tmp_path):
    result = _run(_state("میرا آرڈر کہاں ہے؟"), tmp_path)
    assert result["language"] == UR
    assert result["final_text"] == URDU["order_request_both"]


def test_english_still_gets_the_english_text(tmp_path):
    result = _run(_state("Where is my order?"), tmp_path)
    assert result["language"] == EN
    assert result["final_text"] == ORDER_REQUEST_BOTH


def test_the_customer_answers_our_roman_urdu_question(tmp_path):
    # We asked in Roman Urdu; the customer sends only the number and the email. We must know it is an answer and stay in Roman Urdu.
    history = [{"from": "customer", "text": "mera order kahan hai"}, {"from": "assistant", "text": ROMAN["order_request_both"]}]
    result = _run(_state("1042 sara@example.com", history), tmp_path)
    assert result["language"] == ROMAN_UR
    assert result["intent"] == "order_status"
    assert result["order_details_missing"] == []
    assert (result["order_number"], result["customer_email"]) == ("1042", "sara@example.com")


def test_handoff_text_is_in_roman_urdu(tmp_path):
    result = _run(_state("mujhe kisi insan se baat karni hai"), tmp_path)
    assert result["outcome"] == Outcome.HANDED_OFF.value
    assert result["final_text"] == ROMAN["handoff"]


def test_the_llm_gets_the_language_line(tmp_path):
    seen: list[str] = []

    class Spy(GenericFakeChatModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            seen.append(str(messages[0].content))
            return super()._generate(messages, stop, run_manager, **kwargs)

    model = Spy(messages=iter([AIMessage(content="Ji, hamari delivery 3 din mein hoti hai.")]))
    result = reply_graph.invoke(
        _state("delivery kitne din mein hoti hai?"),
        config={"configurable": {"chat_model": model, "tools": [], "vector_store": LocalVectorStore(data_dir=tmp_path)}},
    )
    assert "Answer in Roman Urdu" in seen[0]
    assert result["final_text"].startswith("Ji, hamari delivery")


# ---------- the answer check works for Roman Urdu ----------

def test_a_roman_urdu_answer_is_not_failed_for_using_other_words_than_the_english_source():
    sources = ['{"found": true, "status": "shipped", "tracking_number": "TRK12345", "total": 3500}']
    answer = "Aap ka parcel ravana ho chuka hai aur kal tak pohanch jaye ga. Tracking TRK12345 hai."
    assert check_grounding(answer, sources, language=ROMAN_UR).passed
    assert not check_grounding(answer, sources, language=EN).passed  # the English check wants shared words


def test_a_roman_urdu_answer_with_an_invented_number_still_fails():
    sources = ['{"found": true, "status": "shipped", "total": 3500}']
    assert not check_grounding("Aap ka total 9900 hai.", sources, language=ROMAN_UR).passed


def test_urdu_digits_in_an_answer_match_the_source():
    sources = ['{"order": 1003, "status": "shipped"}']
    assert check_grounding("آپ کا آرڈر ۱۰۰۳ بھیج دیا گیا ہے", sources, language=UR).passed
