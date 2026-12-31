"""Finding the right FAQ for English, Roman Urdu and Urdu questions, and when "found nothing" lowers the confidence."""
from langchain_core.messages import AIMessage
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel

from app.graph.nodes.retrieve import NO_KNOWLEDGE_CONFIDENCE, english_search_query, retrieve_node
from app.vector.local_store import LocalVectorStore


def store(tmp_path):
    vectors = LocalVectorStore(tmp_path)
    vectors.index_document("s1", "faq-price", "Our plans are Starter, Growth and Scale. Prices are examples for now.", title="How much does it cost?", metadata={"assistant_id": "a1"})
    vectors.index_document("s1", "faq-channels", "WhatsApp, Instagram, Messenger, TikTok and web chat in one inbox.", title="Which channels can I connect?", metadata={"assistant_id": "a1"})
    return vectors


def model(answer: str):
    return GenericFakeChatModel(messages=iter([AIMessage(content=answer)]))


def run(tmp_path, text: str, language: str, answer: str = "", confidence: float = 0.75):
    config = {"configurable": {"vector_store": store(tmp_path), "triage_model": model(answer)}}
    state = {"store": {"id": "s1"}, "assistant": {"id": "a1"}, "masked_message": text, "language": language, "intent": "general_faq", "confidence": confidence}
    return retrieve_node(state, config)


def test_plural_words_match(tmp_path):
    found = run(tmp_path, "what is the price", "en")  # the FAQ says "Prices"
    assert [d["id"] for d in found["retrieved_docs"]][:1] == ["faq-price"]
    assert "confidence" not in found


def test_roman_urdu_question_finds_the_english_faq(tmp_path):
    found = run(tmp_path, "kitne paise lagte hain?", "roman_ur", answer="how much does it cost, plans and prices")
    assert found["retrieved_docs"][0]["id"] == "faq-price"
    assert "confidence" not in found


def test_urdu_question_finds_the_english_faq(tmp_path):
    found = run(tmp_path, "آپ کون سے چینلز سپورٹ کرتے ہیں؟", "ur", answer="which channels are supported")
    assert found["retrieved_docs"][0]["id"] == "faq-channels"


def test_without_the_english_query_a_roman_urdu_question_finds_nothing(tmp_path):
    found = run(tmp_path, "kitne paise lagte hain?", "roman_ur", answer="")
    assert found["retrieved_docs"] == [] and found["confidence"] == NO_KNOWLEDGE_CONFIDENCE


def test_english_question_does_not_call_the_model(tmp_path):
    class Boom:
        def invoke(self, *_):
            raise AssertionError("no model call for English")

    config = {"configurable": {"vector_store": store(tmp_path), "triage_model": Boom()}}
    state = {"store": {"id": "s1"}, "assistant": {"id": "a1"}, "masked_message": "which channels do you have", "language": "en", "intent": "general_faq", "confidence": 0.85}
    assert retrieve_node(state, config)["retrieved_docs"][0]["id"] == "faq-channels"


def test_a_failing_model_gives_no_query():
    class Broken:
        def invoke(self, *_):
            raise RuntimeError("down")

    assert english_search_query(Broken(), "kitne paise lagte hain") == ""


def test_greetings_do_not_lower_the_confidence(tmp_path):
    for text in ("hello", "Hi!", "salam", "assalam o alaikum", "thanks", "shukriya", "سلام"):
        assert "confidence" not in run(tmp_path, text, "en", confidence=0.75), text


def test_a_real_question_with_no_match_still_lowers_the_confidence(tmp_path):
    assert run(tmp_path, "do you ship to mars", "en")["confidence"] == NO_KNOWLEDGE_CONFIDENCE
