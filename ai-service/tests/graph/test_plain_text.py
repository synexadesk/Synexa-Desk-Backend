from app.graph.plain_text import to_plain_text


def test_table_bold_and_headings_become_plain_text():
    text = (
        "Here's what I see for your order **#1003**:\n\n"
        "| Detail | Information |\n|--------|--------------|\n| **Payment status** | Paid |\n| **Total** | AED 500 |\n\n"
        "**Shipping timeline**\nStandard delivery takes **2–4 business days**."
    )
    plain = to_plain_text(text)
    assert "**" not in plain and "|" not in plain
    assert "Payment status: Paid" in plain and "Total: AED 500" in plain
    assert "order #1003:" in plain and "takes 2–4 business days." in plain


def test_many_columns_lists_headings_code_and_links():
    plain = to_plain_text("# Order\n| Item | Qty |\n|---|---|\n| Shirt | 2 |\n* one\n* two\nUse `code` and [track](https://x.example/t)\n*soft* word")
    assert plain.splitlines()[0] == "Order"
    assert "Shirt: 2" in plain and "- one" in plain and "- two" in plain
    assert "code" in plain and "`" not in plain
    assert "track (https://x.example/t)" in plain
    assert "soft word" in plain and "*" not in plain


def test_normal_text_is_left_alone():
    text = "Your order is on its way.\nIt costs 5 * 3 = 15 and ships on Monday!"
    assert to_plain_text(text) == text
