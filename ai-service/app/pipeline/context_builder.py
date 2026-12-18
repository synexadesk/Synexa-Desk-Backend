def build_context(intent: str, order_data: dict = None, knowledge_snippets: list = None) -> str:
    ctx = []
    if order_data:
        ctx.append(f"Order Info: {order_data}")
    if knowledge_snippets:
        ctx.append(f"Knowledge Context: {' '.join(knowledge_snippets)}")
    return "\n".join(ctx)
