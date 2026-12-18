import json
from pathlib import Path

from app.guardrails.grounding import check_grounding, grounding_score

FIXTURES_DIR = Path(__file__).resolve().parent.parent / "fixtures"


def _load_grounding_fixtures() -> dict:
    data = json.loads((FIXTURES_DIR / "guardrails_data.json").read_text())
    return data["grounding_cases"]


def test_passes_answer_backed_by_sources():
    cases = _load_grounding_fixtures()
    result = check_grounding(cases["good_answer"], cases["sources"])

    assert result.passed is True
    assert result.reason == "ok"
    assert grounding_score(cases["good_answer"], cases["sources"]) >= 0.5


def test_fails_when_numbers_are_not_in_sources():
    cases = _load_grounding_fixtures()
    result = check_grounding(cases["hallucinated_number_answer"], cases["sources"])

    assert result.passed is False
    assert "numbers" in result.reason.lower()


def test_fails_when_answer_is_unrelated_to_sources():
    cases = _load_grounding_fixtures()
    result = check_grounding(cases["off_topic_answer"], cases["sources"])

    assert result.passed is False
    assert "overlap" in result.reason.lower()


def test_fails_when_no_sources_are_available():
    result = check_grounding("Standard delivery takes 2 days.", [])
    assert result.passed is False
    assert "sources" in result.reason.lower()
