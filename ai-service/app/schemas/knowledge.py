from pydantic import BaseModel
from typing import List, Optional

class KnowledgeIndexRequest(BaseModel):
    tenant_id: str
    doc_id: str
    content: str
    metadata: Optional[dict] = None

class KnowledgeSearchRequest(BaseModel):
    tenant_id: str
    query: str
    top_k: int = 3
    assistant_id: Optional[str] = None  # only that assistant's knowledge; none = the whole store


class KnowledgeChunkRequest(BaseModel):
    """v2: cut one FAQ / document / scenario into chunks and embed them. Nest saves the chunks (knowledge_chunks)."""
    kind: str  # faq | document | scenario
    content: str
    title: str = ""


class KnowledgeEmbedRequest(BaseModel):
    texts: List[str]
