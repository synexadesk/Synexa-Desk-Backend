from fastapi import APIRouter, Query

from app.schemas.knowledge import KnowledgeChunkRequest, KnowledgeEmbedRequest, KnowledgeIndexRequest, KnowledgeSearchRequest
from app.v2.chunking import chunk_source
from app.v2.embeddings import EMBED_MODEL, embed_texts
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


@router.post("/chunk")
def chunk_knowledge(payload: KnowledgeChunkRequest):
    """v2: the chunks of one source with their embeddings (null when embeddings are off: then only keyword search finds them)."""
    chunks = chunk_source(payload.kind, payload.content, payload.title)
    # The title and heading go into what is embedded, so "Refund policy" helps a chunk that never says "refund"
    vectors = embed_texts([" · ".join(p for p in (payload.title, c["heading"], c["content"]) if p) for c in chunks])
    return {
        "model": EMBED_MODEL if vectors else None,
        "chunks": [
            {"index": i, "heading": c["heading"], "content": c["content"], "embedding": vectors[i] if vectors else None}
            for i, c in enumerate(chunks)
        ],
    }


@router.post("/embed")
def embed(payload: KnowledgeEmbedRequest):
    """v2: embeddings for a few texts (Nest's own knowledge search box)"""
    vectors = embed_texts(payload.texts[:16])
    return {"model": EMBED_MODEL if vectors else None, "embeddings": vectors}
