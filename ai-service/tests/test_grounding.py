from app.pipeline.grounding import verify_grounding

def test_grounding():
    score = verify_grounding("Reply text", ["Context text"])
    assert score >= 0.9
