import io
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from app.config import settings
from app.main import app

client = TestClient(app)
TOKEN = "test-parse-token"
HEADERS = {"x-service-token": TOKEN}


def _make_text_pdf(text: str) -> bytes:
    """Builds a minimal valid single-page PDF containing readable Helvetica text."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET".encode("latin1")
    objs = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
        f"4 0 obj << /Length {len(stream)} >> stream\n".encode("latin1") + stream + b"\nendstream endobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("latin1"))
    for off in offsets:
        out.extend(f"{off:010d} 00000 n \n".encode("latin1"))
    out.extend(f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin1"))
    return bytes(out)


def _make_blank_pdf() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_parse_requires_service_token(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", TOKEN)
    resp = client.post("/parse", files={"file": ("policy.pdf", _make_text_pdf("Hello"), "application/pdf")})
    assert resp.status_code == 401


def test_parse_extracts_real_pdf_text(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", TOKEN)
    pdf_bytes = _make_text_pdf("Returns are accepted within 7 days.")
    resp = client.post(
        "/parse",
        headers=HEADERS,
        files={"file": ("returns.pdf", pdf_bytes, "application/pdf")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["filename"] == "returns.pdf"
    assert "Returns are accepted within 7 days." in body["text"]


def test_parse_rejects_empty_blank_and_corrupt_files(monkeypatch):
    monkeypatch.setattr(settings, "SERVICE_TOKEN", TOKEN)

    blank_resp = client.post(
        "/parse",
        headers=HEADERS,
        files={"file": ("scanned.pdf", _make_blank_pdf(), "application/pdf")},
    )
    assert blank_resp.status_code == 422
    assert blank_resp.json()["detail"] == "Could not read text from this file"

    corrupt_resp = client.post(
        "/parse",
        headers=HEADERS,
        files={"file": ("broken.pdf", b"not-a-pdf", "application/pdf")},
    )
    assert corrupt_resp.status_code == 422
    assert corrupt_resp.json()["detail"] == "Could not read text from this file"

    empty_resp = client.post(
        "/parse",
        headers=HEADERS,
        files={"file": ("empty.txt", b"", "text/plain")},
    )
    assert empty_resp.status_code == 422
    assert empty_resp.json()["detail"] == "Could not read text from this file"
