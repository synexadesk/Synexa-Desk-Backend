from app.pipeline.intent import classify_intent
from app.pipeline.sentiment import analyze_sentiment
from app.pipeline.context_builder import build_context
from app.pipeline.generator import generate_reply
from app.pipeline.grounding import verify_grounding
from app.pipeline.guard import evaluate_guardrails
from app.pipeline.decision import determine_decision

class PipelineOrchestrator:
    @staticmethod
    def run(user_message: str, tenant_id: str, context_data: dict = None):
        intent = classify_intent(user_message)
        sentiment = analyze_sentiment(user_message)
        context = build_context(intent, order_data=context_data)
        
        reply = generate_reply(user_message, context)
        confidence = verify_grounding(reply, [context])
        guard = evaluate_guardrails(reply, intent, confidence)
        decision = determine_decision(guard, confidence, sentiment)

        return {
            "decision": decision,
            "suggested_text": reply,
            "confidence": confidence,
            "intent": intent,
            "sentiment": sentiment,
            "sources": ["Store Knowledge Base", "Order Fulfillment Tracker"]
        }
