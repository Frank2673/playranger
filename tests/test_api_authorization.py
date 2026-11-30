"""API 启动与复现必须经过显式目标授权。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from playranger.api import main

URL = "file:///owned-game/index.html"


def _authorization(**overrides):
    value = {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [URL],
        "allow_actions": ["click", "restart", "sdk_reset", "sdk_set_seed", "wait"],
        "allow_reset": True,
        "allow_page_instrumentation": True,
        "allowed_origins": [],
    }
    value.update(overrides)
    return value


def test_start_requires_authorization_before_creating_session():
    with TestClient(main.app) as client:
        response = client.post("/api/v1/tests/start", json={"game_url": URL})
    assert response.status_code == 422


def test_start_rejects_wrong_target_before_execution(monkeypatch):
    executed = []
    monkeypatch.setattr(main, "_execute_test", lambda *_args: executed.append(True))
    before = set(main._TESTS)
    with TestClient(main.app) as client:
        response = client.post("/api/v1/tests/start", json={
            "game_url": URL,
            "authorization": _authorization(targets=["file:///other/index.html"]),
        })
    assert response.status_code == 400
    assert "目标未授权" in response.json()["detail"]
    assert executed == []
    assert set(main._TESTS) == before


def test_authorized_start_records_canonical_authorization(monkeypatch):
    monkeypatch.setattr(
        main,
        "_execute_test",
        lambda _session, req: main._mock_test_run(req),
    )
    authorization = _authorization()
    with TestClient(main.app) as client:
        response = client.post("/api/v1/tests/start", json={
            "game_url": URL,
            "authorization": authorization,
            "max_steps": 1,
        })
    assert response.status_code == 200, response.text
    assert response.json()["authorization"] == authorization


def test_execute_starts_engine_before_running_loop(monkeypatch, tmp_path):
    events = []

    class FakeEngine:
        started = False

        def __init__(self, **kwargs):
            events.append("constructed")

        def start(self):
            events.append("started")
            self.started = True

        def close(self):
            events.append("closed")

    class FakeLoop:
        def __init__(self, *, play_engine, **_kwargs):
            assert play_engine.started is True
            events.append("loop")

        def run(self, **_kwargs):
            events.append("ran")
            return type(
                "Result",
                (),
                {"to_dict": lambda _self: {
                    "execution_mode": "real", "evidence_origin": "browser",
                }},
            )()

    monkeypatch.setattr("playranger.core.brain.brain_factory.create_brain", lambda: object())
    monkeypatch.setattr("playranger.core.engines.play_engine.PlayEngine", FakeEngine)
    monkeypatch.setattr("playranger.core.agent.react_loop.ReActLoop", FakeLoop)
    monkeypatch.setattr(main, "_bug_output_dir", lambda _project: str(tmp_path))
    request = main.StartTestRequest(game_url=URL, authorization=_authorization(), max_steps=1)
    session = main.TestSession(
        test_id="engine-start",
        goal=request.goal,
        game_url=URL,
        authorization=_authorization(),
    )

    result = main._execute_test(session, request)

    assert result["execution_mode"] == "real"
    assert events == ["constructed", "started", "loop", "ran", "closed"]


def test_start_rejects_seed_action_before_creating_session(monkeypatch):
    executed = []
    monkeypatch.setattr(main, "_execute_test", lambda *_args: executed.append(True))
    before = set(main._TESTS)
    with TestClient(main.app) as client:
        response = client.post("/api/v1/tests/start", json={
            "game_url": URL,
            "authorization": _authorization(allow_actions=["click", "wait"]),
            "seed": 42,
        })
    assert response.status_code == 400
    assert "sdk_set_seed" in response.json()["detail"]
    assert executed == []
    assert set(main._TESTS) == before


def test_replay_rejects_missing_authorization_before_replayer(monkeypatch, tmp_path):
    trace = tmp_path / "action_trace.jsonl"
    trace.write_text('{"action": {"type": "wait"}}\n', encoding="utf-8")
    monkeypatch.setattr(main, "_BUGS", {
        "BUG-AUTH": {
            "bug_id": "BUG-AUTH",
            "bug_dir": str(tmp_path),
            "game_url": URL,
        },
    })
    constructed = []
    monkeypatch.setattr(
        "playranger.core.agent.replayer.Replayer",
        lambda **kwargs: constructed.append(kwargs),
    )
    with TestClient(main.app) as client:
        response = client.post("/api/v1/replay/BUG-AUTH", json={"runs": 1})
    assert response.status_code == 422
    assert constructed == []


def _replay_bug(monkeypatch, tmp_path, trace: str, authorization: dict) -> tuple:
    (tmp_path / "action_trace.jsonl").write_text(trace, encoding="utf-8")
    monkeypatch.setattr(main, "_BUGS", {
        "BUG-AUTH": {
            "bug_id": "BUG-AUTH",
            "bug_dir": str(tmp_path),
            "game_url": URL,
        },
    })
    constructed = []
    monkeypatch.setattr(
        "playranger.core.agent.replayer.Replayer",
        lambda **kwargs: constructed.append(kwargs),
    )
    with TestClient(main.app) as client:
        response = client.post(
            "/api/v1/replay/BUG-AUTH",
            json={"runs": 1, "authorization": authorization},
        )
    return response, constructed


def test_replay_requires_reset_and_seed_actions_before_replayer(monkeypatch, tmp_path):
    response, constructed = _replay_bug(
        monkeypatch,
        tmp_path,
        '{"action_type": "wait"}\n',
        _authorization(allow_actions=["wait"]),
    )
    assert response.status_code == 400, response.text
    assert "动作未授权" in response.json()["detail"]
    assert constructed == []


def test_replay_rejects_unauthorized_trace_action_before_replayer(monkeypatch, tmp_path):
    response, constructed = _replay_bug(
        monkeypatch,
        tmp_path,
        '{"action_type": "keypress", "params": {"key": "F12"}}\n',
        _authorization(),
    )
    assert response.status_code == 400, response.text
    assert "keypress" in response.json()["detail"]
    assert constructed == []


def test_replay_rejects_malformed_trace_before_replayer(monkeypatch, tmp_path):
    response, constructed = _replay_bug(
        monkeypatch,
        tmp_path,
        '{"action_type": "wait"}\nnot-json\n',
        _authorization(),
    )
    assert response.status_code == 400, response.text
    assert "第 2 行" in response.json()["detail"]
    assert constructed == []


def test_replay_rejects_unauthorized_goto_before_replayer(monkeypatch, tmp_path):
    response, constructed = _replay_bug(
        monkeypatch,
        tmp_path,
        '{"action_type": "goto", "target": "file:///other/index.html"}\n',
        _authorization(allow_actions=["goto", "sdk_reset", "sdk_set_seed", "wait"]),
    )
    assert response.status_code == 400, response.text
    assert "file" in response.json()["detail"]
    assert constructed == []


def test_replay_requires_explicit_trace_action(monkeypatch, tmp_path):
    response, constructed = _replay_bug(
        monkeypatch,
        tmp_path,
        '{"target": "#start"}\n',
        _authorization(),
    )
    assert response.status_code == 400, response.text
    assert "action_type" in response.json()["detail"]
    assert constructed == []


def test_authorized_replay_forwards_recorded_seed(monkeypatch, tmp_path):
    (tmp_path / "action_trace.jsonl").write_text(
        '{"action_type": "wait"}\n', encoding="utf-8"
    )
    (tmp_path / "seed.json").write_text('{"seed": 42}', encoding="utf-8")
    monkeypatch.setattr(main, "_BUGS", {
        "BUG-AUTH": {
            "bug_id": "BUG-AUTH",
            "bug_dir": str(tmp_path),
            "game_url": URL,
        },
    })
    captured = {}

    class FakeReplayer:
        def __init__(self, engine_factory):
            captured["engine_factory"] = engine_factory

        def replay_from_file(self, **kwargs):
            captured.update(kwargs)
            return type(
                "Report",
                (),
                {
                    "total_runs": 1,
                    "success_runs": 1,
                    "reproduction_rate": 1.0,
                    "is_reproducible": True,
                },
            )()

    monkeypatch.setattr("playranger.core.agent.replayer.Replayer", FakeReplayer)
    with TestClient(main.app) as client:
        response = client.post(
            "/api/v1/replay/BUG-AUTH",
            json={"runs": 1, "authorization": _authorization()},
        )
    assert response.status_code == 200, response.text
    assert captured["seed"] == 42
    assert captured["num_runs"] == 1
