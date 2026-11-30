"""A 组件（游戏创作 Agent）单元测试。"""

from __future__ import annotations

from pathlib import Path

from playranger.core.agent.creator_agent import (
    CreatorAgent,
    CreatorProposal,
    Edit,
    ProjectWorkspace,
    RuleCreatorPolicy,
    ScenarioVerifier,
    demo_bug_steps,
)

from tests.agent_fakes import FakeDemoSession

DEMO = Path(__file__).resolve().parents[1] / "examples" / "demo_game"


def _flags(ws: ProjectWorkspace) -> tuple[bool, bool]:
    """（HP 已修, 胜利页分数已修）。"""
    text = ws.read("index.html")
    return ("修复：重开关卡时重置 HP" in text, "(state.score - 200)" not in text)


def test_workspace_edits_copy_not_source() -> None:
    original = (DEMO / "index.html").read_text(encoding="utf-8")
    ws = ProjectWorkspace(DEMO)
    try:
        ws.write("index.html", original + "\n<!-- changed -->")
        assert (DEMO / "index.html").read_text(encoding="utf-8") == original
        assert ws.changed_files() == ["index.html"]
    finally:
        ws.close()


def test_apply_edits_rejects_ambiguous_anchor() -> None:
    ws = ProjectWorkspace(DEMO)
    try:
        applied = ws.apply_edits(
            "index.html", [Edit(old="state.hp = 100;", new="state.hp = 1;")]
        )
        assert applied[0]["ok"] is False
        assert "需要恰好 1 处" in applied[0]["reason"]
    finally:
        ws.close()


def test_creator_fixes_bug_from_baseline_feedback() -> None:
    ws = ProjectWorkspace(DEMO)
    try:
        verifier = ScenarioVerifier(
            ws, demo_bug_steps(), seed=7,
            session_factory=lambda url: FakeDemoSession(
                *(_flags(ws))
            ),
        )
        result = CreatorAgent(
            "修复 BUG-001：重新开始关卡时 HP 未重置",
            ws, verifier, RuleCreatorPolicy(),
        ).run()

        assert result.baseline["ok"] is False
        assert "hp" in result.baseline["failure_summary"]
        assert result.success is True
        assert result.rounds == 2
        assert result.final_verify["ok"] is True
        assert "state.hp = 100" in result.diff
        assert result.changed_files == ["index.html"]
        tools = [t["tool"] for t in result.tool_calls]
        assert tools.count("run_playtest") >= 3
        assert any(t["tool"] == "apply_edits" for t in result.tool_calls)
    finally:
        ws.close()


def test_creator_revises_after_failed_round() -> None:
    class _FirstAttemptNoise:
        """第一轮只改注释（模拟无效修改），失败反馈进入第二轮。"""

        def __init__(self) -> None:
            self.calls = 0

        def propose(self, task, workspace, feedback, round_index, history):  # noqa: ANN001
            self.calls += 1
            if self.calls == 1:
                return CreatorProposal(
                    file="index.html",
                    edits=[Edit(
                        old="// === 场景切换 ===",
                        new="// === 场景切换（第 1 次尝试） ===",
                        note="无效修改",
                    )],
                    summary="先改一处注释",
                )
            return RuleCreatorPolicy().propose(
                task, workspace, feedback, round_index, history
            )

    ws = ProjectWorkspace(DEMO)
    try:
        verifier = ScenarioVerifier(
            ws, demo_bug_steps(), seed=7,
            session_factory=lambda url: FakeDemoSession(
                *(_flags(ws))
            ),
        )
        result = CreatorAgent(
            "修复 BUG-001", ws, verifier, _FirstAttemptNoise(), max_rounds=4,
        ).run()

        assert result.success is True
        assert result.rounds == 3
        assert len(result.attempts) == 3
        assert result.attempts[0]["verify"]["ok"] is False
        assert result.attempts[2]["verify"]["ok"] is True
        assert any("第 1 轮校验失败" in note for note in result.notes)
    finally:
        ws.close()
