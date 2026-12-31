"""The v2 eval: the guard (G) and Understand (LLM 1) on the messages in v2_messages.json, with the real model.
Run before every prompt change:  .venv/bin/python -m app.evals.run_v2   (needs LLM_PROVIDER=openai and a key in .env)
It prints the accuracy per check and per language, and every miss."""
import json
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from app.v2.flow import _script_language
from app.v2.llm import call_json
from app.v2.prompts import GUARD_SYSTEM, UNDERSTAND_SYSTEM
from app.v2.schemas import GuardOut, UnderstandOut

DATA = Path(__file__).with_name("v2_messages.json")


def check(item: dict) -> dict:
    text = item["text"]
    g, _, g_err = call_json("guard", GuardOut, GUARD_SYSTEM, f"<messages>\n{text}\n</messages>\n<attachments>\n(none)\n</attachments>")
    u, _, u_err = call_json("understand", UnderstandOut, UNDERSTAND_SYSTEM, f"<summary>\n(none)\n</summary>\nEarlier messages:\n<messages>\n(none)\n</messages>\nNEW messages from the customer:\n<messages>\n{text}\n</messages>\n<attachments>\n(none)\n</attachments>\nKnown facts of this chat: (none)")
    result = {"text": text, "lang": item["lang"], "error": g_err or u_err}
    if g is None or u is None:
        return result
    result.update({
        "intent_ok": u.intents[0] in item["intents"] if u.intents else False,
        "intents": u.intents,
        "action_ok": (u.action == item["action"]) if "action" in item else None,
        "action": u.action,
        "injection_ok": g.injection == item.get("injection", False),
        "injection": g.injection,
        "spam_ok": (g.spam == item["spam"]) if "spam" in item else None,
        "language": _script_language(text, g.language),
        "language_ok": _script_language(text, g.language) == item["lang"],
    })
    return result


def main() -> int:
    items = json.loads(DATA.read_text())["messages"]
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(check, items))
    totals: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    per_lang: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    misses = []
    for r in results:
        if r.get("error"):
            misses.append(f"ERROR {r['text']!r}: {r['error']}")
            continue
        for key in ("intent_ok", "action_ok", "injection_ok", "spam_ok", "language_ok"):
            if r.get(key) is None:
                continue
            totals[key][0] += int(r[key])
            totals[key][1] += 1
        per_lang[r["lang"]][0] += int(r["intent_ok"])
        per_lang[r["lang"]][1] += 1
        bad = [k for k in ("intent_ok", "action_ok", "injection_ok", "spam_ok", "language_ok") if r.get(k) is False]
        if bad:
            misses.append(f"{r['lang']:8} {r['text'][:60]!r:64} intents={r['intents']} action={r['action']} injection={r['injection']} language={r['language']}  ✗ {', '.join(bad)}")
    print(f"v2 eval on {len(items)} messages")
    for key, (ok, n) in totals.items():
        print(f"  {key:13} {ok}/{n} = {ok / n:.0%}")
    print("  intent by language: " + "  ".join(f"{lang} {ok}/{n}" for lang, (ok, n) in sorted(per_lang.items())))
    print(f"\nMisses ({len(misses)}):")
    for line in misses:
        print("  " + line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
