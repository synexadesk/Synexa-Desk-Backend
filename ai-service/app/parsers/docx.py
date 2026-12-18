import io
import xml.etree.ElementTree as ET
import zipfile

UNREADABLE_ERROR = "Could not read text from this file"


def parse_docx(content: bytes) -> str:
    if not content:
        raise ValueError(UNREADABLE_ERROR)
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            xml_bytes = zf.read("word/document.xml")
        root = ET.fromstring(xml_bytes)
    except Exception as exc:
        raise ValueError(UNREADABLE_ERROR) from exc

    parts = [el.text.strip() for el in root.iter() if el.text and el.text.strip()]
    text = " ".join(parts).strip()
    if not text:
        raise ValueError(UNREADABLE_ERROR)
    return text
