import re

from app.guardrails import GuardResult

MASKED_CARD = "[MASKED_CARD]"
MASKED_SECRET = "[MASKED_SECRET]"

# Matches grouped 16-digit cards (e.g. 4111-2222-3333-4444) or 13-19 digit contiguous/spaced runs.
_CARD_CANDIDATE_RE = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")
_GROUPED_16_RE = re.compile(r"^\d{4}([ -])\d{4}\1\d{4}\1\d{4}$")

_SECRET_FIELD_RE = re.compile(
    r"(\b(?:password|passcode|pin|cvv|cvc|otp|secret(?:\s+key)?)\b\s*(?:is|=|:)\s*)([^\s,;]+)",
    re.IGNORECASE,
)


def _passes_luhn(digits: str) -> bool:
    total = 0
    for idx, ch in enumerate(reversed(digits)):
        num = int(ch)
        if idx % 2 == 1:
            num *= 2
            if num > 9:
                num -= 9
        total += num
    return total % 10 == 0


def _replace_card_match(match: re.Match[str]) -> str:
    raw = match.group(0)
    digits = re.sub(r"[ -]", "", raw)
    if _GROUPED_16_RE.match(raw) or _passes_luhn(digits):
        return MASKED_CARD
    return raw


def mask_sensitive_data(text: str) -> str:
    if not text:
        return text
    masked = _CARD_CANDIDATE_RE.sub(_replace_card_match, text)
    masked = _SECRET_FIELD_RE.sub(rf"\1{MASKED_SECRET}", masked)
    return masked


def check_pii(text: str) -> GuardResult:
    if not text:
        return GuardResult(passed=True, reason="ok")
    masked = mask_sensitive_data(text)
    if masked != text:
        return GuardResult(passed=False, reason="Sensitive card or password data detected")
    return GuardResult(passed=True, reason="ok")
