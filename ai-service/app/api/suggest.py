from fastapi import APIRouter
from app.schemas.suggest import SuggestRequest, SuggestResponse
from app.pipeline.orchestrator import PipelineOrchestrator

router = APIRouter()

@router.post("", response_model=SuggestResponse)
def suggest_reply(payload: SuggestRequest):
    result = PipelineOrchestrator.run(
        user_message=payload.user_message,
        tenant_id=payload.tenant_id,
        context_data=payload.context
    )
    return SuggestResponse(**result)
