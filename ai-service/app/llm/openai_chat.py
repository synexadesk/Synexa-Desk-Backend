from langchain_openai import ChatOpenAI

DEFAULT_OPENAI_TIMEOUT_SECONDS = 30.0
DEFAULT_OPENAI_MAX_RETRIES = 1


def create_openai_chat_model(model: str, api_key: str) -> ChatOpenAI:
    return ChatOpenAI(
        model=model,
        api_key=api_key,
        timeout=DEFAULT_OPENAI_TIMEOUT_SECONDS,
        max_retries=DEFAULT_OPENAI_MAX_RETRIES,
    )
