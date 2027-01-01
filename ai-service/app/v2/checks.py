"""08 Output guard: plain code checks on the reply, no LLM. Meaning-level checks (a false "cancelled", the context of a number,
the language) are the QA check's job (09)."""
import re
import secrets
from typing import Any
from urllib.parse import urlparse

from app.graph.language import normalize_digits
from app.graph.plain_text import to_plain_text
from app.guardrails.grounding import check_grounding
from app.guardrails.output_rules import check_output_rules

LEAK_WORDS = 12  # this many words in a row copied from the instructions = a leak
_URL = re.compile(r"https?://[^\s)>\]]+", re.IGNORECASE)
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
_PHONE = re.compile(r"(?<!\w)\+?\d[\d\s().-]{8,}\d(?!\w)")
_ORDER_NO = re.compile(r"#\s?(\d{3,10})\b")


def new_canary() -> str:
    """A secret marker put inside the reply prompt: if it ever shows up in a reply, the prompt leaked."""
    return f"[ref-{secrets.token_hex(4)}]"


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", (text or "").lower())


def _copied_run(reply: str, source: str, allowed: str) -> bool:
    """True when the reply copies LEAK_WORDS words in a row from source that are not also in the allowed text"""
    r, s = _words(reply), " ".join(_words(source))
    allowed_text = " ".join(_words(allowed))
    for i in range(0, max(0, len(r) - LEAK_WORDS + 1)):
        run = " ".join(r[i:i + LEAK_WORDS])
        if run in s and run not in allowed_text:
            return True
    return False


def _digits(value: str) -> str:
    return re.sub(r"\D", "", normalize_digits(value or ""))


def _host_ok(host: str, domains: list[str]) -> bool:
    host = (host or "").lower().rstrip(".")
    return any(host == d or host.endswith("." + d) for d in domains if d)


def run_output_checks(state: dict, reply: str) -> dict[str, Any]:
    """{passed, reason}. The reply is cleaned of markdown first (that is a fix, not a failure)."""
    clean = to_plain_text(reply or "")
    assistant = state.get("assistant") or {}
    channel = (state.get("ticket") or {}).get("channel", "web")
    base = check_output_rules(clean, guardrails=assistant.get("guardrails") or [], channel=channel)
    if not base.passed:
        return {"passed": False, "reason": base.reason, "text": clean}

    canary = state.get("canary") or ""
    if canary and canary in clean:
        return {"passed": False, "reason": "the reply shows the hidden prompt marker", "text": clean}

    customer_text = " ".join([state.get("message") or ""] + [m.get("text", "") for m in (state.get("history") or []) if m.get("from") == "customer"])
    chunks = (state.get("knowledge") or {}).get("used_chunks") or []
    chunk_text = " ".join(c.get("content", "") for c in chunks)
    scenario_text = " ".join(s.get("instruction", "") for s in (state.get("situation_scenarios") or []))
    instructions = " ".join([assistant.get("instructions") or "", " ".join(assistant.get("guidelines") or []), scenario_text])
    if instructions.strip() and _copied_run(clean, instructions, customer_text + " " + chunk_text):
        return {"passed": False, "reason": "the reply copies the store's instructions", "text": clean}

    order = (state.get("order") or {}).get("data") or {}
    contact = state.get("contact") or {}
    situation = state.get("situation") or {}
    known = " ".join([customer_text, chunk_text, str(order), str(situation), contact.get("email") or "", contact.get("phone") or "", " ".join(e.get("email", "") for e in contact.get("emails") or [])])
    known_lower = known.lower()
    for email in _EMAIL.findall(clean):
        if email.lower() not in known_lower:
            return {"passed": False, "reason": f"an email that is not this customer's: {email}", "text": clean}
    known_digits = _digits(known)
    for phone in _PHONE.findall(clean):
        d = _digits(phone)
        if len(d) >= 9 and d[-9:] not in known_digits:
            return {"passed": False, "reason": "a phone number that is not this customer's", "text": clean}
    for number in _ORDER_NO.findall(clean):
        if number not in known_digits:
            return {"passed": False, "reason": f"an order number that is not this customer's: #{number}", "text": clean}

    store_domains = [d.lower() for d in ((state.get("store") or {}).get("domains") or [])]
    trusted_links = " ".join(c.get("content", "") for c in chunks if c.get("source_type") in ("faq", "text", "pdf", None, ""))
    trusted_links += " " + scenario_text
    for url in _URL.findall(clean):
        host = urlparse(url).hostname or ""
        if not (_host_ok(host, store_domains) or url.rstrip(".,") in trusted_links):
            return {"passed": False, "reason": f"a link that is not the store's: {host}", "text": clean}

    # The store's own scenarios are a source too: "offer a 10% code" there makes the "10" in the reply grounded
    sources = [c.get("content", "") for c in chunks] + ([str(order)] if order else []) + [str(situation), customer_text, scenario_text]
    if chunks or order:
        grounded = check_grounding(clean, [s for s in sources if s.strip()], language=state.get("language") or "en")
        if not grounded.passed:
            return {"passed": False, "reason": grounded.reason, "text": clean}
    return {"passed": True, "reason": "ok", "text": clean}
