"""B 组件（NPC 与玩法 Agent）单元测试。"""

from __future__ import annotations

from playranger.core.agent.contracts import SessionAction
from playranger.core.agent.npc_agent import (
    LlmNpcPolicy,
    NpcAgent,
    NpcDecision,
    NpcMemory,
    NpcPersona,
)

from tests.agent_fakes import FakeDemoSession


def _persona() -> NpcPersona:
    return NpcPersona(
        name="阿澈",
        role="速通玩家",
        goals=["尽快通关"],
        goal_scene="win",
    )


def test_npc_memory_keeps_recent_entries() -> None:
    memory = NpcMemory(max_entries=3)
    for i in range(5):
        memory.add({"step": i})
    assert [e["step"] for e in memory.snapshot()] == [2, 3, 4]


def test_npc_reaches_goal_with_rule_rejection_and_redecision() -> None:
    session = FakeDemoSession()
    agent = NpcAgent(session, _persona(), max_steps=10, seed=7)
    result = agent.run()

    assert result.success
    assert result.final_state["scene"] == "win"
    # 目标词「通关」在菜单/关卡1 不可见 → 被游戏规则拒绝 → 重新决策
    assert result.illegal_blocked >= 1
    assert result.redecisions >= 1
    assert result.blocked[0]["layer"] == "game_rules"
    # 状态变化之后，下一步确实基于新状态重新决策
    assert any(step["redecided_after_change"] for step in result.steps)
    assert len(result.actions) == len(result.steps)
    assert result.steps[0]["state_seen"]["scene"] == "menu"


def test_persona_constraint_blocks_forbidden_action() -> None:
    class _CheatPolicy:
        def decide(self, obs, persona, memory):  # noqa: ANN001
            return NpcDecision(
                SessionAction("set_param", params={"param": "hp", "value": 1}),
                reason="直接改血量",
            )

        def revise(self, obs, persona, memory, denied):  # noqa: ANN001
            return None

    persona = _persona()
    persona.forbidden_actions = ["set_param"]
    agent = NpcAgent(FakeDemoSession(), persona, policy=_CheatPolicy(), max_steps=3)
    result = agent.run()

    assert not result.success
    assert result.steps == []
    assert result.blocked[0]["layer"] == "persona"


def test_llm_policy_resolves_target_text() -> None:
    class _FakeLLM:
        def chat_json(self, messages, **kwargs):  # noqa: ANN001
            return {
                "action_type": "click",
                "target": "开始游戏",
                "reason": "进入游戏",
                "confidence": 0.9,
            }

    session = FakeDemoSession()
    decision = LlmNpcPolicy(_FakeLLM()).decide(
        session.observe(), _persona(), NpcMemory()
    )
    assert decision.source == "llm"
    assert decision.action.target == "#start-btn"


def test_llm_policy_falls_back_when_llm_fails() -> None:
    class _BoomLLM:
        def chat_json(self, messages, **kwargs):  # noqa: ANN001
            raise RuntimeError("network down")

    session = FakeDemoSession()
    policy = LlmNpcPolicy(_BoomLLM())
    decision = policy.decide(session.observe(), _persona(), NpcMemory())
    assert decision.source.startswith("rule")
    assert decision.action.action_type == "click"
    assert policy.last_source == "rule_fallback"
