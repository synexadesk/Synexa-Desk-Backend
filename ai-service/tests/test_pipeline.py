from app.pipeline.orchestrator import PipelineOrchestrator

def test_pipeline_orchestrator():
    res = PipelineOrchestrator.run("Where is my package?", "tenant_1")
    assert res["intent"] == "order_tracking"
    assert "suggested_text" in res
