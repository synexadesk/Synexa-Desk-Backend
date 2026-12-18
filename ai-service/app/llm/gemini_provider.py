from app.llm.base import BaseLLMProvider

class GeminiProvider(BaseLLMProvider):
    def __init__(self, api_key: str):
        self.api_key = api_key

    def chat(self, prompt: str, context: str = "") -> str:
        return f"[Gemini] Helpful response to '{prompt}'"

    def embed(self, text: str) -> list:
        return [0.01] * 768
