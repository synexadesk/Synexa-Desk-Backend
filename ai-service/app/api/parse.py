from fastapi import APIRouter, File, HTTPException, UploadFile

from app.parsers.docx import parse_docx
from app.parsers.html import parse_html
from app.parsers.pdf import UNREADABLE_ERROR, parse_pdf
from app.v2.pdf_llm import extract_pdf_text_llm

router = APIRouter()


def extract_file_text(filename: str, content: bytes) -> str:
    lower = (filename or "").lower()
    if not content:
        raise ValueError(UNREADABLE_ERROR)
    if lower.endswith(".pdf"):
        return extract_pdf_text_llm(content, filename) or parse_pdf(content)
    if lower.endswith(".docx"):
        return parse_docx(content)
    if lower.endswith((".html", ".htm")):
        return parse_html(content)
    if lower.endswith((".txt", ".md")):
        text = content.decode("utf-8", errors="ignore").strip()
        if not text:
            raise ValueError(UNREADABLE_ERROR)
        return text
    # Fallback for PDF bytes uploaded without .pdf filename
    if content.lstrip().startswith(b"%PDF"):
        return extract_pdf_text_llm(content, filename) or parse_pdf(content)
    raise ValueError(UNREADABLE_ERROR)


@router.post("")
async def parse_document(file: UploadFile = File(...)):
    raw = await file.read()
    try:
        text = extract_file_text(file.filename or "", raw)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"filename": file.filename, "text": text}
