"""统一契约与规则闸门的单元测试。"""

from __future__ import annotations

from playranger.core.agent.contracts import (
    Observation,
    RuleGate,
    SessionAction,
    state_diff,
)
from playranger.core.engines.action_validator import ActionValidator


def _obs(scene: str = "menu", actions: list[str] | None = None) -> Observation:
    return Observation(
        step=1,
        state={"scene": scene, "hp": 100},
        available_actions=actions or ["click", "wait", "set_param"],
        interactables=[
            {"id": "start-btn", "text": "开始游戏", "selector": "#start-btn"},
        ],
        scene=scene,
    )


def test_session_action_roundtrip_and_key() -> None:
    action = SessionAction("click", "#start-btn", {"x": 1, "y": 2}, reason="r")
    restored = SessionAction.from_dict(action.to_dict())
    assert restored == action
    assert action.key == "click|#start-btn|x=1,y=2"


def test_state_diff_reports_both_directions() -> None:
    diff = state_diff({"hp": 50, "scene": "level1"}, {"hp": 100, "scene": "level1"})
    assert diff == {"hp": {"from": 50, "to": 100}}


def test_find_target_by_selector_id_and_text() -> None:
    obs = _obs()
    assert obs.find_target("#start-btn") == "#start-btn"
    assert obs.find_target("start-btn") == "#start-btn"
    assert obs.find_target("开始") == "#start-btn"
    assert obs.find_target("通关") is None


def test_gate_denies_action_type_not_allowed_by_game() -> None:
    gate = RuleGate()
    verdict = gate.check(SessionAction("attack"), _obs(actions=["click", "wait"]))
    assert not verdict.ok
    assert verdict.layer == "game_rules"
    assert gate.denials


def test_gate_denies_unknown_click_target() -> None:
    gate = RuleGate()
    verdict = gate.check(SessionAction("click", "#level2-win"), _obs())
    assert not verdict.ok
    assert verdict.layer == "game_rules"
    assert "#level2-win" in verdict.reason


def test_gate_allows_coordinate_click_and_valid_target() -> None:
    gate = RuleGate()
    assert gate.check(SessionAction("click", "100,200"), _obs()).ok
    assert gate.check(SessionAction("click", "#start-btn"), _obs()).ok
    assert gate.check(SessionAction("wait", params={"ms": 10}), _obs()).ok


def test_gate_uses_semantic_validator() -> None:
    validator = ActionValidator()
    validator.add_precondition(
        "click", lambda state: (state.get("scene") == "level1", "需要先进入关卡")
    )
    gate = RuleGate(validator)
    verdict = gate.check(SessionAction("click", "#start-btn"), _obs())
    assert not verdict.ok
    assert verdict.layer == "precondition"
    assert "需要先进入关卡" in verdict.reason
