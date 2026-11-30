"""C 组件：自动试玩与测试 Agent（确定性场景版）。

与 LLM 探索式的 ``ReActLoop`` 互补：这里跑的是可复现的场景脚本，
每一步都「先读状态 → 再把目标文本解析成当前真实可交互元素 → 执行 → 断言」，
因此同一份场景 + 同一种子可以稳定复现。

发现缺陷后输出：初始状态、随机种子、完整动作序列、失败断言、观测到的实际状态；
并在全新会话里重放动作序列，统计复现率。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from playranger.core.agent.contracts import (
    GameSession,
    Observation,
    SessionAction,
    state_diff,
)


@dataclass
class TestStep:
    """一步测试：动作可由目标文本在运行时解析，断言按状态字段比较。"""

    name: str
    action: SessionAction | None = None
    target_hint: str | None = None
    expects: dict[str, Any] = field(default_factory=dict)
    note: str = ""

    def resolve(self, obs: Observation) -> SessionAction:
        if self.target_hint:
            selector = obs.find_target(self.target_hint)
            return SessionAction(
                "click",
                target=selector or self.target_hint,
                reason=f"按目标文本「{self.target_hint}」解析",
            )
        if self.action is not None:
            return self.action
        return SessionAction("wait", params={"ms": 100}, reason="空步骤")


@dataclass
class TestScenario:
    name: str
    goal: str
    steps: list[TestStep]
    seed: int = 7
    reproduce_runs: int = 3


@dataclass
class TesterRunResult:
    scenario: str
    goal: str
    success: bool
    defect: dict[str, Any] | None = None
    trace: list[dict[str, Any]] = field(default_factory=list)
    initial_state: dict[str, Any] = field(default_factory=dict)
    final_state: dict[str, Any] = field(default_factory=dict)
    action_sequence: list[dict[str, Any]] = field(default_factory=list)
    reproduction: dict[str, Any] = field(default_factory=dict)
    seed: int | None = None
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "scenario": self.scenario,
            "goal": self.goal,
            "success": self.success,
            "defect": self.defect,
            "trace": list(self.trace),
            "initial_state": dict(self.initial_state),
            "final_state": dict(self.final_state),
            "action_sequence": list(self.action_sequence),
            "reproduction": dict(self.reproduction),
            "seed": self.seed,
            "notes": list(self.notes),
        }


class TesterAgent:
    """C 组件：读状态 → 规划动作 → 执行 → 断言 → 复现。"""

    __test__ = False  # 避免被 pytest 误收集（类名以 Test 开头）

    def __init__(
        self,
        session_factory: Callable[[], GameSession],
        *,
        bug_id: str = "AUTO-001",
        title: str = "自动试玩发现的缺陷",
    ) -> None:
        self.session_factory = session_factory
        self.bug_id = bug_id
        self.title = title

    def run(self, scenario: TestScenario) -> TesterRunResult:
        trace: list[dict[str, Any]] = []
        actions: list[dict[str, Any]] = []
        mismatches: list[dict[str, Any]] = []
        session = self.session_factory()
        try:
            obs = session.reset(scenario.seed)
            initial_state = dict(obs.state)
            for index, step in enumerate(scenario.steps, start=1):
                before = dict(obs.state)
                action = step.resolve(obs)
                result = session.act(action)
                obs = session.observe()
                after = dict(obs.state)
                changed = result.changed or state_diff(before, after)
                checks = [
                    {
                        "field": key,
                        "expected": expected,
                        "actual": after.get(key),
                        "ok": after.get(key) == expected,
                    }
                    for key, expected in step.expects.items()
                ]
                failed = [c for c in checks if not c["ok"]]
                for item in failed:
                    mismatches.append({
                        "step": index,
                        "step_name": step.name,
                        "field": item["field"],
                        "expected": item["expected"],
                        "actual": item["actual"],
                    })
                actions.append(action.to_dict())
                trace.append({
                    "step": index,
                    "name": step.name,
                    "action": action.to_dict(),
                    "state_seen": before,
                    "state_after": after,
                    "changed": changed,
                    "ok": result.ok,
                    "error": result.error,
                    "checks": checks,
                })
                if not result.ok:
                    break
            final_state = dict(obs.state)
        finally:
            session.close()

        defect = None
        reproduction: dict[str, Any] = {}
        if mismatches:
            first = mismatches[0]
            assertion = {
                "type": "state_equals",
                "field": first["field"],
                "expected": first["expected"],
                "actual": first["actual"],
                "at_step": first["step"],
            }
            reproduction = self._reproduce(scenario, actions, assertion)
            defect = {
                "bug_id": self.bug_id,
                "title": self.title,
                "scenario": scenario.name,
                "seed": scenario.seed,
                "assertion": assertion,
                "mismatches": mismatches,
                "initial_state": initial_state,
                "final_state": final_state,
                "action_sequence": actions,
                "reproduction": reproduction,
                "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }

        return TesterRunResult(
            scenario=scenario.name,
            goal=scenario.goal,
            success=bool(defect and reproduction.get("reproduced", 0) > 0),
            defect=defect,
            trace=trace,
            initial_state=initial_state,
            final_state=final_state,
            action_sequence=actions,
            reproduction=reproduction,
            seed=scenario.seed,
            notes=[] if defect else ["场景全部断言通过，未发现缺陷"],
        )

    def _reproduce(
        self,
        scenario: TestScenario,
        actions: list[dict[str, Any]],
        assertion: dict[str, Any],
    ) -> dict[str, Any]:
        at_step = int(assertion.get("at_step") or len(actions))
        reproduced = 0
        runs: list[dict[str, Any]] = []
        for _ in range(max(1, scenario.reproduce_runs)):
            session = self.session_factory()
            try:
                session.reset(scenario.seed)
                for action in actions[:at_step]:
                    session.act(SessionAction.from_dict(action))
                state = session.observe().state
            finally:
                session.close()
            ok = state.get(assertion["field"]) != assertion["expected"]
            reproduced += 1 if ok else 0
            runs.append({
                "observed": state.get(assertion["field"]),
                "expected": assertion["expected"],
                "reproduced": ok,
            })
        return {
            "runs": len(runs),
            "reproduced": reproduced,
            "rate": round(reproduced / len(runs), 3) if runs else 0.0,
            "details": runs,
        }


def demo_bug_scenario(seed: int = 7, reproduce_runs: int = 3) -> TestScenario:
    """demo_game BUG-001：重新开始后 HP 应重置为 100，实际保持 50。"""
    return TestScenario(
        name="demo-game-bug-001",
        goal="验证重新开始关卡时角色状态被完整重置",
        seed=seed,
        reproduce_runs=reproduce_runs,
        steps=[
            TestStep("进入关卡1", target_hint="开始游戏",
                     expects={"scene": "level1", "hp": 100}),
            TestStep("进入关卡2", target_hint="下一关",
                     expects={"scene": "level2", "score": 100}),
            TestStep("模拟受伤",
                     action=SessionAction("set_param", params={"param": "hp", "value": 50}),
                     expects={"hp": 50}),
            TestStep("重新开始", target_hint="重新开始",
                     expects={"scene": "level1", "hp": 100, "score": 0},
                     note="预置缺陷：HP 未随重新开始重置"),
        ],
    )
