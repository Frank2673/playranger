"""SDK 授权契约：显式授权、原样转发、启动前拒绝。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from playranger.core.security.authorization import Authorization, AuthorizationError
from playranger.sdk.client import PlayRangerClient
from playranger.sdk.embedded import PlayRanger

TARGET = "file:///owned-fixture/game.html"


def _auth(**overrides):
    payload = {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [TARGET],
        "allow_actions": ["click", "wait", "sdk_reset", "sdk_set_seed"],
        "allow_reset": True,
        "allow_page_instrumentation": True,
    }
    payload.update(overrides)
    return payload


def _unexpected(*args, **kwargs):
    pytest.fail(f"授权校验前不得创建执行器: {args!r} {kwargs!r}")


def test_remote_start_test_requires_authorization_argument(monkeypatch):
    client = PlayRangerClient()
    monkeypatch.setattr(client, "_post", lambda *a, **k: {
        "test_id": "t1", "status": "pending", "goal": "goal", "game_url": TARGET,
    })
    with pytest.raises(TypeError):
        client.start_test(TARGET)


def test_remote_start_test_forwards_authorization_unchanged(monkeypatch):
    authorization = _auth()
    captured = {}
    client = PlayRangerClient()

    def fake_post(path, json):
        captured.update(path=path, json=json)
        return {
            "test_id": "t1", "status": "pending", "goal": "goal", "game_url": TARGET,
        }

    monkeypatch.setattr(client, "_post", fake_post)
    result = client.start_test(TARGET, authorization=authorization, seed=7)

    assert result.test_id == "t1"
    assert captured["path"] == "/api/v1/tests/start"
    assert captured["json"]["authorization"] is authorization


def test_remote_replay_requires_authorization_argument(monkeypatch):
    client = PlayRangerClient()
    monkeypatch.setattr(client, "_post", lambda *a, **k: {
        "bug_id": "BUG-1", "runs": 3, "reproduced_count": 0,
        "reproduction_rate": 0.0, "is_reproducible": False,
    })
    with pytest.raises(TypeError):
        client.replay_bug("BUG-1")


def test_remote_replay_forwards_authorization_unchanged(monkeypatch):
    authorization = _auth()
    captured = {}
    client = PlayRangerClient()

    def fake_post(path, json):
        captured.update(path=path, json=json)
        return {
            "bug_id": "BUG-1", "runs": 5, "reproduced_count": 1,
            "reproduction_rate": 0.2, "is_reproducible": False,
        }

    monkeypatch.setattr(client, "_post", fake_post)
    result = client.replay_bug("BUG-1", authorization=authorization, runs=5)

    assert result.runs == 5
    assert captured["path"] == "/api/v1/replay/BUG-1"
    assert captured["json"]["authorization"] is authorization


def test_embedded_run_test_requires_authorization_argument(tmp_path):
    with pytest.raises(TypeError):
        PlayRanger(output_dir=str(tmp_path)).run_test(TARGET)
    assert not list(tmp_path.iterdir())


def test_embedded_run_test_rejects_wrong_target_before_component_creation(tmp_path, monkeypatch):
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", _unexpected)
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="目标未授权"):
        PlayRanger(output_dir=str(tmp_path / "out")).run_test(
            TARGET, authorization=_auth(targets=["file:///other.html"]),
        )
    assert not (tmp_path / "out").exists()


def test_embedded_repository_demo_requires_fixture_basis(tmp_path, monkeypatch):
    demo_url = (Path(__file__).resolve().parents[1] / "examples" / "demo_game" / "index.html").as_uri()
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", _unexpected)

    with pytest.raises(AuthorizationError, match="fixture"):
        PlayRanger(output_dir=str(tmp_path / "out")).run_test(
            demo_url,
            authorization=_auth(targets=[demo_url], basis="owner"),
        )
    assert not (tmp_path / "out").exists()


def test_embedded_run_test_requires_baseline_actions_before_component_creation(tmp_path, monkeypatch):
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", _unexpected)
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        PlayRanger(output_dir=str(tmp_path / "out")).run_test(
            TARGET, authorization=_auth(allow_actions=[]),
        )
    assert not (tmp_path / "out").exists()


def test_embedded_run_test_rejects_seed_without_instrumentation_before_start(tmp_path, monkeypatch):
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", _unexpected)

    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        PlayRanger(output_dir=str(tmp_path / "out")).run_test(
            TARGET, authorization=_auth(allow_page_instrumentation=False), seed=7,
        )
    assert not (tmp_path / "out").exists()


def test_embedded_run_test_forwards_authorization_unchanged(tmp_path, monkeypatch):
    authorization = _auth(allow_page_instrumentation=False)
    captured = {}

    class Engine:
        def __init__(self, **kwargs):
            captured.update(kwargs)
            self.authorization = Authorization.from_value(kwargs["authorization"])

        def close(self):
            captured["closed"] = True

    class Loop:
        def __init__(self, **kwargs):
            captured["engine"] = kwargs["play_engine"]

        def run(self, **kwargs):
            return SimpleNamespace(to_dict=lambda: {
                "success": True, "total_steps": 0, "bugs_found": [],
                "history": [], "conclusion": "ok",
            })

    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", Engine)
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", lambda: SimpleNamespace())
    monkeypatch.setattr("playranger.core.agent.react_loop.ReActLoop", Loop)

    result = PlayRanger(output_dir=str(tmp_path / "out")).run_test(TARGET, authorization=authorization)

    assert result.success is True
    assert captured["authorization"] is authorization
    assert captured["settle"] is False
    assert captured["engine"].authorization.targets == (TARGET,)
    assert captured["closed"] is True


def _write_trace(tmp_path: Path) -> Path:
    bug_dir = tmp_path / "BUG-1"
    bug_dir.mkdir()
    (bug_dir / "action_trace.jsonl").write_text(
        json.dumps({"action_type": "click", "target": "#start"}) + "\n", encoding="utf-8",
    )
    return bug_dir


def test_embedded_replay_requires_authorization_argument(tmp_path):
    bug_dir = _write_trace(tmp_path)
    with pytest.raises(TypeError):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(str(bug_dir), TARGET)


def test_embedded_replay_rejects_missing_reset_before_replayer(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="重置未授权"):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(
            str(bug_dir), TARGET, authorization=_auth(allow_reset=False),
        )


def test_embedded_replay_rejects_trace_action_before_replayer(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(
            str(bug_dir), TARGET, authorization=_auth(allow_actions=[]),
        )


def test_embedded_replay_rejects_non_object_trace_before_replayer(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    (bug_dir / "action_trace.jsonl").write_text("42\n", encoding="utf-8")
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="第 1 行必须是对象"):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(
            str(bug_dir), TARGET, authorization=_auth(),
        )


def test_embedded_replay_requires_seed_instrumentation_before_replayer(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(
            str(bug_dir), TARGET,
            authorization=_auth(allow_page_instrumentation=False),
        )


def test_embedded_replay_checks_goto_destination_before_replayer(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    (bug_dir / "action_trace.jsonl").write_text(
        json.dumps({"action_type": "goto", "target": "https://not-allowed.example/next"}) + "\n",
        encoding="utf-8",
    )
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="导航目标未授权"):
        PlayRanger(output_dir=str(tmp_path)).replay_bug(
            str(bug_dir), TARGET,
            authorization=_auth(allow_actions=["goto", "sdk_reset", "sdk_set_seed"]),
        )


def test_embedded_replay_forwards_authorization_unchanged(tmp_path, monkeypatch):
    bug_dir = _write_trace(tmp_path)
    authorization = _auth()
    captured = {}

    class Engine:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        def close(self):
            pass

    class Replayer:
        def __init__(self, *, engine_factory):
            captured["engine"] = engine_factory()

        def replay_from_file(self, **kwargs):
            captured["runs"] = kwargs["num_runs"]
            return "report"

    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", Engine)
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", Replayer)

    result = PlayRanger(output_dir=str(tmp_path)).replay_bug(
        str(bug_dir), TARGET, authorization=authorization, runs=2,
    )

    assert result == "report"
    assert captured["authorization"] is authorization
    assert captured["settle"] is False
    assert captured["runs"] == 2


def test_embedded_quick_test_requires_and_forwards_authorization(tmp_path, monkeypatch):
    sdk = PlayRanger(output_dir=str(tmp_path))
    with pytest.raises(TypeError):
        sdk.quick_test(TARGET)

    authorization = _auth(allow_page_instrumentation=False)
    captured = {}

    class Engine:
        def __init__(self, **kwargs):
            captured.update(kwargs)

        def close(self):
            pass

    class Loop:
        def __init__(self, **kwargs):
            pass

        def run(self, **kwargs):
            return SimpleNamespace(to_dict=lambda: {
                "success": True, "total_steps": 1, "bugs_found": [],
                "history": [], "conclusion": "ok",
            })

    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", Engine)
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", lambda: SimpleNamespace())
    monkeypatch.setattr("playranger.core.agent.react_loop.ReActLoop", Loop)

    assert "测试完成" in sdk.quick_test(TARGET, authorization=authorization)
    assert captured["authorization"] is authorization
