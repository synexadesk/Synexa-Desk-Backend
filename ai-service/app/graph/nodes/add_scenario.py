from app.graph.state import ReplyState


def add_scenario_node(state: ReplyState) -> dict:
    scenario = state.get("matched_scenario") or {}
    return {"scenario_instruction": scenario.get("instruction", "")}
