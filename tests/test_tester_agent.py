"""C 组件（自动试玩与测试 Agent）单元测试。"""

from __future__ import annotations

from playranger.core.agent.tester_agent import TesterAgent, demo_bug_scenario

from tests.agent_fakes import FakeDemoSession


def test_tester_finds_defect_with_seed_and_full_sequence() -> None:
    agent = TesterAgent(
        lambda: FakeDemoSession(fixed=False),
        bug_id="BUG-001",
        title="重新开始关卡时 HP 未重置",
    )
    result = agent.run(demo_bug_scenario(seed=11, reproduce_runs=3))

    assert result.success is True
    assert result.seed == 11
    assert result.initial_state["scene"] == "menu"
    assert len(result.action_sequence) == 4
    assert result.defect is not None
    assertion = result.defect["assertion"]
    assert assertion["field"] == "hp"
    assert assertion["expected"] == 100
    assert assertion["actual"] == 50
    assert result.reproduction["reproduced"] == 3
    assert result.reproduction["rate"] == 1.0
    assert result.defect["action_sequence"] == result.action_sequence


def test_tester_reports_no_defect_when_all_assertions_pass() -> None:
    agent = TesterAgent(lambda: FakeDemoSession(fixed=True), bug_id="BUG-001")
    result = agent.run(demo_bug_scenario(seed=11, reproduce_runs=2))

    assert result.success is False
    assert result.defect is None
    assert result.reproduction == {}
    assert result.notes
