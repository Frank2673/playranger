"""API 必须区分真实执行、模拟结果与证据不足。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from playranger.api import main


URL = "file:///owned-game/index.html"


def _authorization():
    return {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [URL],
        "allow_actions": ["click", "wait"],
        "allow_reset": True,
        "allow_page_instrumentation": True,
    }


def test_replay_without_trace_file_does_not_claim_success(monkeypatch):
    monkeypatch.setattr(main, "_BUGS", {
        "BUG-TRACE-ONLY": {
            "bug_id": "BUG-TRACE-ONLY",
            "action_trace": [{"action": "click"}],
            "game_url": URL,
        },
    })
    with TestClient(main.app) as client:
        response = client.post(
            "/api/v1/replay/BUG-TRACE-ONLY",
            json={"runs": 3, "authorization": _authorization()},
        )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "not_run"
    assert data["runs"] == 0
    assert data["reproduced_count"] == 0
    assert data["reproduction_rate"] == 0.0
    assert data["is_reproducible"] is False
    assert "action_trace.jsonl" in data["note"]


def test_mock_execution_is_not_a_real_defect_result():
    result = main._mock_test_run(main.StartTestRequest(
        game_url=URL,
        authorization=_authorization(),
    ))
    assert result["execution_mode"] == "mock"
    assert result["evidence_origin"] == "fixture"
    assert result["success"] is False
    assert result["conclusion"] == "human_required"
    assert result["bugs_found"] == []
    assert result["note"]


def test_api_exposes_mock_execution_metadata(monkeypatch):
    monkeypatch.setattr(
        main,
        "_execute_test",
        lambda session, req: main._mock_test_run(req),
    )
    with TestClient(main.app) as client:
        started = client.post("/api/v1/tests/start", json={
            "game_url": URL,
            "max_steps": 1,
            "authorization": _authorization(),
        })
        assert started.status_code == 200
        test_id = started.json()["test_id"]
        for _ in range(100):
            response = client.get(f"/api/v1/tests/{test_id}")
            if response.json()["status"] != "running":
                break
    data = response.json()
    assert data["status"] == "completed"
    assert data["execution_mode"] == "mock"
    assert data["evidence_origin"] == "fixture"
    assert data["bugs_found"] == 0
    assert data["success"] is False
    assert data["note"]
