import hmac
from typing import Optional
from fastapi import Header, HTTPException
from app.config import settings


def verify_api_key(x_api_key: str = Header(default="dev-key")):
    # Boilerplate api-key validation
    if settings.ENVIRONMENT == "production" and x_api_key != settings.SERVICE_API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API Key")
    return x_api_key


def verify_service_token(x_service_token: Optional[str] = Header(default=None)) -> str:
    # Shared service token is enforced in every environment for /v1/* routes.
    expected = settings.SERVICE_TOKEN
    if not expected or not x_service_token or not hmac.compare_digest(x_service_token, expected):
        raise HTTPException(status_code=401, detail="Invalid service token")
    return x_service_token
