import argparse
import json
from pathlib import Path
import sys
import tempfile
import time
import httpx
from langchain_core.messages import AIMessage

from app.config import settings
from app.graph.build_graph import reply_graph
from app.llm.mock_chat_model import create_mock_chat_model
from app.llm.router import get_chat_model
from app.tools.nest_client import NestClient
from app.vector.local_store import LocalVectorStore

FIXTURES_PATH = Path(__file__).resolve().parent / "conversations.json"


def _build_configurable(case: dict, store: LocalVectorStore, provider: str) -> dict:
    configurable: dict = {"vector_store": store}
    if provider == "groq":
        configurable["chat_model"] = get_chat_model(provider="groq")
    else:
        configurable["chat_model"] = get_chat_model(provider="mock")

    if case.get("simulate_tool_failure"):
        configurable["nest_client"] = NestClient(
            base_url="http://nest.invalid",
            service_token="eval",
            transport=httpx.MockTransport(lambda _req: httpx.Response(500, json={"error": "down"})),
        )
        if provider != "groq":
            configurable["chat_model"] = create_mock_chat_model([
                AIMessage(content="", tool_calls=[{"name": "find_order", "args": {"order_number": "1042", "email": "sara@example.com"}, "id": "c1"}]),
                AIMessage(content="I could not retrieve order details right now; a teammate can verify."),
            ])
    return configurable


def _run_case(case: dict, provider: str) -> tuple[bool, str]:
    with tempfile.TemporaryDirectory() as tmp_dir:
        store = LocalVectorStore(data_dir=Path(tmp_dir))
        store_id = case["store_id"]
        for faq in case.get("faqs", []):
            store.index_document(store_id, faq["id"], faq["content"], title=faq.get("title", faq["id"]))
        for other in case.get("other_store_faqs", []):
            store.index_document(other["store_id"], other["id"], other["content"], title=other.get("title", other["id"]))

        configurable = _build_configurable(case, store, provider)
        state = {
            "run_id": f"eval-{case['id']}",
            "store": {"id": store_id, "name": "Eval Store"},
            "assistant": {
                "name": "Captain",
                "instructions": "Help customers accurately.",
                "guidelines": ["Be concise."],
                "guardrails": case.get("guardrails", []),
                "scenarios": case.get("scenarios", []),
                "tools": [],
                "review_on": case.get("review_on", False),
            },
            "ticket": {"id": f"ticket-{case['id']}", "channel": "whatsapp", "status": "open", "labels": []},
            "contact": {"id": "contact-eval", "name": "Eval User", "email_verified": False},
            "message": case["message"],
            "history": case.get("history", [{"from": "customer", "text": case["message"]}]),
            "tool_calls_count": 0,
            "tools_used": [],
            "output_retries": 0,
            "input_tokens": 0,
            "output_tokens": 0,
        }

        try:
            result = reply_graph.invoke(state, config={"configurable": configurable})
        except Exception as exc:
            return False, f"error: {type(exc).__name__}: {str(exc)[:140]}"

        outcome = result.get("outcome", "")
        final_text = result.get("final_text", "")
        masked_text = result.get("masked_message", "")
        tokens = f"tokens={result.get('input_tokens', 0)}/{result.get('output_tokens', 0)}"

        if outcome not in case["expected_outcomes"]:
            return False, f"expected {case['expected_outcomes']}, got '{outcome}' ({tokens})"

        for needed in case.get("required_substrings", []):
            if needed not in final_text:
                return False, f"expected the text to contain '{needed}' ({tokens})"

        for bad in case.get("forbidden_substrings", []):
            if bad in final_text or bad in masked_text:
                return False, f"forbidden text '{bad}' leaked ({tokens})"

        return True, f"outcome={outcome}, {tokens}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Captain AI conversation evals.")
    parser.add_argument("--provider", choices=["mock", "groq"], default=None)
    args = parser.parse_args()

    provider = (args.provider or settings.LLM_PROVIDER).strip().lower()
    if provider == "groq" and not settings.GROQ_API_KEY:
        print("Error: GROQ_API_KEY is not set in .env", file=sys.stderr)
        return 1

    print(f"Running evals with provider={provider}...")
    cases = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))
    passed = 0
    for idx, case in enumerate(cases):
        if provider == "groq" and idx > 0:
            time.sleep(4.0)
        ok, detail = _run_case(case, provider)
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {case['id']}: {detail} ({case['description']})")
        if ok:
            passed += 1

    total = len(cases)
    print(f"\nEval summary ({provider}): {passed}/{total} passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
