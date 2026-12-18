from app.api.triage import _parse


def test_parse_reads_a_clean_answer():
    result = _parse('{"category": "spam", "confidence": 0.93}')
    assert (result.category, result.confidence) == ("spam", 0.93)


def test_parse_finds_json_inside_text():
    assert _parse('Sure! {"category": "non_support", "confidence": 0.9} done').category == "non_support"


def test_unclear_answers_count_as_support_not_sure():
    for answer in ["", "hello", '{"category": "weird", "confidence": 1}', '{"category": "spam", "confidence": "x"}']:
        result = _parse(answer)
        assert (result.category, result.confidence) == ("support", 0.0)
