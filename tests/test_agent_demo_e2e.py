"""A/B/C 三组件在真实浏览器 + demo_game 上的端到端测试。

需要本机 Chromium（``PLAYWRIGHT_CHROMIUM_PATH``），未配置时整体跳过。
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

pytest.importorskip("playwright.sync_api")

from playranger.core.agent.creator_agent import (  # noqa: E402
    CreatorAgent,
    ProjectWorkspace,
    RuleCreatorPolicy,
    ScenarioVerifier,
    demo_bug_steps,
)
from playranger.core.agent.npc_agent import NpcAgent, NpcPersona  # noqa: E402
from playranger.core.agent.sessions import BrowserSession  # noqa: E402
from playranger.core.agent.tester_agent import (  # noqa: E402
    TesterAgent,
    demo_bug_scenario,
)

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "examples" / "demo_game"
URL = (DEMO / "index.html").as_uri()
EDGE = os.environ.get("PLAYWRIGHT_CHROMIUM_PATH", "")
pytestmark = pytest.mark.skipif(
    not EDGE or not Path(EDGE).exists(), reason="未配置本机浏览器"
)


def _fixture_authorization(url: str) -> dict:
    return {
        "basis": "fixture",
        "evidence": "examples/demo_game/index.html",
        "targets": [url],
        "allow_actions": ["click", "wait", "set_param", "sdk_reset", "sdk_set_seed"],
        "allow_reset": True,
        "allow_page_instrumentation": True,
    }


def test_c_tester_detects_and_reproduces_preset_bug() -> None:
    agent = TesterAgent(
        lambda: BrowserSession(URL, headless=True, authorization=_fixture_authorization(URL)),
        bug_id="BUG-001",
        title="重新开始关卡时 HP 未重置",
    )
    result = agent.run(demo_bug_scenario(seed=11, reproduce_runs=2))

    assert result.success is True
    assert result.defect is not None
    assert result.defect["assertion"]["field"] == "hp"
    assert result.defect["assertion"]["expected"] == 100
    assert result.defect["assertion"]["actual"] == 50
    assert result.reproduction["reproduced"] == 2
    assert len(result.action_sequence) == 4
    assert result.initial_state["scene"] == "menu"


def test_b_npc_plays_and_redecides_after_rule_rejection() -> None:
    session = BrowserSession(URL, headless=True, authorization=_fixture_authorization(URL))
    try:
        persona = NpcPersona(
            name="阿澈",
            role="速通玩家",
            goals=["尽快通关"],
            goal_scene="win",
        )
        result = NpcAgent(session, persona, max_steps=10, seed=7).run()
    finally:
        session.close()

    assert result.success is True
    assert result.final_state["scene"] == "win"
    assert result.blocked and result.blocked[0]["layer"] == "game_rules"
    assert result.redecisions >= 1
    assert any(step["redecided_after_change"] for step in result.steps)


def test_a_creator_fixes_bug_and_verifies_in_browser(tmp_path: Path) -> None:
    workspace = ProjectWorkspace(DEMO, workdir=tmp_path)
    try:
        verifier = ScenarioVerifier(
            workspace,
            demo_bug_steps(),
            seed=7,
            session_factory=lambda url: BrowserSession(
                url, headless=True, authorization=_fixture_authorization(url),
            ),
        )
        result = CreatorAgent(
            "修复 BUG-001：重新开始关卡时 HP 未重置",
            workspace,
            verifier,
            RuleCreatorPolicy(),
        ).run()

        assert result.baseline["ok"] is False
        assert result.success is True
        assert result.rounds == 2
        assert "state.hp = 100" in result.diff
        assert result.final_verify["ok"] is True
    finally:
        workspace.close()
