def analyze_sentiment(text: str) -> str:
    text_lower = text.lower()
    if any(w in text_lower for w in ["angry", "bad", "terrible", "worst", "hate"]):
        return "negative"
    if any(w in text_lower for w in ["great", "thank", "awesome", "good", "love"]):
        return "positive"
    return "neutral"
