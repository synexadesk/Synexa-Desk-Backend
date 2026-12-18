from fastapi import APIRouter, UploadFile, File

router = APIRouter()

@router.post("")
async def transcribe_audio(file: UploadFile = File(...)):
    return {"transcript": "Hello, I wanted to ask about returning my recent order."}
