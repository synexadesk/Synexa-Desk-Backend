from fastapi import APIRouter, Query

from app.schemas.knowledge import KnowledgeIndexRequest, KnowledgeSearchRequest
from app.vector.local_store import local_store, search_knowledge as query_knowledge

router = APIRouter()


@router.post("/index")
def index_document(payload: KnowledgeIndexRequest):
    title = (payload.metadata or {}).get("title", "")
    chunks = local_store.index_document(
        store_id=payload.tenant_id,
        doc_id=payload.doc_id,
        content=payload.content,
        title=title,
        metadata=payload.metadata,
    )
    return {"status": "indexed", "doc_id": payload.doc_id, "chunks": chunks}


@router.post("/search")
def search_knowledge_route(payload: KnowledgeSearchRequest):
    sources = query_knowledge(
        store_id=payload.tenant_id,
        question=payload.query,
        top_k=payload.top_k,
        assistant_id=payload.assistant_id,
    )
    return {
        "results": [
            {
                "source_id": src.source_id,
                "title": src.title,
                "content": src.text,
                "score": src.score,
            }
            for src in sources
        ]
    }


@router.delete("/{doc_id}")
def delete_document(doc_id: str, tenant_id: str = Query(..., min_length=1)):
    removed = local_store.delete_document(store_id=tenant_id, doc_id=doc_id)
    return {"status": "deleted", "doc_id": doc_id, "removed": removed}
