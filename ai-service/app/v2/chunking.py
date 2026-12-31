"""Cuts a document into chunks for the search, by its headings: a section ("Cancellation policy") stays together and every chunk
knows the heading it sits under. An FAQ (one question + its answer) is always one chunk. Plain code, no LLM."""
import re

MAX_WORDS = 300  # a chunk is at most about 300 words
OVERLAP_WORDS = 40  # a long section is cut with a small overlap, so a sentence on the edge is in both parts

LIST_ITEMS_FOR_SPLIT = 3  # a section with this many list items also gets one chunk per item

_MARKDOWN_HEADING = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$")
_NUMBERED_HEADING = re.compile(r"^\s*(?:\d+(?:\.\d+)*[.)]?|[IVX]+\.)\s+[A-Z].{0,80}$")
_LIST_ITEM = re.compile(r"^\s*(?:\d{1,2}[.)]|[-•*])\s+\S")


def _list_items(body: list[str]) -> list[str]:
    """The items of the lists in a section (a line that does not start a new item belongs to the item above it)."""
    items: list[str] = []
    in_item = False
    for line in body:
        if _LIST_ITEM.match(line):
            items.append(line)
            in_item = True
        elif in_item and not items[-1].endswith((".", "!", "?", ":")):
            items[-1] += " " + line  # the item was cut over two lines (pypdf does this)
        else:
            in_item = False
    return items


def _is_heading(line: str, next_line: str) -> str:
    """The heading text when this line is a heading, else ''."""
    stripped = line.strip()
    if not stripped:
        return ""
    md = _MARKDOWN_HEADING.match(stripped)
    if md:
        return md.group(1).strip()
    words = stripped.split()
    if len(words) > 10 or stripped[-1] in ".?!,;":
        return ""
    if stripped.endswith(":") and len(words) <= 8:
        return stripped.rstrip(":").strip()
    if stripped.isupper() and len(stripped) >= 4:
        return stripped.title()
    if _NUMBERED_HEADING.match(stripped):
        return stripped
    # A short line in Title Case, followed by a longer line of text
    if len(words) <= 6 and stripped[0].isupper() and next_line.strip() and len(next_line.split()) > len(words) + 3:
        return stripped
    return ""


def _split_words(text: str) -> list[str]:
    """A section longer than MAX_WORDS, cut into overlapping parts."""
    words = text.split()
    if len(words) <= MAX_WORDS:
        return [text.strip()]
    parts, step = [], MAX_WORDS - OVERLAP_WORDS
    for start in range(0, len(words), step):
        parts.append(" ".join(words[start:start + MAX_WORDS]))
        if start + MAX_WORDS >= len(words):
            break
    return parts


def chunk_document(text: str, title: str = "") -> list[dict]:
    """[{heading, content}] in order. Empty text gives no chunks."""
    lines = (text or "").replace("\r\n", "\n").split("\n")
    sections: list[tuple[str, list[str]]] = [("", [])]
    for i, line in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) else ""
        heading = _is_heading(line, nxt)
        if heading:
            sections.append((heading, []))
        elif line.strip():
            sections[-1][1].append(line.strip())

    chunks: list[dict] = []
    for heading, body in sections:
        if not body:
            continue
        # Paragraphs are packed together until a chunk is full
        buffer: list[str] = []
        count = 0
        for paragraph in body:
            size = len(paragraph.split())
            if buffer and count + size > MAX_WORDS:
                chunks.append({"heading": heading, "content": " ".join(buffer)})
                buffer, count = [], 0
            if size > MAX_WORDS:
                for part in _split_words(paragraph):
                    chunks.append({"heading": heading, "content": part})
                continue
            buffer.append(paragraph)
            count += size
        if buffer:
            chunks.append({"heading": heading, "content": " ".join(buffer)})
        # A list of separate rules: each rule also gets its own small chunk, so a question about one rule finds it
        # (in one big chunk, "5. Gift cards are not refundable" is lost under the heading "Eid Sale rules")
        items = _list_items(body)
        if len(items) >= LIST_ITEMS_FOR_SPLIT:
            chunks.extend({"heading": heading, "content": item} for item in items)
    return chunks


def chunk_source(kind: str, content: str, title: str = "") -> list[dict]:
    """FAQ and scenario: one chunk. A document: cut by its headings."""
    text = (content or "").strip()
    if not text:
        return []
    if kind in ("faq", "scenario"):
        return [{"heading": "", "content": text}]
    return chunk_document(text, title)
