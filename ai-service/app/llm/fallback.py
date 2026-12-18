from app.llm.mock_provider import MockProvider

def fallback_completion(prompt: str):
    return MockProvider().chat(prompt)
