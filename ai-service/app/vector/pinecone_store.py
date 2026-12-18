class PineconeStore:
    def __init__(self, api_key: str, env: str):
        self.api_key = api_key
        self.env = env

    def upsert(self, namespace: str, vectors: list):
        return {"upserted_count": len(vectors)}

    def search(self, namespace: str, query_vector: list, top_k: int = 3):
        return [{"id": "doc_1", "score": 0.95, "content": "Sample store policy"}]
