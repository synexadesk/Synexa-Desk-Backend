from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    ENVIRONMENT: str = "development"
    PORT: int = 8000
    OPENAI_API_KEY: str = ""
    GEMINI_API_KEY: str = ""
    GROQ_API_KEY: str = ""
    LLM_PROVIDER: str = "mock"
    GROQ_MODEL: str = "openai/gpt-oss-120b"
    OPENAI_MODEL: str = "gpt-4.1-mini"
    PINECONE_API_KEY: str = ""
    PINECONE_ENVIRONMENT: str = ""
    SERVICE_API_KEY: str = "dev-secret-key"
    SERVICE_TOKEN: str = ""
    NEST_INTERNAL_URL: str = "http://localhost:4000"
    NEST_TOOL_TIMEOUT_SECONDS: float = 10.0
    CAPTAIN_PIPELINE: str = "v1"  # v1 = the old graph, v2 = the new flow (a request can ask for one with "pipeline")

    class Config:
        env_file = ".env"

settings = Settings()
