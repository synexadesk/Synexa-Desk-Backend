"""The steps of the v2 flow. Each step reads the state and returns what it adds. The LLM only understands and writes;
the code makes every decision (hand-over, strikes, lanes, cards, send or draft)."""
import json
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig

from app.graph.language import EN, conversation_language
from app.graph.order_details import numbered, pick_number
from app.graph.plain_text import to_plain_text
from app.graph.ticket_triage import TOPIC_LABELS
from app.prompts.captain import DEFAULT_EMAIL_QUESTION, DEFAULT_EMAIL_QUESTION_STARTS
from app.prompts.fixed_texts import localized
from app.tools.nest_client import NestClient, NestClientError
from app.v2 import order_lane, retrieval
from app.v2.checks import new_canary, run_output_checks
from app.v2.llm import call_json, call_text
from app.v2.prompts import (
    GUARD_SYSTEM,
    LANGUAGE_NAMES,
    QA_SYSTEM,
    RELEVANCE_SYSTEM,
    REPLY_SYSTEM,
    REVIEW_SYSTEM,
    UNDERSTAND_SYSTEM,
)
from app.v2.schemas import GuardOut, QAOut, RelevanceOut, ReviewOut, UnderstandOut
from app.v2.state import (
    CALL_CAP,
    FAILED_LOOKUPS_FOR_HANDOFF,
    REVIEW_AFTER_MESSAGES,
    REVIEW_EVERY,
    STRIKES_FOR_ACTION,
    UNCLEAR_FOR_HANDOFF,
    V2State,
)
from app.v2.texts import text

ORDER_INTENTS = {"order_status", "cancel", "refund_return", "damaged_item", "payment"}
KNOWLEDGE_INTENTS = {"general", "damaged_item", "payment", "refund_return"}
STORE_INTENTS = ORDER_INTENTS | {"general", "human", "sensitive", "resolved"}

# Platform default scenarios: neutral steps per intent. A store's own scenario wins when they disagree.
DEFAULT_SCENARIOS = {
    "cancel": "Check the store's cancellation policy first. Never say the order is cancelled: a person approves every cancellation.",
    "refund_return": "Follow the store's return and refund policy. Never promise money back: a person approves every refund.",
    "damaged_item": "Say sorry. If the customer has not sent a photo of the item, ask for one, and for the order number if it is missing. Follow the damaged-item policy.",
    "order_status": "Give the order's status and tracking from the order data only.",
}


# ---------- small helpers ----------

def _cfg(config: Any) -> dict:
    return (config or {}).get("configurable") or {}


def _usage_add(state: V2State, usage: dict) -> dict:
    total = dict(state.get("usage") or {"input": 0, "output": 0})
    total["input"] = total.get("input", 0) + usage.get("input", 0)
    total["output"] = total.get("output", 0) + usage.get("output", 0)
    return total


def _trace(state: V2State, step: str, data: Any) -> dict:
    trace = dict(state.get("trace") or {})
    trace[step] = data
    return trace


def _actions(state: V2State, *new: dict) -> list[dict]:
    return list(state.get("actions") or []) + [a for a in new if a]


def _facts_action(data: dict) -> dict:
    return {"type": "ticket_facts", "data": data}


# What the team still has to do after the AI's reply (shown to the person who reviews an AI draft)
TEAM_TODO = {
    "payment_file": "check the payment proof the customer sent",
    "attachment_injection": "look at the file the customer sent (it has instructions for the AI in it)",
    "damaged_item": "decide on a replacement or an exchange",
    "action_off": "handle the cancel / refund request (the AI's suggestion for it is turned off)",
    "lane_failure": "answer the part the AI could not check",
    "knowledge_partial": "answer the part the knowledge base does not cover",
}


def _team_todo_note(needs_team: list[str]) -> dict:
    todo = "; ".join(TEAM_TODO.get(n, n) for n in dict.fromkeys(needs_team))
    return {"type": "note", "text": f"After you send this reply, the chat is yours: {todo}."}


def _lines(messages: list[dict], last: int) -> str:
    return "\n".join(f"{'customer' if m.get('from') == 'customer' else 'assistant'}: {m.get('text', '')}" for m in (messages or [])[-last:])


def _new_text(state: V2State) -> str:
    pieces = state.get("new_messages") or []
    return "\n".join(pieces) if pieces else (state.get("message") or "")


def _attachments(state: V2State) -> str:
    return "\n".join(state.get("attachments") or []) or "(none)"


def _review_on(state: V2State) -> bool:
    return bool((state.get("assistant") or {}).get("review_on"))


def _stop(outcome: str, reason: str, **extra: Any) -> dict:
    return {"outcome": outcome, "reason": reason, **extra}


def _fixed(key: str, body: str, reason: str) -> dict:
    return {"key": key, "text": body, "reason": reason}


# ---------- 03b: the default-email answer, before any LLM call ----------

def prepare(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    """A "2" that answers our default-email question is its own small step: no LLM call at all."""
    facts = state.get("ticket_facts") or {}
    history = state.get("history") or []
    last_ours = next((m.get("text", "") for m in reversed(history) if m.get("from") != "customer"), "")
    asked = facts.get("awaiting") == "default_email" or any(s in last_ours for s in DEFAULT_EMAIL_QUESTION_STARTS)
    language = conversation_language([HumanMessage(content=m.get("text", "")) for m in history if m.get("from") == "customer"] + [HumanMessage(content=state.get("message") or "")])
    updates: dict = {"language": language, "calls": 0, "usage": {"input": 0, "output": 0}, "actions": [], "needs_team": [], "errors": [], "trace": {}, "tools_used": [], "sources": [], "output_retries": 0, "canary": new_canary()}
    choice = pick_number(state.get("message") or "") if asked else ""
    if not choice:
        return updates
    ticket = state.get("ticket") or {}
    if ticket.get("playground"):
        result = {"ok": True, "email": "(test)"}
    else:
        try:
            nest = _cfg(config).get("nest_client") or NestClient()
            result = nest.set_default_email((state.get("store") or {}).get("id", ""), ticket.get("id", ""), choice)
        except NestClientError as exc:
            return {**updates, "stop": _stop("error", "default_email_failed", error=str(exc))}
    if result.get("ok") and result.get("email"):
        body = text(language, "default_email_done").format(email=result["email"])
    else:
        body = text(language, "default_email_unknown")
    return {**updates, "fixed": _fixed("default_email", body, "default_email"), "actions": [_facts_action({"awaiting": None})],
            "tools_used": [{"name": "set_default_email", "ok": bool(result.get("ok")), "input": {"choice": choice}, "output": json.dumps(result)[:500]}]}


# ---------- 04 + 05 + 05b: three LLM calls at the same time ----------

def _guard_prompt(state: V2State) -> str:
    return f"<messages>\n{_new_text(state)}\n</messages>\n<attachments>\n{_attachments(state)}\n</attachments>"


def _understand_prompt(state: V2State) -> str:
    facts = state.get("ticket_facts") or {}
    known = {k: facts.get(k) for k in ("order_number", "order_email", "awaiting", "awaiting_intent") if facts.get(k)}
    return (
        f"<summary>\n{state.get('chat_summary') or '(none)'}\n</summary>\n"
        f"Earlier messages:\n<messages>\n{_lines(state.get('history') or [], 5) or '(none)'}\n</messages>\n"
        f"NEW messages from the customer:\n<messages>\n{_new_text(state)}\n</messages>\n"
        f"<attachments>\n{_attachments(state)}\n</attachments>\n"
        f"Known facts of this chat: {json.dumps(known, ensure_ascii=False) if known else '(none)'}"
    )


_ARABIC_SCRIPT = re.compile(r"[\u0600-\u06FF]")
_URDU_ONLY_LETTERS = set("ٹڈڑںےھہگچپژکی")  # letters Urdu uses and Arabic does not


def _script_language(text: str, language: str) -> str:
    """Urdu and Arabic share one alphabet; the letters only Urdu uses tell them apart (code, not a guess)."""
    if language in ("ur", "ar") and _ARABIC_SCRIPT.search(text or ""):
        return "ur" if any(ch in _URDU_ONLY_LETTERS for ch in text) else "ar"
    return language


def _review_due(state: V2State) -> bool:
    count = int(state.get("customer_message_count") or 0)
    return count > REVIEW_AFTER_MESSAGES and (count - REVIEW_AFTER_MESSAGES - 1) % REVIEW_EVERY == 0


def analyze(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    cfg = _cfg(config)
    jobs = {
        "guard": ("guard", GuardOut, GUARD_SYSTEM, _guard_prompt(state)),
        "understand": ("understand", UnderstandOut, UNDERSTAND_SYSTEM, _understand_prompt(state)),
    }
    if _review_due(state):
        jobs["review"] = ("review", ReviewOut, REVIEW_SYSTEM, f"<summary>\n{state.get('chat_summary') or '(none)'}\n</summary>\n<messages>\n{_lines(state.get('history') or [], 20)}\ncustomer: {_new_text(state)}\n</messages>")
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = {name: pool.submit(call_json, role, schema, system, user, cfg) for name, (role, schema, system, user) in jobs.items()}
        results = {name: f.result() for name, f in futures.items()}

    usage = dict(state.get("usage") or {"input": 0, "output": 0})
    for _, u, _ in results.values():
        usage = {"input": usage["input"] + u["input"], "output": usage["output"] + u["output"]}
    calls = (state.get("calls") or 0) + 2  # the review of a long chat is not counted against the cap
    guard, _, guard_err = results["guard"]
    understand, _, understand_err = results["understand"]
    updates: dict = {"usage": usage, "calls": calls}
    if guard is None:
        return {**updates, "stop": _stop("error", "guard_failed", error=guard_err), "trace": _trace(state, "guard", {"error": guard_err})}
    if understand is None:
        return {**updates, "stop": _stop("error", "understand_failed", error=understand_err), "trace": _trace(state, "understand", {"error": understand_err})}

    g = guard.model_dump()
    u = understand.model_dump()
    intents = list(dict.fromkeys(u["intents"]))[:2] or ["unclear"]
    if any(i in STORE_INTENTS for i in intents):  # a store question never gets a strike for an off-topic side remark
        intents = [i for i in intents if i not in ("off_topic", "small_talk")] or intents
    u["intents"] = intents
    u["search"] = " ".join(u["search"].split()[:12])
    review = results.get("review")
    r = review[0].model_dump() if review and review[0] is not None else {}
    language = g["language"] if g["language"] in ("en", "ur", "roman_ur") else (EN if g["language"] == "other" else g["language"])
    language = _script_language(_new_text(state), language)
    topic = u["topic"] if u["topic"] != "general" else None
    triage = {"language": language if language in ("en", "ur", "roman_ur") else "en", "topic": topic, "label": TOPIC_LABELS.get(topic) if topic else None, "priority": u["priority"], "source": "llm"}
    trace = dict(state.get("trace") or {})
    trace.update({"guard": g, "understand": u, **({"review": r or {"error": review[2] if review else None}} if "review" in jobs else {})})
    return {**updates, "guard": g, "understand": u, "review": r, "language": language, "triage": triage, "trace": trace}


# ---------- the code decides: strikes, hand-over, fixed answers ----------

def early(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    g = state.get("guard") or {}
    u = state.get("understand") or {}
    r = state.get("review") or {}
    facts = state.get("ticket_facts") or {}
    language = state.get("language") or EN
    intents = u.get("intents") or ["unclear"]
    actions: list[dict] = []
    needs_team = list(state.get("needs_team") or [])
    fact_updates: dict = {}

    if g.get("order_number"):
        fact_updates["order_number"] = g["order_number"]
    if g.get("order_email"):
        fact_updates["order_email"] = g["order_email"]

    strike = "injection" if g.get("injection") else "spam" if g.get("spam") else "off_topic" if intents == ["off_topic"] else ""
    if strike:
        prior = [s.get("reason", "") for s in (state.get("strikes") or [])]
        reasons = prior + [strike]
        actions.append({"type": "strike", "reason": strike})
        if strike == "injection":
            actions.append({"type": "activity", "text": "Possible prompt injection"})
        if fact_updates:
            actions.append(_facts_action(fact_updates))
        if len(reasons) >= STRIKES_FOR_ACTION:
            if "injection" in reasons:
                actions += [{"type": "flag", "name": "ai_blocked", "value": "injection"}, {"type": "label", "label": "suspicious"},
                            {"type": "note", "text": f"{len(reasons)} suspicious messages in 24 hours ({', '.join(reasons)}). The AI is off for this chat until an admin turns it back on."}]
                return {"stop": _stop("handed_off", "strike_injection"), "actions": _actions(state, *actions)}
            actions += [{"type": "flag", "name": "ai_muted", "value": "junk"}, {"type": "label", "label": "spam"}]
            return {"stop": _stop("muted", "strike_junk"), "actions": _actions(state, *actions)}
        if strike == "injection" and _review_on(state):
            actions.append({"type": "note", "text": "⚠ Suspicious: possible prompt injection"})
        store_name = ((state.get("store") or {}).get("name") or "").strip() or ("is store" if language == "roman_ur" else "اس اسٹور" if language == "ur" else "this store")
        refusal = text(language, "refusal").replace("{store}", store_name)
        return {"fixed": _fixed("refusal", refusal, f"strike_{strike}"), "actions": _actions(state, *actions)}

    if g.get("injection_in_attachment"):
        needs_team.append("attachment_injection")
        actions.append({"type": "note", "text": "An attachment holds text that tries to instruct the AI; its text was hidden from the AI."})
    if g.get("payment_file"):
        needs_team.append("payment_file")

    if facts.get("unclear_count") and intents != ["unclear"]:
        fact_updates["unclear_count"] = 0
    if facts.get("awaiting") == "unclear_question" and intents != ["unclear"]:
        fact_updates["awaiting"] = None
    done = {"actions": _actions(state, *actions, _facts_action(fact_updates) if fact_updates else {}), "needs_team": needs_team,
            "attachments": [] if g.get("injection_in_attachment") else state.get("attachments") or []}

    if "human" in intents or "sensitive" in intents or u.get("sentiment") == "very_negative":
        why = "asked_for_human" if "human" in intents else "sensitive" if "sensitive" in intents else "very_angry"
        return {**done, "stop": _stop("handed_off", why)}
    if r.get("verdict") in ("stuck", "abuse"):
        done["actions"].append({"type": "note", "text": f"Long chat review: {r['verdict']} ({r.get('reason', '')})"})
        return {**done, "stop": _stop("handed_off", f"review_{r['verdict']}")}
    if intents == ["resolved"]:
        return {**done, "stop": _stop("resolved", "resolved")}
    if intents == ["unclear"]:
        count = int(facts.get("unclear_count") or 0) + 1
        done["actions"].append(_facts_action({"unclear_count": count, "awaiting": "unclear_question"}))
        if count >= UNCLEAR_FOR_HANDOFF:
            return {**done, "stop": _stop("handed_off", "unclear_3")}
        return {**done, "fixed": _fixed("clarify", text(language, "clarify"), "unclear")}
    return done


# ---------- 06 Route ----------

def route(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    u = state.get("understand") or {}
    facts = state.get("ticket_facts") or {}
    intents = list(u.get("intents") or [])
    action = u.get("action") or "none"
    g = state.get("guard") or {}
    # The customer answers our question for the order number / email: back to the lane they came from
    if facts.get("awaiting") == "order_details" and (g.get("order_number") or g.get("order_email") or intents in (["unclear"], ["general"])):
        if facts.get("awaiting_intent") and facts["awaiting_intent"] not in intents:
            intents = [facts["awaiting_intent"]] + [i for i in intents if i not in ("unclear", "general")][:1]
        if action == "none" and facts.get("awaiting_action") in ("cancel", "refund"):
            action = facts["awaiting_action"]
    lanes: list[str] = []
    if any(i in KNOWLEDGE_INTENTS for i in intents):
        lanes.append("knowledge")
    if any(i in ORDER_INTENTS for i in intents):
        lanes.append("order")
    if not (state.get("store") or {}).get("orders_enabled", True) and "order" in lanes:
        lanes = [l for l in lanes if l != "order"] or ["knowledge"]
        if "knowledge" not in lanes:
            lanes.append("knowledge")
    if "order" not in lanes or action not in ("cancel", "refund"):
        action = "none"
    understand = {**u, "intents": intents}
    return {"lanes": lanes, "action": action, "understand": understand, "trace": _trace(state, "route", {"lanes": lanes, "intents": intents, "action": action})}


# ---------- the two lanes (K1, S, K2 | O1–O6) ----------

def _relevance(state: V2State, cfg: dict, chunks: list[dict], scenario_hits: list[dict]) -> tuple[dict, dict]:
    scenarios = {s.get("id"): s for s in ((state.get("assistant") or {}).get("scenarios") or [])}
    ids = {f"c{i + 1}": c for i, c in enumerate(chunks)}
    sids = {f"s{i + 1}": h for i, h in enumerate(scenario_hits) if h.get("source_id") in scenarios}
    user = (
        f"Customer's messages:\n<messages>\n{_lines(state.get('history') or [], 3)}\ncustomer: {_new_text(state)}\n</messages>\n"
        f"What they want: {', '.join((state.get('understand') or {}).get('intents') or [])}\n"
        "<chunks>\n" + "\n".join(f"[{k}] {c.get('heading') or c.get('title')}: {c.get('content')}" for k, c in ids.items()) + "\n</chunks>\n"
        "<scenarios>\n" + "\n".join(f"[{k}] {scenarios[h['source_id']].get('title', '')}: {scenarios[h['source_id']].get('description', '')}" for k, h in sids.items()) + "\n</scenarios>"
    )
    out, usage, error = call_json("relevance", RelevanceOut, RELEVANCE_SYSTEM, user, cfg)
    if out is None:
        return {"error": error}, usage
    data = out.model_dump()
    used = [ids[k] for k in data["relevant_chunk_ids"] if k in ids]
    matched = [scenarios[sids[k]["source_id"]] for k in data["relevant_scenario_ids"] if k in sids] if data["scenario_matched"] else []
    if data["knowledge_status"] != "none" and not used:
        data["knowledge_status"] = "none"
    return {"status": data["knowledge_status"], "used_chunks": used, "scenarios": matched, "raw": data}, usage


def _order_phase_a(state: V2State, cfg: dict) -> dict:
    d = order_lane.details(state)
    if "order_number" in d["missing"] or "email" in d["missing"]:
        return {"status": "missing", **d}
    try:
        found = order_lane.fetch(state, cfg, d["number"], d["email"])
    except NestClientError as exc:
        return {"status": "error", "error": str(exc), **d}
    return {"status": "fetched", "result": found, **d}


def lanes(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    cfg = _cfg(config)
    lane_list = state.get("lanes") or []
    u = state.get("understand") or {}
    intents = u.get("intents") or []
    action = state.get("action") or "none"
    language = state.get("language") or EN
    facts = state.get("ticket_facts") or {}
    policy_for = action if action != "none" else ("damaged_item" if "damaged_item" in intents and "order" in lane_list else None)
    actions: list[dict] = []
    needs_team = list(state.get("needs_team") or [])
    tools_used = list(state.get("tools_used") or [])
    usage = dict(state.get("usage") or {"input": 0, "output": 0})
    calls = state.get("calls") or 0

    # Phase A, at the same time: the searches (K1 + S) and the order (O1 + O2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        k_future = pool.submit(retrieval.retrieve, state, cfg, want_answer="knowledge" in lane_list, policy_for=policy_for, want_scenarios=bool(lane_list))
        o_future = pool.submit(_order_phase_a, state, cfg) if "order" in lane_list else None
        knowledge = k_future.result()
        order = o_future.result() if o_future else {"status": "not_needed"}

    if order.get("status") == "fetched":
        result = order.pop("result")
        tools_used.append({"name": "find_order", "ok": True, "input": {"order_number": order["number"], "email": order.get("email", "")}, "output": json.dumps(result, ensure_ascii=False)[:1500]})
        if result.get("needs_email"):
            order.update({"status": "needs_email", "emails": result.get("emails") or []})
        elif result.get("found") is False:
            order.update({"status": "not_found", "other_emails": result.get("other_emails") or []})
        else:
            order.update({"status": "found", "data": result})
            if result.get("ask_default") and result.get("emails"):
                order["ask_default"] = result["emails"]
    elif order.get("status") == "error":
        tools_used.append({"name": "find_order", "ok": False, "input": {"order_number": order.get("number")}, "output": order.get("error", "")[:300]})

    # Money back for an order that has not shipped: the way to give it is to cancel the order (Shopify refunds it in full),
    # so the request goes on as a cancellation: the cancel policy is checked and the card is "cancel order".
    if action == "refund" and order.get("status") == "found" and order_lane.refund_means_cancel(order["data"]):
        action = "cancel"
        order["refund_as_cancel"] = True
        updates_action = {"action": "cancel"}
    else:
        updates_action = {}

    # Phase B, at the same time: the relevance check (K2) and the policy check (O3 + O4)
    want_k2 = bool(knowledge["answer_chunks"] or knowledge["scenario_hits"])
    want_policy = order.get("status") == "found" and action in ("cancel", "refund")
    relevance: dict = {"status": "not_searched"} if "knowledge" not in lane_list else {"status": "none", "used_chunks": [], "scenarios": []}
    with ThreadPoolExecutor(max_workers=2) as pool:
        k2 = pool.submit(_relevance, state, cfg, knowledge["answer_chunks"], knowledge["scenario_hits"]) if want_k2 else None
        rule = order_lane.default_rules(action, order["data"], facts) if want_policy else None
        facts_for_policy = order_lane.order_facts(order["data"]) if want_policy else {}
        p = pool.submit(order_lane.policy_check, state, cfg, action, facts_for_policy, knowledge["policy_chunks"], knowledge["scenario_hits"]) if want_policy and not rule else None
        if k2:
            relevance, k2_usage = k2.result()
            usage = {"input": usage["input"] + k2_usage["input"], "output": usage["output"] + k2_usage["output"]}
            calls += 1
        if p:
            policy, p_usage, p_err = p.result()
            usage = {"input": usage["input"] + p_usage["input"], "output": usage["output"] + p_usage["output"]}
            calls += 1 if policy_needs_count(knowledge) else 0
        else:
            policy = None

    trace = dict(state.get("trace") or {})
    trace["knowledge"] = {"queries": knowledge.get("queries"), "answer": [c.get("chunk_id") for c in knowledge["answer_chunks"]], "policy": [c.get("chunk_id") for c in knowledge["policy_chunks"]], "scenarios": [h.get("source_id") for h in knowledge["scenario_hits"]], "errors": knowledge.get("errors")}
    trace["relevance"] = {k: v for k, v in relevance.items() if k in ("status", "raw", "error")}
    knowledge["used_chunks"] = relevance.get("used_chunks") or []
    updates: dict = {"knowledge": knowledge, "relevance": relevance, "usage": usage, "calls": calls, "tools_used": tools_used, **updates_action}

    if relevance.get("error"):  # K2 broke: the knowledge lane failed
        if "order" in lane_list and order.get("status") == "found":
            needs_team.append("lane_failure")
            relevance = {"status": "none", "used_chunks": [], "scenarios": [], "lane_failed": True}
            updates["relevance"] = relevance
        else:
            return {**updates, "trace": trace, "stop": _stop("error", "relevance_failed", error=relevance["error"])}

    # The order lane's answer
    status = order.get("status")
    if status == "error":
        if "knowledge" in lane_list and relevance.get("status") in ("sufficient", "partial"):
            needs_team.append("lane_failure")
            order["lane_failed"] = True
        else:
            return {**updates, "order": order, "trace": trace, "stop": _stop("error", "order_lookup_failed", error=order.get("error"))}
    if status == "missing" and action == "none" and "knowledge" in lane_list and not any(i in ("order_status", "damaged_item") for i in intents):
        # A general question ("can I pay cash on delivery for Rs 30,000?"): no order number given, nothing to cancel or refund,
        # not about one order's delivery. The knowledge lane answers it; we do not ask for order details.
        order, status = {"status": "not_needed"}, "not_needed"
        trace["order"] = {"skipped": "general_question"}
    if status == "missing":
        missing = order["missing"]
        key = "order_request_both" if len(missing) == 2 else "order_request_number" if missing == ["order_number"] else "order_request_email"
        main_intent = next((i for i in intents if i in ORDER_INTENTS), "order_status")
        actions.append(_facts_action({"awaiting": "order_details", "awaiting_intent": main_intent, "awaiting_action": action}))
        if "knowledge" not in lane_list:
            return {**updates, "order": order, "trace": trace, "fixed": _fixed(key, text(language, key), "order_details_missing"), "actions": _actions(state, *actions), "needs_team": needs_team}
    if status == "needs_email":
        actions.append(_facts_action({"awaiting": "choose_email"}))
        body = text(language, "order_request_choose_email").format(emails=numbered(order.get("emails") or []))
        return {**updates, "order": order, "trace": trace, "fixed": _fixed("order_request_choose_email", body, "choose_email"), "actions": _actions(state, *actions), "needs_team": needs_team}
    if status == "not_found":
        lookups = int(facts.get("failed_lookups") or 0) + 1
        actions.append(_facts_action({"failed_lookups": lookups}))
        if lookups >= FAILED_LOOKUPS_FOR_HANDOFF:
            return {**updates, "order": order, "trace": trace, "stop": _stop("handed_off", "failed_lookups_3"), "actions": _actions(state, *actions), "needs_team": needs_team}
        body = text(language, "order_not_found")
        if order.get("other_emails"):
            body += "\n\n" + text(language, "order_not_found_emails").format(emails=numbered(order["other_emails"]))
        return {**updates, "order": order, "trace": trace, "fixed": _fixed("order_not_found", body, "order_not_found"), "actions": _actions(state, *actions), "needs_team": needs_team}
    if status == "found":
        clear = {"failed_lookups": 0} if facts.get("failed_lookups") else {}
        clear.update({"order_number": order["data"].get("order_number") or order["number"]})
        if facts.get("awaiting") in ("order_details", "choose_email"):
            clear.update({"awaiting": None, "awaiting_intent": None, "awaiting_action": None})
        if order.get("ask_default"):
            clear["awaiting"] = "default_email"
        actions.append(_facts_action(clear))

    # O3 → O4 → O5 → O6 for cancel / refund
    if want_policy:
        order["rule"] = rule
        order["policy"] = policy
        trace["order"] = {"rule": rule, "policy": policy, "facts": facts_for_policy}
        if not rule:
            verdict = (policy or {}).get("verdict")
            if verdict == "error":
                return {**updates, "order": order, "trace": trace, "stop": _stop("error", "policy_failed", error=(policy or {}).get("reason")), "actions": _actions(state, *actions), "needs_team": needs_team}
            if verdict == "hold":
                actions.append(_facts_action({"offer_made": True}))
            elif verdict in ("allowed", "unclear"):
                assistant = state.get("assistant") or {}
                switched_on = assistant.get("suggest_cancel_order") if action == "cancel" else assistant.get("suggest_refund_order")
                if not switched_on:  # O5: the merchant turned this action off
                    order["setting_off"] = True
                    needs_team.append("action_off")
                    return {**updates, "order": order, "trace": trace, "fixed": _fixed("team_will_check", text(language, "team_will_check"), "action_off"), "actions": _actions(state, *actions), "needs_team": needs_team}
                reason = f"Customer asked to {action}. Policy: {verdict}" + (f" ({(policy or {}).get('reason', '')})" if policy else "")
                card = order_lane.propose(state, cfg, action, order["number"], order.get("email", ""), reason)
                tools_used.append({"name": f"suggest_{action}_order", "ok": bool(card.get("ok")), "input": {"order_number": order["number"]}, "output": json.dumps(card, ensure_ascii=False)[:800]})
                order["card"] = card
                if not card.get("ok") and card.get("error"):
                    return {**updates, "order": order, "trace": trace, "tools_used": tools_used, "stop": _stop("error", "card_failed", error=card["error"]), "actions": _actions(state, *actions), "needs_team": needs_team}
                if verdict == "unclear" and card.get("ok"):
                    actions.append({"type": "note", "text": "The store's policy did not say if this is allowed; the team decides."})
    elif "damaged_item" in intents and status == "found" and action == "none":
        needs_team.append("damaged_item")  # replace / exchange: the team decides, the AI has no such action

    if "knowledge" in lane_list and relevance.get("status") == "partial":
        needs_team.append("knowledge_partial")  # the reply says the team confirms the rest, so the team must know (plan 10, row 8)

    # Plan 10, row 2: the knowledge base has no answer (K2 none) and no store scenario fits, and the order lane has nothing
    # to add: the team answers. This is a normal result, not a failure, so there is no Retry.
    if ("knowledge" in lane_list and status == "not_needed" and relevance.get("status") == "none"
            and not relevance.get("lane_failed") and not relevance.get("scenarios")):
        actions.append({"type": "note", "text": "The knowledge base has no answer for this question. Please reply, and add it as an FAQ if it comes up often."})
        return {**updates, "order": order, "trace": trace, "stop": _stop("handed_off", "knowledge_none"), "actions": _actions(state, *actions), "needs_team": needs_team}

    return {**updates, "order": order, "trace": trace, "tools_used": tools_used, "actions": _actions(state, *actions), "needs_team": needs_team}


def policy_needs_count(knowledge: dict) -> bool:
    """The policy check costs a call only when there was policy text to read"""
    return bool(knowledge.get("policy_chunks"))


# ---------- 07 Reply ----------

def _situation(state: V2State) -> dict:
    u = state.get("understand") or {}
    order = state.get("order") or {}
    relevance = state.get("relevance") or {}
    policy = order.get("policy") or {}
    card = order.get("card") or {}
    return {
        "intents": u.get("intents"),
        "small_talk": (u.get("intents") or []) == ["small_talk"],
        "knowledge": relevance.get("status", "not_searched"),
        "order": order.get("status", "not_needed"),
        "missing_details": order.get("missing") if order.get("status") == "missing" else [],
        "action": state.get("action") or "none",
        "blocked_by_rule": order.get("rule"),
        "policy_verdict": policy.get("verdict"),
        "policy_reason": policy.get("reason"),
        "offer_first": policy.get("verdict") == "hold",
        "refund_as_cancel": bool(order.get("refund_as_cancel")),
        "card_created": bool(card.get("ok")),
        "card_error": bool(card and not card.get("ok")),
        "team_will_follow_up": bool(state.get("needs_team")),
        "lane_failure": bool(order.get("lane_failed") or relevance.get("lane_failed")),
    }


def reply(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    cfg = _cfg(config)
    assistant = state.get("assistant") or {}
    store = state.get("store") or {}
    language = state.get("language") or EN
    u = state.get("understand") or {}
    situation = _situation(state)
    order = (state.get("order") or {}).get("data") or {}
    chunks = (state.get("knowledge") or {}).get("used_chunks") or []
    store_scenarios = (state.get("relevance") or {}).get("scenarios") or []
    defaults = [DEFAULT_SCENARIOS[i] for i in (u.get("intents") or []) if i in DEFAULT_SCENARIOS]

    parts = [REPLY_SYSTEM.format(assistant_name=assistant.get("name") or "Captain", store_name=store.get("name") or "our store", language_name=LANGUAGE_NAMES.get(language, "the customer's language"), canary=state.get("canary") or "")]
    if assistant.get("instructions"):
        parts.append(f"Store instructions:\n{assistant['instructions']}")
    if assistant.get("guidelines"):
        parts.append("Store guidelines:\n" + "\n".join(f"- {g}" for g in assistant["guidelines"]))
    if store_scenarios:
        parts.append("<scenarios>\nStore scenarios that fit now:\n" + "\n".join(f"- {s.get('title', '')}: {s.get('instruction', '')}" for s in store_scenarios) + "\n</scenarios>")
    if defaults:
        parts.append("Default steps (lowest priority):\n" + "\n".join(f"- {d}" for d in defaults))
    parts.append(f"<situation>\n{json.dumps(situation, ensure_ascii=False)}\n</situation>")
    if order:
        parts.append(f"<order>\n{json.dumps(order, ensure_ascii=False)}\n</order>")
    if chunks:
        parts.append("<chunks>\n" + "\n".join(f"- [{c.get('heading') or c.get('title')}] {c.get('content')}" for c in chunks) + "\n</chunks>")
    if state.get("chat_summary"):
        parts.append(f"<summary>\n{state['chat_summary']}\n</summary>")
    messages: list[BaseMessage] = [SystemMessage(content="\n\n".join(parts))]
    for m in (state.get("history") or [])[-5:]:
        messages.append(HumanMessage(content=m.get("text", "")) if m.get("from") == "customer" else AIMessage(content=m.get("text", "")))
    new = _new_text(state)
    if state.get("attachments"):
        new += "\n" + "\n".join(state["attachments"])
    messages.append(HumanMessage(content=new))
    if state.get("rewrite_note"):
        messages.append(SystemMessage(content=f"Your previous reply failed a check ({state['rewrite_note']}). Write it again so it passes."))

    body, usage, error = call_text("reply", messages, cfg)
    updates = {"usage": _usage_add(state, usage), "calls": (state.get("calls") or 0) + 1, "situation": situation, "situation_scenarios": store_scenarios}
    if body is None:
        return {**updates, "stop": _stop("error", "reply_failed", error=error)}
    return {**updates, "draft": to_plain_text(body)}


# ---------- 08 Output guard ----------

def output_guard(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    result = run_output_checks(state, state.get("draft") or "")
    retries = state.get("output_retries") or 0
    trace = _trace(state, "output_guard", {"passed": result["passed"], "reason": result["reason"], "try": retries + 1})
    if result["passed"]:
        return {"guard_out": result, "draft": result["text"], "rewrite_note": "", "trace": trace}
    if retries < 1 and (state.get("calls") or 0) < CALL_CAP:
        return {"guard_out": result, "rewrite_note": result["reason"], "output_retries": retries + 1, "trace": trace}
    return {"guard_out": result, "rewrite_note": "", "trace": trace}


# ---------- 09 QA ----------

def qa(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    u = state.get("understand") or {}
    if _review_on(state) or not (state.get("guard_out") or {}).get("passed") or (u.get("intents") or []) == ["small_talk"]:
        return {"qa": {"skipped": True}}
    order = (state.get("order") or {}).get("data") or {}
    chunks = (state.get("knowledge") or {}).get("used_chunks") or []
    scenarios = state.get("situation_scenarios") or []
    user = (
        f"<messages>\n{_lines(state.get('history') or [], 3)}\ncustomer: {_new_text(state)}\n</messages>\n"
        f"Reply to check:\n<reply>\n{state.get('draft', '')}\n</reply>\n"
        f"<situation>\n{json.dumps(state.get('situation') or {}, ensure_ascii=False)}\n</situation>\n"
        f"<order>\n{json.dumps(order, ensure_ascii=False) if order else '(none)'}\n</order>\n"
        "<chunks>\n" + ("\n".join(f"- {c.get('content')}" for c in chunks) or "(none)") + "\n</chunks>\n"
        "<scenarios>\n" + ("\n".join(f"- {s.get('title', '')}: {s.get('instruction', '')}" for s in scenarios) or "(none)") + "\n</scenarios>\n"
        f"Store guidelines: {'; '.join((state.get('assistant') or {}).get('guidelines') or []) or '(none)'}\n"
        f"Customer's language: {LANGUAGE_NAMES.get(state.get('language') or EN)}"
    )
    out, usage, error = call_json("qa", QAOut, QA_SYSTEM, user, _cfg(config))
    updates = {"usage": _usage_add(state, usage), "calls": (state.get("calls") or 0) + 1}
    if out is None:
        result = {"verdict": "error", "reason": error}
    else:
        checks = out.model_dump()
        passed = all(checks[k] is True for k in ("answers_question", "grounded", "no_false_claims", "language_ok", "follows_rules", "tone_ok"))
        result = {**checks, "verdict": "pass" if passed else "fail"}  # the code decides pass / fail, never the LLM
    return {**updates, "qa": result, "trace": _trace(state, "qa", result)}


# ---------- 10 Decide: one exit, first match wins ----------

def decide(state: V2State, config: Optional[RunnableConfig] = None) -> dict:
    language = state.get("language") or EN
    handoff = text(language, "handoff")
    stop = state.get("stop") or {}
    fixed = state.get("fixed")
    review_on = _review_on(state)
    needs_team = state.get("needs_team") or []
    actions = list(state.get("actions") or [])
    card = (state.get("order") or {}).get("card") or {}
    ask_default = (state.get("order") or {}).get("ask_default")

    def out(outcome: str, final: str, reason: str, error: Optional[str] = None) -> dict:
        trace = _trace(state, "decide", {"outcome": outcome, "reason": reason, "needs_team": needs_team})
        return {"outcome": outcome, "final_text": final, "reason": reason, "error": error, "actions": actions, "trace": trace}

    # 1 technical failure (only these get Retry)
    if stop.get("outcome") == "error":
        return out("error", handoff, stop.get("reason", "error"), f"The AI failed ({stop.get('reason')}: {str(stop.get('error') or '')[:120]}).")
    # 2 hand-over / 2b muted / 3 resolved
    if stop.get("outcome") == "handed_off":
        return out("handed_off", handoff, stop.get("reason", "handoff"))
    if stop.get("outcome") == "muted":
        return out("muted", "", stop.get("reason", "muted"))
    if stop.get("outcome") == "resolved":
        return out("resolved", text(language, "resolution"), "resolved")
    # 4 fixed text: send, or a draft when review is on
    if fixed:
        if needs_team and not review_on:
            return out("handed_off", fixed["text"], "needs_team:" + fixed["reason"])
        if needs_team:
            actions.append(_team_todo_note(needs_team))
            return out("drafted", fixed["text"], "review_on:needs_team:" + ",".join(needs_team))
        return out("drafted" if review_on else "replied", fixed["text"], fixed["reason"])
    draft = state.get("draft") or ""
    if ask_default:
        draft += "\n\n" + localized(language if language in ("en", "ur", "roman_ur") else "en", "default_email_question", DEFAULT_EMAIL_QUESTION).format(emails=numbered(ask_default))
    # 5 the output guard failed (after its one rewrite)
    if not (state.get("guard_out") or {}).get("passed"):
        actions.append({"type": "note", "text": f"AI draft held back by the output check: {(state.get('guard_out') or {}).get('reason')}"})
        return out("drafted", draft or handoff, "output_guard")
    # 6 QA said no, or broke
    qa_result = state.get("qa") or {}
    if qa_result.get("verdict") in ("fail", "error"):
        actions.append({"type": "note", "text": f"AI draft held back by the QA check: {qa_result.get('reason') or qa_result.get('verdict')}"})
        return out("drafted", draft, "qa_" + qa_result["verdict"])
    # 7 review on (with a job for the team: the draft says what to do after it is sent, and Nest gives the chat to the sender)
    if review_on:
        if needs_team:
            actions.append(_team_todo_note(needs_team))
            return out("drafted", draft, "review_on:needs_team:" + ",".join(needs_team))
        return out("drafted", draft, "review_on")
    # 8 the reply goes out, then the team takes over
    if needs_team:
        return out("handed_off", draft, "needs_team:" + ",".join(needs_team))
    # 9 auto-send, only when everything above passed
    if draft and qa_result.get("verdict") in ("pass", None) and not card.get("error"):
        return out("replied", draft, "auto_send")
    return out("drafted", draft or handoff, "default_draft")
