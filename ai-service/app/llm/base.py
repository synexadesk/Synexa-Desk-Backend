from abc import ABC, abstractmethod

class BaseLLMProvider(ABC):
    @abstractmethod
    def chat(self, prompt: str, context: str = "") -> str:
        pass

    @abstractmethod
    def embed(self, text: str) -> list:
        pass
