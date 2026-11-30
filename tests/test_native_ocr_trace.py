"""native_runner 的 OCR 落 trace + react_loop 复现断言接入测试。

不依赖真实窗口/浏览器：用假适配器与纯字典构造。
"""

from __future__ import annotations

import json
import os

import pytest

from playranger.core.agent.react_loop import ReActLoop
from playranger.core.security.authorization import Authorization
from playranger.platform import native_runner


def _authorization() -> Authorization:
    return Authorization.from_mapping(
        {
            "basis": "fixture",
            "evidence": "tests/fixtures/owned-game",
            "targets": ["windows:pid:4321"],
            "allow_actions": ["tap"],
        }
    )


class FakeAdapter:
    """模拟 WindowsAdapter 的 get_state 输出（含 OCR 字段）。"""

    name = "windows"
    platform_id = "windows"
    authorization_target = "windows:pid:4321"

    def __init__(self) -> None:
        self.step = 0

    def capabilities(self) -> dict:
        return {"available": True, "adapter": "windows"}

    def get_state(self) -> dict:
        self.step += 1
        return {
            "scene": "menu" if self.step == 1 else "combat",
            "scene_confidence": 0.99,
            "scene_source": "template",
            "frame_sig": f"sig{self.step}",
            "frame_changed": True,
            "client_rect": [0, 0, 100, 100],
            "ui_tree_summary": {"ui_tree_available": False},
            "node_count": 0,
            "anomaly": None,
            "loop": {"loop_score": 0.0, "level": "ok"},
            "ocr": {
                "texts": [{"text": "开始游戏", "score": 0.98, "box": []}],
                "elapsed_ms": 420,
                "cached": False,
                "skipped": "",
                "plain_text": "开始游戏",
            },
            "ocr_text": "开始游戏",
            "available_actions": ["tap"],
            "_screenshot_png": None,
        }

    def execute(self, action: str, params: dict | None = None) -> dict:
        return {"ok": True, "error": None, "state": None, "duration_ms": 1, "command": None}


def test_trace_and_summary_include_ocr(monkeypatch, tmp_path) -> None:
    fake = FakeAdapter()
    monkeypatch.setattr(native_runner, "get_adapter", lambda *a, **k: fake)
    monkeypatch.setattr(native_runner, "datetime", native_runner.datetime)

    summary = native_runner.run_native_smoke(
        "windows", steps=2, interval_ms=0, output=str(tmp_path), ocr=True,
        authorization=_authorization(),
    )
    assert summary["ok"] is True
    assert summary["ocr_frames"] == 2
    assert summary["ocr_texts"] == ["开始游戏", "开始游戏"]
    assert summary["scenes_seen"] == ["combat", "menu"]

    trace_path = os.path.join(summary["run_dir"], "trace.jsonl")
    records = [json.loads(line) for line in open(trace_path, encoding="utf-8") if line.strip()]
    frame_records = [r for r in records if "step" in r and "frame_sig" in r]
    assert len(frame_records) == 2
    first = frame_records[0]
    assert first["ocr_text"] == "开始游戏"
    assert first["ocr_elapsed_ms"] == 420
    assert first["scene_confidence"] == 0.99
    assert first["scene"] == "menu"
    assert first["loop_level"] == "ok"

    md = open(os.path.join(summary["run_dir"], "summary.md"), encoding="utf-8").read()
    assert "OCR 文本帧: 2" in md
    assert "开始游戏" in md


def test_assertion_prefers_ocr_text_over_scene() -> None:
    assertion = ReActLoop._build_assertion_from_state_diff(
        {"ocr_text": "菜单", "scene": "menu"},
        {"ocr_text": "开始游戏 继续", "scene": "combat"},
    )
    assert assertion["type"] == "text_contains"
    assert assertion["field"] == "ocr_text"
    assert assertion["value"] == "开始游戏"  # 取最长 token


def test_assertion_hp_takes_precedence() -> None:
    assertion = ReActLoop._build_assertion_from_state_diff(
        {"hp": 100, "ocr_text": "满血"},
        {"hp": 30, "ocr_text": "残血"},
    )
    assert assertion == {"type": "state_equals", "field": "hp", "value": 30}


def test_assertion_falls_back_when_no_ocr_text() -> None:
    assertion = ReActLoop._build_assertion_from_state_diff(
        {"scene": "menu", "ocr_text": ""},
        {"scene": "combat", "ocr_text": ""},
    )
    assert assertion == {"type": "state_equals", "field": "scene", "value": "combat"}


def test_pid_tree_includes_self() -> None:
    """pid 过滤的基础：进程树至少包含自身。"""
    import os

    from playranger.core.engines.adapters.windows import _pid_tree

    assert os.getpid() in _pid_tree(os.getpid())


def test_adapter_accepts_pid() -> None:
    """WindowsAdapter 必须接受 pid（多开同名窗口时用于精确定位）。"""
    from playranger.core.engines.adapters.windows import WindowsAdapter

    ad = WindowsAdapter(title="whatever", pid=4321, authorization=_authorization())
    assert ad.pid == 4321
    with pytest.raises(ValueError, match="pid"):
        WindowsAdapter(title="whatever", pid="not-a-number", authorization=_authorization())
