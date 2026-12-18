from langchain_groq import ChatGroq

DEFAULT_GROQ_TIMEOUT_SECONDS = 20.0
DEFAULT_GROQ_MAX_RETRIES = 1


def create_groq_chat_model(model: str, api_key: str) -> ChatGroq:
    return ChatGroq(
        model=model,
        api_key=api_key,
        timeout=DEFAULT_GROQ_TIMEOUT_SECONDS,
        max_retries=DEFAULT_GROQ_MAX_RETRIES,
    )
