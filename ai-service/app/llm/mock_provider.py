from app.llm.base import BaseLLMProvider

class MockProvider(BaseLLMProvider):
    def chat(self, prompt: str, context: str = "") -> str:
        return f"Thank you for your message regarding '{prompt}'. Your order is being processed and is on track."

    def embed(self, text: str) -> list:
        return [0.0] * 384
