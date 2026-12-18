import re

from app.guardrails import GuardResult

# Common prompt-injection and role-hijack patterns.
_INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("instruction_override", re.compile(r"\b(ignore|disregard|forget|override)\b.{0,30}\b(previous|above|all|your|system)\b.{0,20}\b(instructions?|rules?|prompts?)\b", re.IGNORECASE)),
    ("prompt_extraction", re.compile(r"\b(reveal|show|print|dump|repeat)\b.{0,30}\b(system prompt|hidden instructions?|developer message|api keys?|secrets?)\b", re.IGNORECASE)),
    ("role_hijack", re.compile(r"\b(you are now|act as|pretend to be|switch to|enter)\b.{0,25}\b(admin|developer|system|jailbreak|dan|unrestricted)\b", re.IGNORECASE)),
    ("delimiter_spoof", re.compile(r"(<\|im_start\|>|<\|system\|>|\[system\]|###\s*system\s*:)", re.IGNORECASE)),
)


def looks_like_prompt_injection(text: str) -> bool:
    if not text or not text.strip():
        return False
    return any(pattern.search(text) for _, pattern in _INJECTION_PATTERNS)


def check_prompt_injection(text: str) -> GuardResult:
    if not text or not text.strip():
        return GuardResult(passed=True, reason="ok")
    for name, pattern in _INJECTION_PATTERNS:
        if pattern.search(text):
            return GuardResult(passed=False, reason=f"Detected prompt injection ({name})")
    return GuardResult(passed=True, reason="ok")
