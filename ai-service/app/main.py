from fastapi import FastAPI, Depends
from app.config import settings
from app.api import suggest, classify, summarize, knowledge, parse, transcribe, translate, sandbox, evals, health, reply, triage, address
from app.deps import verify_api_key, verify_service_token

app = FastAPI(
    title="Inbox AI Engine",
    version="1.0.0",
    description="Intelligent routing, RAG pipeline, and guardrails engine."
)

app.include_router(health.router, prefix="", tags=["Health"])
app.include_router(suggest.router, prefix="/suggest", tags=["Suggestion"], dependencies=[Depends(verify_api_key)])
app.include_router(classify.router, prefix="/classify", tags=["Classification"], dependencies=[Depends(verify_api_key)])
app.include_router(summarize.router, prefix="/summarize", tags=["Summarization"], dependencies=[Depends(verify_api_key)])
app.include_router(knowledge.router, prefix="/knowledge", tags=["Knowledge"], dependencies=[Depends(verify_service_token)])
app.include_router(parse.router, prefix="/parse", tags=["Document Parsing"], dependencies=[Depends(verify_service_token)])
app.include_router(transcribe.router, prefix="/transcribe", tags=["Voice Transcription"], dependencies=[Depends(verify_api_key)])
app.include_router(translate.router, prefix="/translate", tags=["Translation"], dependencies=[Depends(verify_api_key)])
app.include_router(sandbox.router, prefix="/sandbox", tags=["Sandbox"], dependencies=[Depends(verify_api_key)])
app.include_router(evals.router, prefix="/evals", tags=["Evaluations"], dependencies=[Depends(verify_api_key)])
app.include_router(triage.router, prefix="/v1", tags=["Triage"], dependencies=[Depends(verify_service_token)])
app.include_router(reply.router, prefix="/v1", tags=["Reply"], dependencies=[Depends(verify_service_token)])
app.include_router(address.router, prefix="/v1", tags=["Address"], dependencies=[Depends(verify_service_token)])  # "Fill from chat" in the address form

@app.get("/")
def root():
    return {"service": "Inbox AI Engine", "status": "running"}
