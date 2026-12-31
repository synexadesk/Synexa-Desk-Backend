import re

from app.graph.language import normalize_digits
from app.guardrails import GuardResult

DEFAULT_MIN_OVERLAP = 0.25

_STOPWORDS = frozenset({
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "to", "of",
    "in", "on", "for", "with", "and", "or", "it", "this", "that", "we", "our",
    "you", "your", "can", "will", "please", "thank", "thanks", "hello", "hi",
})


def _meaningful_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", text.lower())
    return {word for word in words if len(word) > 2 and word not in _STOPWORDS}


def _numbers_in(text: str) -> set[str]:
    return set(re.findall(r"\b\d+(?:[.,]\d+)?\b", normalize_digits(text)))  # ۱۰۰۳ and 1003 are the same number


def grounding_score(answer: str, sources: list[str]) -> float:
    if not answer or not answer.strip() or not sources:
        return 0.0
    answer_tokens = _meaningful_tokens(answer)
    if not answer_tokens:
        return 1.0
    source_tokens = _meaningful_tokens(" ".join(sources))
    overlap = len(answer_tokens & source_tokens)
    return round(overlap / len(answer_tokens), 3)


def check_grounding(
    answer: str,
    sources: list[str],
    min_overlap: float = DEFAULT_MIN_OVERLAP,
    language: str = "en",
) -> GuardResult:
    if not answer or not answer.strip():
        return GuardResult(passed=False, reason="Answer is empty")
    if not sources or not any(src.strip() for src in sources):
        return GuardResult(passed=False, reason="No sources provided to verify answer")

    source_numbers = _numbers_in(" ".join(sources))
    ungrounded_numbers = _numbers_in(answer) - source_numbers
    if ungrounded_numbers:
        missing = ", ".join(sorted(ungrounded_numbers))
        return GuardResult(passed=False, reason=f"Ungrounded numbers not in sources: {missing}")

    # The sources are English; an answer in Roman Urdu shares only a few words with them. The numbers (prices, order and tracking numbers) were checked above.
    if language != "en":
        return GuardResult(passed=True, reason="ok")

    score = grounding_score(answer, sources)
    if score < min_overlap:
        return GuardResult(passed=False, reason=f"Low source overlap ({score} < {min_overlap})")

    return GuardResult(passed=True, reason="ok")
