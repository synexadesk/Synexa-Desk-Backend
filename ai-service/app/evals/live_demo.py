import argparse
import json
from pathlib import Path
import sys
import tempfile

from app.config import settings
from app.graph.build_graph import reply_graph
from app.llm.router import get_chat_model
from app.vector.local_store import LocalVectorStore


def run_live_demo(message: str, provider: str | None = None) -> dict:
    with tempfile.TemporaryDirectory() as tmp_dir:
        store = LocalVectorStore(data_dir=Path(tmp_dir))
        store.index_document(
            "demo-store",
            "faq-shipping",
            "Standard order delivery takes 2-4 business days across Pakistan.",
            title="Shipping FAQ",
        )
        store.index_document(
            "demo-store",
            "faq-returns",
            "Unworn items can be returned within 14 days of delivery.",
            title="Returns FAQ",
        )

        active_provider = (provider or settings.LLM_PROVIDER).strip().lower()
        chat_model = get_chat_model(provider=active_provider)

        state = {
            "run_id": "live-demo-1",
            "store": {"id": "demo-store", "name": "ABC Fashion"},
            "assistant": {
                "name": "Captain",
                "instructions": "Be helpful, concise, and polite.",
                "guidelines": ["Use store FAQs when answering."],
                "guardrails": ["Never promise a refund"],
                "scenarios": [],
                "tools": [],
                "review_on": False,
            },
            "ticket": {"id": "ticket-demo-1", "channel": "whatsapp", "status": "open", "labels": []},
            "contact": {"id": "contact-demo-1", "name": "Demo Customer", "email_verified": False},
            "message": message,
            "history": [{"from": "customer", "text": message}],
            "tool_calls_count": 0,
            "tools_used": [],
            "output_retries": 0,
            "input_tokens": 0,
            "output_tokens": 0,
        }

        result = reply_graph.invoke(state, config={"configurable": {"vector_store": store, "chat_model": chat_model}})
        return {
            "provider": active_provider,
            "model": result.get("model_name", "mock-chat"),
            "outcome": result.get("outcome", ""),
            "text": result.get("final_text", ""),
            "sources": result.get("sources", []),
            "tools_used": result.get("tools_used", []),
            "tokens": {
                "input": result.get("input_tokens", 0),
                "output": result.get("output_tokens", 0),
            },
        }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run one message through Captain AI.")
    parser.add_argument("message", nargs="?", default="Where is my order?")
    parser.add_argument("--provider", choices=["mock", "groq"], default=None)
    args = parser.parse_args()

    output = run_live_demo(args.message, provider=args.provider)
    print(json.dumps(output, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
