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
_STOPWORDS = frozenset({"a", "an", "the", "to", "for", "of", "on", "in", "or", "and", "any", "promise", "offer", "give", "mention", "share"})


def _contains_secret(answer: str) -> bool:
    return any(pattern.search(answer) for pattern in _SECRET_PATTERNS)


def _extract_forbidden_keywords(rule: str) -> list[str]:
    cleaned = _PROHIBITION_PREFIX_RE.sub("", rule.strip().lower())
    words = re.findall(r"[a-z0-9]+", cleaned)
    return [word for word in words if len(word) > 2 and word not in _STOPWORDS]


def _violates_guardrail(answer: str, rule: str) -> bool:
    keywords = _extract_forbidden_keywords(rule)
    if not keywords:
        return False

    lower_answer = answer.lower()
    for keyword in keywords:
        match = re.search(rf"\b{re.escape(keyword)}s?\b", lower_answer)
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
