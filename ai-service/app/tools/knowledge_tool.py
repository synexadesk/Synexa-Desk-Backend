from typing import Optional
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field

from app.guardrails.injection import looks_like_prompt_injection
from app.vector.local_store import LocalVectorStore, search_knowledge


class KnowledgeSearchInput(BaseModel):
    query: str = Field(description="Customer question or keywords to look up in store FAQs and documents.")
    top_k: int = Field(default=4, ge=1, le=8, description="Maximum number of results to return.")


def make_knowledge_tool(store_id: str, vector_store: Optional[LocalVectorStore] = None, assistant_id: Optional[str] = None) -> BaseTool:
    # Bind store_id (and the assistant) in closure so the LLM can never request another store's or assistant's knowledge.
    @tool("search_knowledge", args_schema=KnowledgeSearchInput)
    def search_store_knowledge(query: str, top_k: int = 4) -> str:
        """Search this store's FAQs and documents for answers."""
        sources = search_knowledge(store_id=store_id, question=query, top_k=top_k, store=vector_store, assistant_id=assistant_id)
        safe = [src for src in sources if not looks_like_prompt_injection(src.text)]
        if not safe:
            return "No matching store documents found."
        return "\n".join(f"[{src.title}] {src.text}" for src in safe)

    return search_store_knowledge
