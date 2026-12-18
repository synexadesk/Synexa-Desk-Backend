"""Makes the AI's answer plain text. Chats (widget, WhatsApp, email, the agent's screen) do not show markdown:
**bold** would show its stars and a table would show its | bars."""
import re

_SEPARATOR_CELL = re.compile(r"^:?-{2,}:?$")


def _table_to_lines(rows: list[list[str]]) -> list[str]:
    """A markdown table → lines. Two columns: "Label: value". More columns: "Header: value, Header: value"."""
    has_header = len(rows) > 1 and all(_SEPARATOR_CELL.match(cell) for cell in rows[1] if cell)
    header = rows[0] if has_header else []
    body = rows[2:] if has_header else rows
    lines = []
    for row in body:
        row = [cell for cell in row if cell != ""]
        if not row:
            continue
        if len(row) == 2:
            lines.append(f"{row[0]}: {row[1]}")
        elif header and len(header) == len(row):
            lines.append(", ".join(f"{name}: {value}" for name, value in zip(header, row)))
        else:
            lines.append(", ".join(row))
    return lines


def to_plain_text(text: str) -> str:
    out: list[str] = []
    table: list[list[str]] = []

    def flush_table() -> None:
        if table:
            out.extend(_table_to_lines(table))
            table.clear()

    for line in text.replace("\r\n", "\n").split("\n"):
        stripped = line.strip()
        if stripped.startswith("|") and stripped.endswith("|") and stripped.count("|") >= 3:
            table.append([cell.strip() for cell in stripped.strip("|").split("|")])
            continue
        flush_table()
        out.append(line)
    flush_table()

    result = "\n".join(out)
    result = re.sub(r"\[([^\]\n]+)\]\((https?://[^)\s]+)\)", r"\1 (\2)", result)  # [text](url)
    result = re.sub(r"\*\*(.+?)\*\*", r"\1", result)  # **bold**
    result = re.sub(r"__(.+?)__", r"\1", result)  # __bold__
    result = re.sub(r"(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])", r"\1", result)  # *italic*
    result = re.sub(r"^\s*[*•]\s+", "- ", result, flags=re.MULTILINE)  # * item → - item
    result = re.sub(r"^\s*#{1,6}\s*", "", result, flags=re.MULTILINE)  # # Heading
    result = result.replace("`", "")
    result = re.sub(r"\n{3,}", "\n\n", result)
    return result.strip()
