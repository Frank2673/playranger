"""Agent 单元测试用的内存游戏会话（无浏览器、确定性）。

行为对齐 ``examples/demo_game``：含 BUG-001（重开不重置 HP），
``fixed=True`` 时模拟已修复版本。
"""
from __future__ import annotations

from typing import Any

from playranger.core.agent.contracts import (
    ActionResult,
    Observation,
    SessionAction,
    state_diff,
)

_SELECTORS: dict[str, list[tuple[str, str]]] = {
    "menu": [("start-btn", "开始游戏")],
    "level1": [("level1-next", "下一关")],
    "level2": [("level2-restart", "重新开始"), ("level2-win", "通关")],
    "win": [("win-restart", "再玩一次")],
}


class FakeDemoSession:
    def __init__(self, fixed: bool = False, fixed_score: bool | None = None) -> None:
        self.fixed = fixed
        self.fixed_score = fixed if fixed_score is None else fixed_score
        self.seed: int | None = None
        self.step = 0
        self.state: dict[str, Any] = {}
        self.reset()

    def reset(self, seed: int | None = None) -> Observation:
        self.seed = seed
        self.step = 0
        self.state = {
            "scene": "menu",
            "hp": 100,
            "score": 0,
            "level": 0,
            "victory": False,
            "win_score_display": None,
        }
        return self.observe()

    def observe(self) -> Observation:
        scene = str(self.state["scene"])
        items = [
            {"id": i, "text": text, "selector": f"#{i}", "visible": True}
            for i, text in _SELECTORS.get(scene, [])
        ]
        return Observation(
            step=self.step,
            state=dict(self.state),
            available_actions=["click", "wait", "set_param"],
            interactables=items,
            scene=scene,
        )

    def act(self, action: SessionAction) -> ActionResult:
        before = dict(self.state)
        self.step += 1
        ok, error = self._apply(action)
        after = self.observe()
        return ActionResult(
            action=action,
            ok=ok,
            state_before=before,
            state_after=after.state,
            changed=state_diff(before, after.state),
            error=error,
            duration_ms=0.0,
            source="fake",
            rejected_by_game=bool(error),
        )

    def info(self) -> dict[str, Any]:
        return {"kind": "fake", "seed": self.seed}

    def close(self) -> None:
        return None

    def _apply(self, action: SessionAction) -> tuple[bool, str | None]:
        if action.action_type == "wait":
            return True, None
        if action.action_type == "set_param":
            param = action.params.get("param")
            if param not in ("hp", "score"):
                return False, f"unknown param: {param}"
            self.state[param] = int(action.params.get("value"))
            return True, None
        if action.action_type == "click":
            target = str(action.target or "").lstrip("#")
            valid = {i for i, _ in _SELECTORS.get(str(self.state["scene"]), [])}
            if target not in valid:
                return False, f"element not found: {action.target}"
            self._click(target)
            return True, None
        return False, f"unknown action type: {action.action_type}"

    def _click(self, target: str) -> None:
        if target == "start-btn":
            self.state.update(scene="level1", hp=100, score=0, level=1)
        elif target == "level1-next":
            self.state.update(scene="level2", level=2,
                              score=int(self.state["score"]) + 100)
        elif target == "level2-restart":
            self.state.update(scene="level1", level=1, score=0)
            if self.fixed:
                self.state["hp"] = 100
        elif target == "level2-win":
            score = int(self.state["score"]) + 200
            self.state.update(
                scene="win",
                victory=True,
                score=score,
                win_score_display=score if self.fixed_score else score - 200,
            )
        elif target == "win-restart":
            self.state.update(scene="menu", hp=100, score=0, level=0, victory=False,
                              win_score_display=None)
