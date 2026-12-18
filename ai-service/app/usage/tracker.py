def calculate_token_cost(tokens_used: int, model: str = "gpt-4o") -> float:
    rate_per_k = 0.005
    return (tokens_used / 1000) * rate_per_k
