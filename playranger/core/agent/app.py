"""统一 Agent 门面：把 A / B / C 三个能力组件挂到同一运行时。

- A 创作：``CreatorAgent`` —— 读工程、改代码、跑校验、按执行反馈修正；
- B 玩法：``NpcAgent`` —— 角色设定 + 记忆 + 规则闸门 + 状态变化后重决策；
- C 测试：``TesterAgent`` —— 读状态、规划并执行、发现并复现缺陷。

三者共用 ``GameSession`` / ``SessionAction`` / ``RuleGate`` 契约，
所以新增平台只需要实现一个会话适配器，三个组件同时可用。
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import Any, Callable

from playranger.core.agent.contracts import GameSession, RuleGate
from playranger.core.agent.creator_agent import (
    CreatorAgent,
    CreatorPolicy,
    LlmCreatorPolicy,
    ProjectWorkspace,
    RuleCreatorPolicy,
    ScenarioVerifier,
    demo_bug_steps,
)
from playranger.core.agent.npc_agent import (
    LlmNpcPolicy,
    NpcAgent,
    NpcPersona,
    NpcPolicy,
    RuleNpcPolicy,
)
from playranger.core.agent.sessions import BrowserSession
from playranger.core.agent.tester_agent import (
    TestScenario,
    TesterAgent,
    demo_bug_scenario,
)


@dataclass
class AgentCapabilities:
    """三个组件的可用状态，便于评审与 doctor 检查。"""

    llm_available: bool
    components: dict[str, dict[str, Any]] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {"llm_available": self.llm_available, "components": self.components}


def default_persona() -> NpcPersona:
    """演示用 NPC：速通玩家，但不允许用调试参数作弊。"""
    return NpcPersona(
        name="阿澈",
        role="速通玩家",
        goals=["尽快通关", "保持 HP 高于 0"],
        traits=["果断", "先推进再补状态"],
        constraints=["不使用调试参数修改游戏状态"],
        forbidden_actions=["set_param"],
        goal_scene="win",
    )


class PlayRangerAgent:
    """一个 Agent，三种能力。"""

    def __init__(
        self,
        output_dir: str = "output/agent",
        *,
        policy: str = "auto",
        llm: Any = None,
        headless: bool = True,
        session_factory: Callable[[str], GameSession] | None = None,
    ) -> None:
        self.output_dir = output_dir
        self.policy = policy
        self.headless = headless
        self._llm = llm
        self._llm_checked = llm is not None
        self.session_factory = session_factory or self._browser_session

    # ── 依赖装配 ─────────────────────────────────────────

    def _browser_session(self, url: str) -> GameSession:
        return BrowserSession(url, headless=self.headless)

    def resolve_llm(self) -> Any:
        """返回可用的 LLM；``policy='rule'`` 或没有真实密钥时返回 None。"""
        if self.policy == "rule":
            return None
        if self._llm_checked:
            return self._llm
        self._llm_checked = True
        try:
            from playranger.core.brain.brain_factory import MockLLMClient, create_brain

            planner = create_brain()
            llm = getattr(planner, "llm", None)
            if llm is None or isinstance(llm, MockLLMClient):
                self._llm = None
            else:
                self._llm = llm
        except Exception:
            self._llm = None
        return self._llm

    def capabilities(self) -> AgentCapabilities:
        llm = self.resolve_llm()
        return AgentCapabilities(
            llm_available=llm is not None,
            components={
                "A_creator": {
                    "agent": "CreatorAgent",
                    "tools": ["list_files", "read_file", "apply_edits", "run_playtest"],
                    "policy": "llm" if llm is not None else "rule",
                },
                "B_npc": {
                    "agent": "NpcAgent",
                    "features": ["persona", "memory", "rule_gate", "redecide_on_change"],
                    "policy": "llm" if llm is not None else "rule",
                },
                "C_tester": {
                    "agent": "TesterAgent",
                    "features": ["structured_state", "structured_action", "defect_bundle",
                                 "reproduction"],
                    "policy": "scripted+state_resolved",
                },
            },
        )

    # ── B：玩法 ──────────────────────────────────────────

    def run_play(
        self,
        url: str,
        *,
        persona: NpcPersona | None = None,
        max_steps: int = 20,
        seed: int | None = 7,
        policy: str | None = None,
    ) -> Any:
        session = self.session_factory(url)
        gate = RuleGate()
        choice = policy or self.policy
        llm = None if choice == "rule" else self.resolve_llm()
        npc_policy: NpcPolicy = LlmNpcPolicy(llm) if llm is not None else RuleNpcPolicy()
        try:
            agent = NpcAgent(
                session,
                persona or default_persona(),
                gate=gate,
                policy=npc_policy,
                max_steps=max_steps,
                reset_on_start=True,
                seed=seed,
            )
            result = agent.run()
        finally:
            session.close()
        return result

    # ── C：测试 ──────────────────────────────────────────

    def run_test(
        self,
        url: str,
        *,
        scenario: TestScenario | None = None,
        bug_id: str = "DEMO-001",
        title: str = "重新开始关卡时 HP 未重置",
    ) -> Any:
        scenario = scenario or demo_bug_scenario()
        agent = TesterAgent(
            lambda: self.session_factory(url),
            bug_id=bug_id,
            title=title,
        )
        return agent.run(scenario)

    # ── A：创作 ──────────────────────────────────────────

    def run_create(
        self,
        project_root: str,
        *,
        task: str = "修复缺陷：重新开始关卡时角色 HP 没有被重置",
        max_rounds: int = 3,
        seed: int = 7,
        policy: str | None = None,
        keep_workspace: bool = False,
    ) -> Any:
        workspace = ProjectWorkspace(project_root)
        verifier = ScenarioVerifier(
            workspace, demo_bug_steps(), seed=seed,
            session_factory=self.session_factory,
        )
        choice = policy or self.policy
        llm = None if choice == "rule" else self.resolve_llm()
        creator_policy: CreatorPolicy = (
            LlmCreatorPolicy(llm) if llm is not None else RuleCreatorPolicy()
        )
        try:
            agent = CreatorAgent(
                task, workspace, verifier, creator_policy, max_rounds=max_rounds,
            )
            result = agent.run()
        finally:
            workspace_path = str(getattr(workspace, "root", ""))
            if not keep_workspace:
                workspace.close()
        result.workspace = workspace_path
        return result

    # ── 产物 ─────────────────────────────────────────────

    def save(self, result: Any, name: str) -> str:
        os.makedirs(self.output_dir, exist_ok=True)
        path = os.path.join(self.output_dir, f"{name}.json")
        data = result.to_dict() if hasattr(result, "to_dict") else result
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        return path
