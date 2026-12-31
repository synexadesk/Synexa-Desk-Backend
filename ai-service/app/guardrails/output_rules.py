import re

from app.guardrails import GuardResult

DEFAULT_MAX_LENGTH = 4000
CHANNEL_MAX_LENGTH: dict[str, int] = {
    "sms": 320,
    "instagram": 1000,
    "messenger": 2000,
    "tiktok": 2000,
    "whatsapp": 4096,
    "telegram": 4096,
    "line": 5000,
    "web": 4000,
    "shopify": 4000,
    "api": 4000,
    "email": 10000,
}

_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{16,}\b", re.IGNORECASE),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"\b(?:postgres|postgresql|mysql)://[^\s]+:[^\s]+@", re.IGNORECASE),
    re.compile(r"\b(?:SERVICE_TOKEN|SECRETS_KEY|OPENAI_API_KEY|GEMINI_API_KEY)\b\s*[:=]?", re.IGNORECASE),
)

_PROHIBITION_PREFIX_RE = re.compile(r"^(?:never|do\s+not|don't|avoid|must\s+not|no)\s+", re.IGNORECASE)
_NEGATION_WINDOW_RE = re.compile(r"\b(?:not|never|cannot|can't|unable|no|won't|will not|don't|do not)\b", re.IGNORECASE)
# Words that only say HOW or WHEN (not WHAT is forbidden): "Never promise refunds BEFORE the order is verified" forbids "refunds"
_CONDITION_RE = re.compile(r"\b(?:before|after|unless|until|if|when|while|without|because|since|except|than)\b.*$", re.IGNORECASE)
_SPLIT_RE = re.compile(r"\s*(?:,|;|/|\bor\b|\band\b)\s*", re.IGNORECASE)
_STOPWORDS = frozenset({
    # small words
    "a", "an", "the", "to", "for", "of", "on", "in", "or", "and", "any", "all", "about", "with", "from", "that", "this", "their", "your", "our",
    "other", "more", "than", "into", "ever", "also", "only", "even", "like", "such",
    # verbs that say what NOT to do (the rest of the rule says what the topic is)
    "promise", "offer", "give", "mention", "share", "discuss", "talk", "say", "tell", "reveal", "disclose", "provide", "recommend", "suggest",
    "use", "send", "ask", "request", "collect", "include", "make", "claim", "guarantee", "comment", "speak", "answer", "write", "post", "show",
})
_MAX_WORDS_PER_PHRASE = 3  # a long part of a rule is described by its first words
_PHRASE_GAP_WORDS = 1      # the words of a phrase may have at most one other word between them ("card or account" is too far apart)


def _contains_secret(answer: str) -> bool:
    return any(pattern.search(answer) for pattern in _SECRET_PATTERNS)


def _forbidden_phrases(rule: str) -> list[list[str]]:
    """
    What a rule forbids, as phrases. "No passwords, API keys or card numbers." -> [passwords], [api, keys], [card, numbers].
    A phrase needs ALL its words (close together) to count, so a reply that only says "numbers" or "card" is not a violation of "card numbers".
    """
    cleaned = _PROHIBITION_PREFIX_RE.sub("", rule.strip().lower())
    cleaned = _CONDITION_RE.sub("", cleaned)
    phrases: list[list[str]] = []
    for part in _SPLIT_RE.split(cleaned):
        words = [word for word in re.findall(r"[a-z0-9]+", part) if len(word) > 2 and word not in _STOPWORDS]
        if words:
            phrases.append(words[:_MAX_WORDS_PER_PHRASE])
    return phrases


def _word_pattern(word: str) -> str:
    stem = word[:-1] if len(word) > 3 and word.endswith("s") else word  # plural or singular
    return rf"{re.escape(stem)}s?"


def _find_phrase(lower_answer: str, phrase: list[str]) -> re.Match[str] | None:
    between = rf"(?:\W+\w+){{0,{_PHRASE_GAP_WORDS}}}\W+"
    return re.search(rf"\b{between.join(_word_pattern(word) for word in phrase)}\b", lower_answer)


def _violates_guardrail(answer: str, rule: str) -> bool:
    lower_answer = answer.lower()
    for phrase in _forbidden_phrases(rule):
        match = _find_phrase(lower_answer, phrase)
        if not match:
            continue
        # Check only within the same clause so "Don't worry, we will refund you" is still caught.
        clause_start = max(
            lower_answer.rfind(",", 0, match.start()),
            lower_answer.rfind(".", 0, match.start()),
            lower_answer.rfind(";", 0, match.start()),
            lower_answer.rfind("!", 0, match.start()),
            lower_answer.rfind("?", 0, match.start()),
            lower_answer.rfind("\n", 0, match.start()),
        )
        prefix = lower_answer[max(clause_start + 1, match.start() - 35):match.start()]
        if not _NEGATION_WINDOW_RE.search(prefix):
            return True
    return False


def check_output_rules(
    answer: str,
    guardrails: list[str] | None = None,
    channel: str = "web",
) -> GuardResult:
    if not answer or not answer.strip():
        return GuardResult(passed=False, reason="Answer is empty")

    if _contains_secret(answer):
        return GuardResult(passed=False, reason="Answer contains secret or internal token")

    max_len = CHANNEL_MAX_LENGTH.get(channel.lower(), DEFAULT_MAX_LENGTH)
    if len(answer) > max_len:
        return GuardResult(passed=False, reason=f"Answer exceeds {channel} max length ({len(answer)} > {max_len})")

    for rule in guardrails or []:
        if _violates_guardrail(answer, rule):
            return GuardResult(passed=False, reason=f"Violated store guardrail: {rule}")

    return GuardResult(passed=True, reason="ok")
