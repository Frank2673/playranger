"""CLI 授权入口：所有目标 I/O 前校验，测试不启动浏览器或设备。"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from playranger import cli
from playranger.core.security.authorization import Authorization, AuthorizationError

DEMO_URL = cli._demo_game_url()


def _auth_file(tmp_path: Path, target: str, **overrides) -> Path:
    payload = {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [target],
        "allow_actions": ["click", "wait", "set_param", "sdk_reset", "sdk_set_seed"],
        "allow_reset": True,
        "allow_page_instrumentation": True,
    }
    payload.update(overrides)
    path = tmp_path / "authorization.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _unexpected(*args, **kwargs):
    pytest.fail(f"授权校验前不得初始化目标执行器: {args!r} {kwargs!r}")


@pytest.mark.parametrize(
    "argv",
    [
        ["test", DEMO_URL],
        ["replay", "bugs/BUG-1"],
        ["batch", "manifest.json"],
        ["native", "--platform", "windows", "--window-title", "Game"],
        ["agent", "--mode", "play"],
        ["agent", "--mode", "test"],
        ["agent", "--mode", "create"],
    ],
)
def test_execution_commands_require_authorization_file(argv):
    with pytest.raises(SystemExit) as exc:
        cli.build_parser().parse_args(argv)
    assert exc.value.code == 2


def test_test_rejects_wrong_target_before_engine_initialization(tmp_path, monkeypatch):
    auth = _auth_file(tmp_path, "file:///not-the-target.html")
    args = cli.build_parser().parse_args(
        ["test", DEMO_URL, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="目标未授权"):
        cli.cmd_test(args)
    assert not (tmp_path / "out").exists()


def test_authorization_environment_variable_is_not_a_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("PLAYRANGER_AUTHORIZATION", json.dumps({
        "basis": "fixture", "evidence": "env", "targets": [DEMO_URL],
    }))
    monkeypatch.setenv("PLAYRANGER_AUTHORIZATION_FILE", str(tmp_path / "env-auth.json"))
    args = argparse.Namespace(url=DEMO_URL, output=str(tmp_path / "out"))
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="缺少授权"):
        cli.cmd_test(args)
    assert not (tmp_path / "out").exists()


def test_malformed_authorization_file_fails_before_engine_initialization(tmp_path, monkeypatch):
    auth = tmp_path / "bad-auth.json"
    auth.write_text("{not-json", encoding="utf-8")
    args = cli.build_parser().parse_args(
        ["test", DEMO_URL, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="授权文件"):
        cli.cmd_test(args)
    assert not (tmp_path / "out").exists()


def test_test_requires_baseline_actions_before_engine_initialization(tmp_path, monkeypatch):
    auth = _auth_file(tmp_path, DEMO_URL, allow_actions=[])
    args = cli.build_parser().parse_args(
        ["test", DEMO_URL, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", _unexpected)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        cli.cmd_test(args)
    assert not (tmp_path / "out").exists()


def test_test_forwards_authorization_and_disables_unapproved_settle(tmp_path, monkeypatch):
    auth = _auth_file(
        tmp_path, DEMO_URL, allow_page_instrumentation=False, allow_reset=False,
    )
    captured = {}

    class Engine:
        def __init__(self, **kwargs):
            captured.update(kwargs)
            self.authorization = Authorization.from_value(kwargs["authorization"])

        def start(self):
            captured["started"] = True

        def close(self):
            captured["closed"] = True

        def runtime_stats(self):
            return {
                "ci_mode": False, "retry_count": 0, "retry": 1,
                "viewport": (1280, 720), "retry_reasons": [],
            }

    class Loop:
        def __init__(self, **kwargs):
            captured["engine"] = kwargs["play_engine"]

        def run(self, **kwargs):
            return SimpleNamespace(
                status="completed", total_steps=0, l1_retries=0, l2_retries=0,
                l3_retries=0, conclusion="ok", bugs_found=[],
            )

    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", Engine)
    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", lambda: SimpleNamespace(source="fake"))
    monkeypatch.setattr("playranger.core.agent.react_loop.ReActLoop", Loop)
    args = cli.build_parser().parse_args(
        ["test", DEMO_URL, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )

    assert cli.cmd_test(args) == 0
    assert captured["engine"].authorization.targets == (DEMO_URL,)
    assert captured["engine"].authorization.basis == "fixture"
    assert captured["engine"].authorization.allow_page_instrumentation is False
    assert captured["settle"] is False
    assert captured["started"] is True
    assert captured["closed"] is True


def test_replay_checks_trace_actions_before_constructing_replayer(tmp_path, monkeypatch):
    bug_dir = tmp_path / "BUG-1"
    bug_dir.mkdir()
    (bug_dir / "defect.json").write_text(
        json.dumps({"bug_id": "BUG-1", "game_url": DEMO_URL}), encoding="utf-8",
    )
    (bug_dir / "action_trace.jsonl").write_text(
        json.dumps({"action_type": "click", "target": "#start"}) + "\n", encoding="utf-8",
    )
    auth = _auth_file(tmp_path, DEMO_URL, allow_actions=[])
    args = cli.build_parser().parse_args(
        ["replay", str(bug_dir), "--authorization-file", str(auth)]
    )
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        cli.cmd_replay(args)


def test_replay_checks_goto_destination_before_constructing_replayer(tmp_path, monkeypatch):
    bug_dir = tmp_path / "BUG-goto"
    bug_dir.mkdir()
    (bug_dir / "defect.json").write_text(
        json.dumps({"bug_id": "BUG-goto", "game_url": DEMO_URL}), encoding="utf-8",
    )
    (bug_dir / "action_trace.jsonl").write_text(
        json.dumps({"action_type": "goto", "target": "https://not-allowed.example/next"}) + "\n",
        encoding="utf-8",
    )
    auth = _auth_file(
        tmp_path, DEMO_URL,
        allow_actions=["goto", "sdk_reset", "sdk_set_seed"],
    )
    args = cli.build_parser().parse_args(
        ["replay", str(bug_dir), "--authorization-file", str(auth)]
    )
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="导航目标未授权"):
        cli.cmd_replay(args)


def test_replay_rejects_non_object_trace_before_constructing_replayer(tmp_path, monkeypatch):
    bug_dir = tmp_path / "BUG-scalar"
    bug_dir.mkdir()
    (bug_dir / "defect.json").write_text(
        json.dumps({"bug_id": "BUG-scalar", "game_url": DEMO_URL}), encoding="utf-8",
    )
    (bug_dir / "action_trace.jsonl").write_text("42\n", encoding="utf-8")
    auth = _auth_file(tmp_path, DEMO_URL)
    args = cli.build_parser().parse_args(
        ["replay", str(bug_dir), "--authorization-file", str(auth)]
    )
    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", _unexpected)

    with pytest.raises(AuthorizationError, match="第 1 行必须是对象"):
        cli.cmd_replay(args)


def test_batch_rejects_any_unauthorized_target_before_dispatch(tmp_path, monkeypatch):
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"items": [
        {"url": DEMO_URL}, {"url": "file:///not-authorized.html"},
    ]}), encoding="utf-8")
    auth = _auth_file(tmp_path, DEMO_URL)
    args = cli.build_parser().parse_args(
        ["batch", str(manifest), "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.agent.batch.run_batch", _unexpected)

    with pytest.raises(AuthorizationError, match="目标未授权"):
        cli.cmd_batch(args)
    assert not (tmp_path / "out").exists()


def test_batch_forwards_same_authorization_to_every_sdk_run(tmp_path, monkeypatch):
    manifest = tmp_path / "manifest.json"
    second_url = "file:///fixture-second.html"
    manifest.write_text(json.dumps({"items": [{"url": DEMO_URL}, {"url": second_url}]}), encoding="utf-8")
    auth = _auth_file(tmp_path, DEMO_URL, targets=[DEMO_URL, second_url])
    args = cli.build_parser().parse_args(
        ["batch", str(manifest), "--authorization-file", str(auth), "--output", str(tmp_path / "out"), "--json"]
    )
    seen = []

    def fake_run_batch(items, *, workers, base_output, runner, authorization):
        assert authorization.targets == (DEMO_URL, second_url)
        assert runner is not None
        return {
            "items": [runner(item, str(tmp_path / item.name)) for item in items],
            "failed_tasks": 0, "duration_ms": 0, "total_bugs": 0,
            "unique_bugs": 0, "duplicates": [],
        }

    def fake_run_test(self, **kwargs):
        seen.append(kwargs)
        return SimpleNamespace(
            error=None, success=True, total_steps=0, conclusion="ok",
            bug_count=0, bugs_found=[], history=[],
        )

    monkeypatch.setattr("playranger.core.agent.batch.run_batch", fake_run_batch)
    monkeypatch.setattr("playranger.sdk.embedded.PlayRanger.run_test", fake_run_test)

    assert cli.cmd_batch(args) == 0
    assert len(seen) == 2
    assert seen[0]["authorization"] is seen[1]["authorization"]
    assert seen[0]["authorization"].targets == (DEMO_URL, second_url)


@pytest.mark.parametrize("mode", ["play", "test", "create"])
def test_agent_rejects_missing_reset_action_before_agent_creation(tmp_path, monkeypatch, mode):
    auth = _auth_file(
        tmp_path, DEMO_URL,
        allow_actions=["click", "wait", "set_param", "sdk_set_seed"],
    )
    args = cli.build_parser().parse_args(
        ["agent", "--mode", mode, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.agent.app.PlayRangerAgent", _unexpected)

    with pytest.raises(AuthorizationError, match="动作未授权: sdk_reset"):
        cli.cmd_agent(args)


@pytest.mark.parametrize("mode", ["play", "test"])
def test_agent_rejects_missing_reset_before_agent_creation(tmp_path, monkeypatch, mode):
    auth = _auth_file(tmp_path, DEMO_URL, allow_reset=False)
    args = cli.build_parser().parse_args(
        ["agent", "--mode", mode, "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.agent.app.PlayRangerAgent", _unexpected)

    with pytest.raises(AuthorizationError, match="重置未授权"):
        cli.cmd_agent(args)


def test_agent_default_demo_requires_fixture_basis(tmp_path, monkeypatch):
    auth = _auth_file(tmp_path, DEMO_URL, basis="owner")
    args = cli.build_parser().parse_args(
        ["agent", "--mode", "play", "--authorization-file", str(auth), "--output", str(tmp_path / "out")]
    )
    monkeypatch.setattr("playranger.core.agent.app.PlayRangerAgent", _unexpected)

    with pytest.raises(AuthorizationError, match="fixture"):
        cli.cmd_agent(args)


@pytest.mark.parametrize("mode", ["play", "test"])
def test_agent_browser_session_receives_authorization(tmp_path, monkeypatch, mode):
    auth = _auth_file(tmp_path, DEMO_URL)
    args = cli.build_parser().parse_args(
        ["agent", "--mode", mode, "--authorization-file", str(auth),
         "--output", str(tmp_path / "out"), "--policy", "rule", "--json"]
    )
    captured = {}

    class Engine:
        def __init__(self, **kwargs):
            captured.update(kwargs)
            self.authorization = Authorization.from_value(kwargs["authorization"])

        def start(self):
            captured["started"] = True

        def close(self):
            pass

    class Agent:
        def __init__(self, **kwargs):
            captured["factory"] = kwargs["session_factory"]

        def resolve_llm(self):
            return None

        def run_play(self, url, **kwargs):
            session = self._factory(url)
            session.start()
            return SimpleNamespace(to_dict=lambda: {"success": True})

        def run_test(self, url):
            session = self._factory(url)
            session.start()
            return SimpleNamespace(to_dict=lambda: {"success": True})

        def save(self, result, name):
            return str(tmp_path / f"{name}.json")

    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", Engine)
    monkeypatch.setattr("playranger.core.agent.app.PlayRangerAgent", Agent)
    # The fake constructor stores the factory on the instance for its run methods.
    original_init = Agent.__init__

    def init(self, **kwargs):
        original_init(self, **kwargs)
        self._factory = captured["factory"]

    monkeypatch.setattr(Agent, "__init__", init)

    assert cli.cmd_agent(args) == 0
    assert captured["authorization"].targets == (DEMO_URL,)
    assert captured["authorization"].basis == "fixture"
    assert captured["started"] is True


def test_native_parses_and_forwards_authorization_file(tmp_path, monkeypatch):
    auth = _auth_file(tmp_path, "windows:title:Game", allow_actions=["tap"])
    args = cli.build_parser().parse_args(
        ["native", "--platform", "windows", "--window-title", "Game",
         "--authorization-file", str(auth), "--json"]
    )
    captured = {}

    def fake_smoke(platform, **kwargs):
        captured.update(platform=platform, **kwargs)
        return {"ok": False, "error": "fake unavailable"}

    monkeypatch.setattr("playranger.platform.native_runner.run_native_smoke", fake_smoke)

    assert cli.cmd_native(args) == 2
    assert captured["platform"] == "windows"
    assert captured["authorization"].targets == ("windows:title:Game",)
    assert captured["title"] == "Game"
