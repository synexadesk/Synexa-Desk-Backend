from app.llm.base import BaseLLMProvider

class OpenAIProvider(BaseLLMProvider):
    def __init__(self, api_key: str):
        self.api_key = api_key

    def chat(self, prompt: str, context: str = "") -> str:
        return f"[OpenAI] Helpful response to '{prompt}'"

    def embed(self, text: str) -> list:
        return [0.01] * 1536
