import io
from pypdf import PdfReader

UNREADABLE_ERROR = "Could not read text from this file"


def parse_pdf(content: bytes) -> str:
    if not content:
        raise ValueError(UNREADABLE_ERROR)
    try:
        reader = PdfReader(io.BytesIO(content))
        pages = [(page.extract_text() or "").strip() for page in reader.pages]
    except Exception as exc:
        raise ValueError(UNREADABLE_ERROR) from exc

    text = "\n\n".join(p for p in pages if p).strip()
    if not text:
        raise ValueError(UNREADABLE_ERROR)
    return text
