import re

UNREADABLE_ERROR = "Could not read text from this file"


def parse_html(content: bytes) -> str:
    if not content:
        raise ValueError(UNREADABLE_ERROR)
    raw = content.decode("utf-8", errors="ignore")
    cleaned = re.sub(r"<(script|style)[^>]*>[\s\S]*?</\1>", " ", raw, flags=re.IGNORECASE)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    text = re.sub(r"\s+", " ", cleaned).strip()
    if not text:
        raise ValueError(UNREADABLE_ERROR)
    return text
