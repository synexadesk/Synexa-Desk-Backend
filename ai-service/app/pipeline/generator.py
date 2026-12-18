from app.llm.router import get_llm_provider

def generate_reply(prompt: str, context: str) -> str:
    provider = get_llm_provider()
    return provider.chat(prompt, context)
