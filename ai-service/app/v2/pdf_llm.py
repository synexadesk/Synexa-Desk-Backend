"""A PDF's text, read by the LLM (the user's choice: the LLM reads every PDF, scanned ones too).
Long PDFs are read in parts of PAGES_PER_CALL pages. Any trouble gives None, and the old text reader (pypdf) is used."""
import base64
from concurrent.futures import ThreadPoolExecutor
import io
from typing import Optional

from app.config import settings
from app.v2.embeddings import embeddings_enabled

PAGES_PER_CALL = 5  # small parts, read at the same time: a 60-page PDF takes about as long as a 10-page one
PARALLEL_CALLS = 6
MAX_PAGES = 60  # a knowledge PDF longer than this is read by pypdf only
MAX_BYTES = 10 * 1024 * 1024

PDF_PROMPT = (
    "Copy out all the text of this PDF exactly, in reading order. Put each heading on its own line, starting with '# '. "
    "Keep each list item on its own line. Write each table row as one line with its cells joined by ' | ' "
    "(for example 'Karachi | 2 to 3 working days'), the header row first. "
    "Do not summarise, translate, explain or add anything. Plain text only."
)


def _pages(content: bytes) -> list[bytes]:
    """The PDF cut into parts of PAGES_PER_CALL pages (one part when it is short)."""
    from pypdf import PdfReader, PdfWriter

    reader = PdfReader(io.BytesIO(content))
    total = len(reader.pages)
    if total > MAX_PAGES:
        raise ValueError("too many pages")
    if total <= PAGES_PER_CALL:
        return [content]
    parts = []
    for start in range(0, total, PAGES_PER_CALL):
        writer = PdfWriter()
        for i in range(start, min(start + PAGES_PER_CALL, total)):
            writer.add_page(reader.pages[i])
        buffer = io.BytesIO()
        writer.write(buffer)
        parts.append(buffer.getvalue())
    return parts


def extract_pdf_text_llm(content: bytes, filename: str = "document.pdf") -> Optional[str]:
    if not content or len(content) > MAX_BYTES or not embeddings_enabled():
        return None
    try:
        from openai import OpenAI

        client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=90.0, max_retries=1)

        def read(part: bytes) -> str:
            data = base64.b64encode(part).decode("ascii")
            response = client.chat.completions.create(
                model=settings.OPENAI_MODEL,
                temperature=0,
                max_tokens=16000,
                messages=[{
                    "role": "user",
                    "content": [
                        {"type": "file", "file": {"filename": filename or "document.pdf", "file_data": f"data:application/pdf;base64,{data}"}},
                        {"type": "text", "text": PDF_PROMPT},
                    ],
                }],
            )
            return (response.choices[0].message.content or "").strip()

        with ThreadPoolExecutor(max_workers=PARALLEL_CALLS) as pool:
            texts = list(pool.map(read, _pages(content)))  # map keeps the page order
        text = "\n\n".join(t for t in texts if t).strip()
        return text or None
    except Exception:
        return None
