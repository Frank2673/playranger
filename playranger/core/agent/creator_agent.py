"""A 组件：游戏创作 Agent。

闭环：读取工程与素材 → 拆解任务 → 调用工具（读/改/跑）→ 运行时校验
→ 依据执行反馈修正 → 再校验。

关键点：修改是否有效不由 LLM 自述决定，而由真实运行结果决定——
``ScenarioVerifier`` 会在打过补丁的工程上跑一遍动作序列并断言状态；
断言失败会作为下一轮的反馈输入。
"""

from __future__ import annotations

import difflib
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Protocol

from playranger.core.agent.contracts import GameSession, SessionAction


# ── 工坊：工程副本与文件工具 ───────────────────────────────


_IGNORE = shutil.ignore_patterns(
    ".git", "__pycache__", ".pytest_cache", "node_modules", "*.pyc"
)


class ProjectWorkspace:
    """在工程副本上工作，原始工程只读。"""

    def __init__(
        self,
        source_root: str | Path,
        *,
        workdir: str | Path | None = None,
        in_place: bool = False,
    ) -> None:
        self.source_root = Path(source_root).resolve()
        if in_place:
            self.root = self.source_root
            self._tmp_root: Path | None = None
        else:
            base = Path(workdir) if workdir else Path(tempfile.mkdtemp(prefix="pr_creator_"))
            base.mkdir(parents=True, exist_ok=True)
            self._tmp_root = base
            self.root = base / "project"
            if self.root.exists():
                shutil.rmtree(self.root)
            shutil.copytree(self.source_root, self.root, ignore=_IGNORE)
        self._original = {rel: self.read(rel) for rel in self.files()}

    # ── 文件工具 ─────────────────────────────────────────

    def files(self) -> list[str]:
        suffixes = {".html", ".js", ".css", ".json", ".md"}
        out = []
        for path in sorted(self.root.rglob("*")):
            if path.is_file() and path.suffix.lower() in suffixes:
                out.append(path.relative_to(self.root).as_posix())
        return out

    def read(self, rel: str) -> str:
        return (self.root / rel).read_text(encoding="utf-8")

    def write(self, rel: str, content: str) -> None:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def find_file(self, needle: str) -> str | None:
        """按内容找文件；源码文件优先于文档，避免命中 BUGS.md 之类的说明。"""
        rels = sorted(
            self.files(),
            key=lambda rel: (not rel.endswith((".html", ".js")), rel),
        )
        for rel in rels:
            if needle in self.read(rel):
                return rel
        return None

    def apply_edits(self, rel: str, edits: list["Edit"]) -> list[dict[str, Any]]:
        """按 ``old`` 精确匹配应用替换；匹配不到或匹配多处都记为失败。"""
        text = self.read(rel)
        results: list[dict[str, Any]] = []
        for edit in edits:
            count = text.count(edit.old)
            if count != 1:
                results.append({
                    "ok": False,
                    "note": edit.note,
                    "reason": f"匹配到 {count} 处（需要恰好 1 处）",
                })
                continue
            text = text.replace(edit.old, edit.new, 1)
            results.append({"ok": True, "note": edit.note, "reason": ""})
        self.write(rel, text)
        return results

    def diff(self, rel: str) -> str:
        before = self._original.get(rel)
        if before is None:
            return ""
        after = self.read(rel)
        if before == after:
            return ""
        return "".join(difflib.unified_diff(
            before.splitlines(keepends=True),
            after.splitlines(keepends=True),
            fromfile=f"a/{rel}",
            tofile=f"b/{rel}",
        ))

    def changed_files(self) -> list[str]:
        return [
            rel for rel in self.files()
            if rel in self._original and self.read(rel) != self._original[rel]
        ]

    def url(self, rel: str = "index.html") -> str:
        return (self.root / rel).resolve().as_uri()

    def close(self) -> None:
        if self._tmp_root is not None and self._tmp_root.exists():
            shutil.rmtree(self._tmp_root, ignore_errors=True)


# ── 可执行校验 ─────────────────────────────────────────────


@dataclass
class ScenarioStep:
    name: str
    action: SessionAction
    expects: dict[str, Any] = field(default_factory=dict)


@dataclass
class VerifyCheck:
    name: str
    ok: bool
    expected: Any
    actual: Any
    detail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "ok": self.ok,
            "expected": self.expected,
            "actual": self.actual,
            "detail": self.detail,
        }


@dataclass
class VerifyResult:
    ok: bool
    checks: list[VerifyCheck] = field(default_factory=list)
    initial_state: dict[str, Any] = field(default_factory=dict)
    final_state: dict[str, Any] = field(default_factory=dict)
    action_sequence: list[dict[str, Any]] = field(default_factory=list)
    seed: int | None = None
    failure_summary: str = ""
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "checks": [c.to_dict() for c in self.checks],
            "initial_state": dict(self.initial_state),
            "final_state": dict(self.final_state),
            "action_sequence": list(self.action_sequence),
            "seed": self.seed,
            "failure_summary": self.failure_summary,
            "error": self.error,
        }


class ScenarioVerifier:
    """在工程副本上跑固定动作序列，用状态断言判定修改是否有效。"""

    def __init__(
        self,
        workspace: ProjectWorkspace,
        steps: list[ScenarioStep],
        *,
        seed: int = 7,
        page: str = "index.html",
        session_factory: Callable[[str], GameSession] | None = None,
        initial_expects: dict[str, Any] | None = None,
    ) -> None:
        self.workspace = workspace
        self.steps = steps
        self.seed = seed
        self.page = page
        self.session_factory = session_factory or _browser_factory
        self.initial_expects = dict(initial_expects or {})

    def run(self) -> VerifyResult:
        session: GameSession | None = None
        checks: list[VerifyCheck] = []
        actions: list[dict[str, Any]] = []
        try:
            session = self.session_factory(self.workspace.url(self.page))
            obs = session.reset(self.seed)
            initial_state = dict(obs.state)
            checks.extend(_compare("初始状态", initial_state, self.initial_expects))
            for step in self.steps:
                actions.append(step.action.to_dict())
                result = session.act(step.action)
                obs = session.observe()
                checks.extend(_compare(step.name, obs.state, step.expects))
                if not result.ok:
                    checks.append(VerifyCheck(
                        name=f"{step.name} 执行",
                        ok=False,
                        expected="ok",
                        actual=result.error or "failed",
                        detail=step.action.key,
                    ))
            final_state = dict(obs.state)
        except Exception as e:
            return VerifyResult(
                ok=False,
                checks=checks,
                action_sequence=actions,
                seed=self.seed,
                failure_summary=f"校验运行异常: {e}",
                error=str(e),
            )
        finally:
            if session is not None:
                session.close()

        failures = [c for c in checks if not c.ok]
        summary = "；".join(
            f"{c.name}: {c.expected}={c.actual}" for c in failures
        ) if failures else ""
        return VerifyResult(
            ok=not failures,
            checks=checks,
            initial_state=initial_state,
            final_state=final_state,
            action_sequence=actions,
            seed=self.seed,
            failure_summary=summary,
        )


def _browser_factory(url: str) -> GameSession:
    from playranger.core.agent.sessions import BrowserSession

    return BrowserSession(url, headless=True)


def _compare(name: str, state: dict[str, Any], expects: dict[str, Any]) -> list[VerifyCheck]:
    out = []
    for key, expected in expects.items():
        actual = state.get(key)
        ok = actual == expected
        out.append(VerifyCheck(
            name=f"{name}.{key}",
            ok=ok,
            expected=expected,
            actual=actual,
            detail="" if ok else f"{key} 期望 {expected}，实际 {actual}",
        ))
    return out


def demo_bug_steps() -> list[ScenarioStep]:
    """demo_game 两条预置缺陷的复现序列。

    BUG-001：重开关卡后 HP 应重置为 100；
    BUG-002：胜利页显示的分数应等于真实得分（300）。
    """
    return [
        ScenarioStep("进入关卡1", SessionAction("click", "#start-btn"),
                     {"scene": "level1", "hp": 100, "level": 1}),
        ScenarioStep("进入关卡2", SessionAction("click", "#level1-next"),
                     {"scene": "level2", "score": 100, "level": 2}),
        ScenarioStep("模拟受伤", SessionAction("set_param", params={"param": "hp", "value": 50}),
                     {"hp": 50}),
        ScenarioStep("重新开始", SessionAction("click", "#level2-restart"),
                     {"scene": "level1", "hp": 100, "score": 0, "level": 1}),
        ScenarioStep("再次进入关卡2", SessionAction("click", "#level1-next"),
                     {"scene": "level2", "score": 100}),
        ScenarioStep("通关并检查胜利页", SessionAction("click", "#level2-win"),
                     {"scene": "win", "score": 300, "win_score_display": 300}),
    ]


# ── 创作策略 ───────────────────────────────────────────────


@dataclass
class Edit:
    old: str
    new: str
    note: str = ""


@dataclass
class CreatorProposal:
    file: str
    edits: list[Edit]
    summary: str = ""
    source: str = "rule"

    def to_dict(self) -> dict[str, Any]:
        return {
            "file": self.file,
            "summary": self.summary,
            "source": self.source,
            "edits": [{"old": e.old, "new": e.new, "note": e.note} for e in self.edits],
        }


class CreatorPolicy(Protocol):
    def propose(
        self,
        task: str,
        workspace: ProjectWorkspace,
        feedback: str,
        round_index: int,
        history: list[dict[str, Any]],
    ) -> CreatorProposal:
        ...


class RuleCreatorPolicy:
    """确定性改码策略：从失败反馈里提取锚点，做最小文本替换。"""

    def propose(
        self,
        task: str,
        workspace: ProjectWorkspace,
        feedback: str,
        round_index: int,
        history: list[dict[str, Any]],
    ) -> CreatorProposal:
        rel = workspace.find_file('"level2-restart"') or "index.html"
        text = workspace.read(rel)
        feedback_l = feedback.lower()

        if "hp" in feedback_l:
            block = _handler_block(text, 'getElementById("level2-restart")')
            if block is not None:
                if not _has_real_assignment(block, "hp"):
                    anchor = "state.score = 0;"
                    if anchor in block:
                        indent = _line_indent(block, anchor)
                        patched = block.replace(
                            anchor,
                            anchor + "\n" + indent + "state.hp = 100;  // 修复：重开关卡时重置 HP",
                            1,
                        )
                        return CreatorProposal(
                            file=rel,
                            edits=[Edit(old=block, new=patched,
                                        note="在 level2-restart 处理器内补 state.hp = 100")],
                            summary="补上重新开始时的 HP 重置",
                            source="rule",
                        )

        if "得分" in feedback or "score" in feedback_l:
            if "(state.score - 200)" in text:
                return CreatorProposal(
                    file=rel,
                    edits=[Edit(
                        old="(state.score - 200)",
                        new="state.score",
                        note="胜利页分数改为直接使用 state.score",
                    )],
                    summary="修正胜利页分数显示",
                    source="rule",
                )

        return CreatorProposal(file=rel, edits=[], summary="没有可应用的确定性补丁", source="rule")


class LlmCreatorPolicy:
    """LLM 改码策略：输出 old/new 精确替换；异常时降级到规则策略。"""

    def __init__(self, llm: Any, fallback: CreatorPolicy | None = None,
                 max_file_chars: int = 60000) -> None:
        self.llm = llm
        self.fallback = fallback or RuleCreatorPolicy()
        self.max_file_chars = max_file_chars
        self.last_source = "llm"

    def propose(
        self,
        task: str,
        workspace: ProjectWorkspace,
        feedback: str,
        round_index: int,
        history: list[dict[str, Any]],
    ) -> CreatorProposal:
        import json

        rel = workspace.find_file('"level2-restart"') or "index.html"
        source = workspace.read(rel)[: self.max_file_chars]
        bug_report = ""
        if "BUGS.md" in workspace.files():
            bug_report = workspace.read("BUGS.md")[:4000]
        prompt = (
            f"任务：{task}\n\n缺陷说明：\n{bug_report}\n\n"
            f"当前文件 {rel}：\n```html\n{source}\n```\n\n"
            f"执行反馈（来自真实运行）：{feedback or '（基线运行尚未失败）'}\n"
            f"已尝试轮次：{json.dumps(history, ensure_ascii=False)[:2000]}\n\n"
            "请给出最小修改，只输出 JSON："
            '{"summary":"一句话","edits":[{"old":"原文精确片段","new":"替换后片段",'
            '"note":"说明"}]}。old 必须在文件中恰好出现一次。'
        )
        try:
            data = self.llm.chat_json(
                [
                    {"role": "system", "content": "你是游戏工程修复器，只输出合法 JSON。"},
                    {"role": "user", "content": prompt},
                ],
                max_tokens=1200,
            )
        except Exception:
            data = None
        edits = []
        if isinstance(data, dict):
            for item in data.get("edits") or []:
                if isinstance(item, dict) and item.get("old") and "new" in item:
                    edits.append(Edit(
                        old=str(item["old"]),
                        new=str(item["new"]),
                        note=str(item.get("note") or ""),
                    ))
        if not edits:
            self.last_source = "rule_fallback"
            return self.fallback.propose(task, workspace, feedback, round_index, history)
        self.last_source = "llm"
        return CreatorProposal(
            file=rel,
            edits=edits,
            summary=str(data.get("summary") or "LLM 补丁"),
            source="llm",
        )


# ── Agent ──────────────────────────────────────────────────


@dataclass
class CreatorRunResult:
    task: str
    success: bool
    rounds: int = 0
    plan: list[dict[str, Any]] = field(default_factory=list)
    baseline: dict[str, Any] = field(default_factory=dict)
    attempts: list[dict[str, Any]] = field(default_factory=list)
    final_verify: dict[str, Any] = field(default_factory=dict)
    changed_files: list[str] = field(default_factory=list)
    diff: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    workspace: str = ""
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "task": self.task,
            "success": self.success,
            "rounds": self.rounds,
            "plan": list(self.plan),
            "baseline": dict(self.baseline),
            "attempts": list(self.attempts),
            "final_verify": dict(self.final_verify),
            "changed_files": list(self.changed_files),
            "diff": self.diff,
            "tool_calls": list(self.tool_calls),
            "workspace": self.workspace,
            "notes": list(self.notes),
        }


class CreatorAgent:
    """A 组件：读工程 → 拆任务 → 调工具 → 运行校验 → 按反馈修正。"""

    def __init__(
        self,
        task: str,
        workspace: ProjectWorkspace,
        verifier: Any,
        policy: CreatorPolicy,
        *,
        max_rounds: int = 3,
    ) -> None:
        self.task = task
        self.workspace = workspace
        self.verifier = verifier
        self.policy = policy
        self.max_rounds = max(1, int(max_rounds))

    def run(self) -> CreatorRunResult:
        tool_calls: list[dict[str, Any]] = []
        plan: list[dict[str, Any]] = [
            {"phase": "inspect", "goal": "读取工程文件与缺陷说明", "status": "done"},
            {"phase": "diagnose", "goal": "跑基线场景，拿到真实失败反馈", "status": "running"},
            {"phase": "patch", "goal": "按反馈生成最小补丁并应用", "status": "pending"},
            {"phase": "verify", "goal": "在打过补丁的工程上重跑断言", "status": "pending"},
        ]

        files = self.workspace.files()
        tool_calls.append({"tool": "list_files", "args": {},
                           "result": f"{len(files)} 个文件: {files}"})
        rel = self.workspace.find_file('"level2-restart"') or "index.html"
        source = self.workspace.read(rel)
        tool_calls.append({"tool": "read_file", "args": {"path": rel},
                           "result": f"{len(source)} 字符"})
        bug_report = ""
        if "BUGS.md" in files:
            bug_report = self.workspace.read("BUGS.md")
            tool_calls.append({"tool": "read_file", "args": {"path": "BUGS.md"},
                               "result": f"{len(bug_report)} 字符"})

        # 基线运行：修改前先跑一遍，把真实失败作为反馈
        baseline = self.verifier.run()
        tool_calls.append({"tool": "run_playtest", "args": {"phase": "baseline"},
                           "result": baseline.failure_summary or ("通过" if baseline.ok else "失败")})
        feedback = baseline.failure_summary
        plan[1]["status"] = "done"
        plan[1]["feedback"] = feedback or "基线通过"
        notes: list[str] = []
        if baseline.ok:
            notes.append("基线运行已通过，无需修改")

        attempts: list[dict[str, Any]] = []
        final = baseline
        success = baseline.ok
        rounds = 0

        for round_index in range(1, self.max_rounds + 1):
            if success:
                break
            plan[2]["status"] = "running"
            proposal = self.policy.propose(
                self.task, self.workspace, feedback, round_index,
                [a.get("proposal", {}) for a in attempts],
            )
            rounds = round_index
            if not proposal.edits:
                plan[2]["status"] = "blocked"
                notes.append(f"第 {round_index} 轮策略没有产出补丁：{proposal.summary}")
                attempts.append({
                    "round": round_index,
                    "feedback_in": feedback,
                    "proposal": proposal.to_dict(),
                    "applied": [],
                    "verify": None,
                })
                break
            applied = self.workspace.apply_edits(proposal.file, proposal.edits)
            plan[2]["status"] = "done"
            plan[2]["rounds"] = round_index
            plan[3]["status"] = "running"
            tool_calls.append({
                "tool": "apply_edits",
                "args": {"path": proposal.file, "edits": len(proposal.edits)},
                "result": f"成功 {sum(1 for a in applied if a['ok'])}/{len(applied)}",
            })
            verify = self.verifier.run()
            tool_calls.append({"tool": "run_playtest", "args": {"phase": f"round{round_index}"},
                               "result": "通过" if verify.ok else verify.failure_summary})
            attempts.append({
                "round": round_index,
                "feedback_in": feedback,
                "proposal": proposal.to_dict(),
                "applied": applied,
                "verify": verify.to_dict(),
            })
            final = verify
            plan[3]["status"] = "done" if verify.ok else "failed"
            plan[3]["failure"] = verify.failure_summary
            if verify.ok:
                success = True
                break
            feedback = verify.failure_summary or "校验仍然失败"
            notes.append(f"第 {round_index} 轮校验失败，反馈进入下一轮：{feedback}")

        changed = self.workspace.changed_files()
        diff = "\n".join(self.workspace.diff(rel) for rel in changed)
        return CreatorRunResult(
            task=self.task,
            success=success,
            rounds=rounds,
            plan=plan,
            baseline=baseline.to_dict(),
            attempts=attempts,
            final_verify=final.to_dict(),
            changed_files=changed,
            diff=diff,
            tool_calls=tool_calls,
            workspace=str(self.workspace.root),
            notes=notes,
        )


def _handler_block(text: str, marker: str) -> str | None:
    """提取 ``marker`` 之后第一个花括号平衡的代码块（含外层花括号）。"""
    idx = text.find(marker)
    if idx < 0:
        return None
    start = text.find("{", idx)
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return None


def _has_real_assignment(block: str, field: str) -> bool:
    """代码块里是否存在真实赋值（``// state.hp = 100`` 这类注释不算）。"""
    import re

    pattern = rf"(?m)^[ \t]*state\.{field}\s*="
    return re.search(pattern, block) is not None


def _line_indent(text: str, anchor: str) -> str:
    pos = text.find(anchor)
    if pos < 0:
        return ""
    line_start = text.rfind("\n", 0, pos) + 1
    return text[line_start:pos]
