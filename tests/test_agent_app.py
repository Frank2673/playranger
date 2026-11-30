"""统一 Agent 门面（A/B/C 三组件）测试。"""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import url2pathname

from playranger.core.agent.app import PlayRangerAgent, default_persona

from tests.agent_fakes import FakeDemoSession

DEMO = Path(__file__).resolve().parents[1] / "examples" / "demo_game"


def _factory(url: str) -> FakeDemoSession:
    """按被访问的文件内容决定两条缺陷是否已修复（供 create 的校验使用）。"""
    path = Path(url2pathname(urlparse(url).path))
    if not path.exists():
        path = DEMO / "index.html"
    text = path.read_text(encoding="utf-8")
    return FakeDemoSession(
        fixed="修复：重开关卡时重置 HP" in text,
        fixed_score="(state.score - 200)" not in text,
    )


def test_capabilities_lists_three_components() -> None:
    agent = PlayRangerAgent(policy="rule", session_factory=_factory)
    caps = agent.capabilities().to_dict()
    assert set(caps["components"]) == {"A_creator", "B_npc", "C_tester"}
    assert caps["llm_available"] is False


def test_run_play_and_run_test_and_save(tmp_path: Path) -> None:
    agent = PlayRangerAgent(
        output_dir=str(tmp_path), policy="rule", session_factory=_factory,
    )
    play = agent.run_play((DEMO / "index.html").as_uri(), persona=default_persona(), max_steps=10)
    assert play.success
    assert play.final_state["scene"] == "win"

    test = agent.run_test((DEMO / "index.html").as_uri())
    assert test.defect is not None
    assert test.reproduction["reproduced"] >= 1

    path = agent.save(play, "play")
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    assert data["persona"]["name"] == "阿澈"


def test_run_create_uses_execution_feedback(tmp_path: Path) -> None:
    agent = PlayRangerAgent(
        output_dir=str(tmp_path), policy="rule", session_factory=_factory,
    )
    result = agent.run_create(str(DEMO), max_rounds=3)
    assert result.baseline["ok"] is False
    assert result.success is True
    assert result.rounds == 2
    assert "state.hp = 100" in result.diff
    assert result.workspace
