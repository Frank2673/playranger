"""控制台 API 与编排器测试 —— 用替身执行器验证并发/启停/权限/事件。"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from playranger.api.main import app
from playranger.platform import db
from playranger.platform.orchestrator import get_orchestrator, reset_orchestrator

PASSWORD = "password123"


class FakeRunner:
    """不启动浏览器，按任务目标模拟步进与取消。"""

    def __init__(self, steps: int = 3, delay: float = 0.05) -> None:
        self.steps = steps
        self.delay = delay
        self.active = 0
        self.max_active = 0
        self.calls: list[str] = []
        self._lock = threading.Lock()

    def __call__(self, task: dict, hooks) -> dict:
        task_id = task["id"]
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            self.calls.append(task_id)
        slow = "slow" in (task.get("goal") or "")
        total = 40 if slow else self.steps
        done = 0
        out_dir = Path(task["output_dir"])
        out_dir.mkdir(parents=True, exist_ok=True)
        steps_file = out_dir / "steps.jsonl"
        steps_file.write_text("", encoding="utf-8")
        try:
            for step in range(1, total + 1):
                if hooks.should_stop():
                    return {
                        "task_id": task_id,
                        "status": "cancelled",
                        "total_steps": done,
                        "bugs_found": [],
                    }
                step_payload = {
                    "step": step,
                    "action": {"type": "click", "target": "button"},
                    "execution_ok": True,
                    "execution_error": None,
                    "correction_level": "none",
                    "verification": {"success": True, "reason": "ok"},
                    "timestamp": time.time(),
                }
                with open(steps_file, "a", encoding="utf-8") as f:
                    f.write(json.dumps(step_payload, ensure_ascii=False) + "\n")
                hooks.on_step(step_payload)
                done = step
                time.sleep(self.delay)
            if "with-bug" in (task.get("goal") or ""):
                bug_dir = Path(task["output_dir"]) / "bugs" / "BUG-001"
                bug_dir.mkdir(parents=True, exist_ok=True)
                (bug_dir / "defect.json").write_text(json.dumps({
                    "bug_id": "BUG-001",
                    "title": "重开后 HP 未重置",
                    "anomaly_type": "hp_not_reset",
                    "severity": "major",
                    "conclusion": "auto_confirmed",
                }), encoding="utf-8")
                (bug_dir / "fix_plan.json").write_text(json.dumps({
                    "patch": "--- a/game.js\n+++ b/game.js\n@@ -1 +1 @@\n-let hp = 0;\n+let hp = 100;\n",
                    "confidence": 0.6,
                }), encoding="utf-8")
                return {
                    "task_id": task_id,
                    "status": "completed",
                    "total_steps": done,
                    "bugs_found": [{"bug_id": "BUG-001", "bug_dir": str(bug_dir)}],
                }
            return {
                "task_id": task_id,
                "status": "completed",
                "total_steps": done,
                "bugs_found": [],
            }
        finally:
            with self._lock:
                self.active -= 1


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("PLAYRANGER_DB_PATH", str(tmp_path / "platform.db"))
    monkeypatch.setenv("PLAYRANGER_WORKSPACE_ROOTS", str(tmp_path))
    monkeypatch.setenv("PLAYRANGER_TASKS_DIR", str(tmp_path / "tasks"))
    db.reset_initialized_cache()
    reset_orchestrator()
    runner = FakeRunner()
    get_orchestrator().set_runner(runner)
    with TestClient(app) as client:
        yield client, runner, tmp_path
    reset_orchestrator()
    db.reset_initialized_cache()


def _register(client: TestClient, username: str = "owner") -> dict:
    resp = client.post(
        "/api/console/auth/register",
        json={"username": username, "password": PASSWORD},
    )
    assert resp.status_code == 200, resp.text
    # 注册响应会 Set-Cookie；单个 TestClient 共享 cookie 罐，连续注册会串号。
    # 测试显式改用 X-Pr-Session 头通道，这里清掉罐，保证无 header 的请求
    # （如断言未登录 401）确实匿名，不被上一个注册者的 Cookie 意外鉴权。
    client.cookies.clear()
    return resp.json()


def _headers(token: str) -> dict:
    # 单个 TestClient 共享一个 cookie 罐：连续注册 owner/dev1 后，后注册者的
    # 会话 Cookie 会覆盖前者，而凭证优先级为 X-Pr-Session > Cookie > Bearer。
    # 测试与生产前端统一走最高优先级的 X-Pr-Session 头，避免 Cookie 串号
    # 把请求身份错误地改成另一个用户（不改产品代码的凭证优先级）。
    return {"X-Pr-Session": token}


def _authorization(game_url: str) -> dict:
    return {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [game_url],
        "allow_actions": [
            "click", "fill", "goto", "keypress", "restart", "sdk_reset",
            "sdk_set_seed", "wait",
        ],
        "allow_reset": True,
        "allow_page_instrumentation": True,
        "allowed_origins": [],
    }


def _create(client: TestClient, token: str, tmp_path: Path, goal: str = "找 bug") -> dict:
    game = tmp_path / "game.html"
    if not game.exists():
        game.write_text("<html><body>demo</body></html>", encoding="utf-8")
    resp = client.post(
        "/api/console/tasks",
        headers=_headers(token),
        json={
            "game_url": str(game),
            "goal": goal,
            "max_steps": 10,
            "authorization": _authorization(game.resolve().as_uri()),
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["task"]


def _wait(client: TestClient, token: str, task_id: str, statuses: set[str], timeout: float = 8.0) -> dict:
    deadline = time.time() + timeout
    last: dict = {}
    while time.time() < deadline:
        resp = client.get(f"/api/console/tasks/{task_id}", headers=_headers(token))
        assert resp.status_code == 200, resp.text
        last = resp.json()["task"]
        if last["status"] in statuses:
            return last
        time.sleep(0.1)
    raise AssertionError(f"任务 {task_id} 未在 {timeout}s 内进入 {statuses}，最后状态 {last}")


class TestAuthApi:
    def test_first_admin_login_me_and_logout(self, env):
        client, _, _ = env
        first = _register(client, "owner")
        second = _register(client, "dev1")
        assert first["user"]["role"] == "admin"
        assert second["user"]["role"] == "member"

        me = client.get("/api/console/auth/me", headers=_headers(first["token"]))
        assert me.status_code == 200
        assert me.json()["user"]["username"] == "owner"

        assert client.get("/api/console/tasks").status_code == 401
        bad = client.post(
            "/api/console/auth/login",
            json={"username": "owner", "password": "wrong-password"},
        )
        assert bad.status_code == 401

        login = client.post(
            "/api/console/auth/login",
            json={"username": "owner", "password": PASSWORD},
        )
        assert login.status_code == 200
        token = login.json()["token"]
        assert client.post("/api/console/auth/logout", headers=_headers(token)).status_code == 200
        assert client.get("/api/console/auth/me", headers=_headers(token)).status_code == 401

    def test_admin_only_endpoints(self, env):
        client, _, _ = env
        admin = _register(client, "owner")
        member = _register(client, "dev1")
        assert client.get(
            "/api/console/admin/users", headers=_headers(admin["token"])
        ).status_code == 200
        assert client.get(
            "/api/console/admin/users", headers=_headers(member["token"])
        ).status_code == 403


class TestTaskAuthorization:
    def test_missing_or_wrong_target_authorization_is_rejected_before_queue(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        game = tmp_path / "game.html"
        game.write_text("<html></html>", encoding="utf-8")
        url = game.resolve().as_uri()
        response = client.post(
            "/api/console/tasks",
            headers=_headers(user["token"]),
            json={"game_url": url},
        )
        assert response.status_code == 422
        wrong = _authorization("file:///other-game/index.html")
        response = client.post(
            "/api/console/tasks",
            headers=_headers(user["token"]),
            json={"game_url": url, "authorization": wrong},
        )
        assert response.status_code == 400
        assert "目标未授权" in response.json()["detail"]
        assert runner.calls == []
        assert db.list_tasks(user_id=int(user["user"]["id"])) == []

    def test_batch_and_rerun_preserve_exact_authorization(self, env):
        client, _, tmp_path = env
        user = _register(client)
        games = [tmp_path / "one.html", tmp_path / "two.html"]
        for game in games:
            game.write_text("<html></html>", encoding="utf-8")
        authorization = _authorization(games[0].resolve().as_uri())
        authorization["targets"].append(games[1].resolve().as_uri())
        response = client.post(
            "/api/console/tasks/batch",
            headers=_headers(user["token"]),
            json={
                "game_urls": [str(game) for game in games],
                "authorization": authorization,
            },
        )
        assert response.status_code == 200, response.text
        batch = response.json()
        assert batch["total"] == 2
        first = batch["created"][0]
        assert first["authorization"] == authorization
        _wait(client, user["token"], first["id"], {"completed"})
        db.update_task(first["id"], status="failed", finished_at=db.now_iso())
        rerun = client.post(
            f"/api/console/batches/{batch['batch_id']}/rerun",
            headers=_headers(user["token"]),
        )
        assert rerun.status_code == 200, rerun.text
        assert rerun.json()["created"][0]["authorization"] == authorization

    def test_worker_rejects_legacy_task_without_authorization(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        db.create_task({
            "id": "legacy-task",
            "user_id": user["user"]["id"],
            "game_url": "file:///owned-game/index.html",
            "output_dir": str(tmp_path / "legacy-task"),
        })
        get_orchestrator().submit("legacy-task")
        task = _wait(client, user["token"], "legacy-task", {"failed"})
        assert "缺少授权" in task["error"]
        assert runner.calls == []

    def test_authorization_snapshot_is_persisted_and_retried(self, env):
        client, _, tmp_path = env
        user = _register(client)
        auth = _authorization((tmp_path / "game.html").resolve().as_uri())
        auth["allow_actions"] = ["wait"]
        auth["allow_reset"] = False
        auth["allow_page_instrumentation"] = False
        response = client.post(
            "/api/console/tasks",
            headers=_headers(user["token"]),
            json={
                "game_url": (tmp_path / "game.html").resolve().as_uri(),
                "authorization": auth,
            },
        )
        assert response.status_code == 200, response.text
        task = response.json()["task"]
        assert task["authorization"] == auth
        stored = json.loads(db.get_task(task["id"])["authorization_json"])
        assert stored == auth
        retry = client.post(
            f"/api/console/tasks/{task['id']}/retry",
            headers=_headers(user["token"]),
        )
        assert retry.status_code == 200, retry.text
        assert retry.json()["task"]["authorization"] == auth


class TestTaskFlow:
    def test_run_task_steps_bugs_events(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        task = _create(client, user["token"], tmp_path, goal="with-bug 找异常")
        done = _wait(client, user["token"], task["id"], {"completed"})
        assert done["total_steps"] == 3
        assert done["bugs_found"] == 1
        assert done["result"]["total_steps"] == 3

        steps = client.get(
            f"/api/console/tasks/{task['id']}/steps", headers=_headers(user["token"])
        ).json()
        assert steps["total"] == 3
        assert steps["steps"][0]["action"]["type"] == "click"

        bugs = client.get(
            f"/api/console/tasks/{task['id']}/bugs", headers=_headers(user["token"])
        ).json()
        assert bugs["total"] == 1
        assert bugs["bugs"][0]["severity"] == "major"
        assert "patch" in bugs["bugs"][0]["fix_plan"]

        events = client.get("/api/console/events?since=0", headers=_headers(user["token"]))
        assert events.status_code == 200
        payload = events.json()
        assert payload["last_id"] > 0
        assert any("完成" in item["message"] for item in payload["events"])

    def test_parallel_limit_follows_scale(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        scale = client.post(
            "/api/console/scale", headers=_headers(user["token"]), json={"workers": 2}
        )
        assert scale.status_code == 200
        assert scale.json()["scheduler"]["target_workers"] == 2

        tasks = [_create(client, user["token"], tmp_path, goal=f"task-{i}") for i in range(4)]
        for task in tasks:
            _wait(client, user["token"], task["id"], {"completed"})
        assert runner.max_active == 2

    def test_pause_resume_and_stop(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        client.post("/api/console/scale", headers=_headers(user["token"]), json={"workers": 1})
        client.post("/api/console/pause", headers=_headers(user["token"]))

        paused_task = _create(client, user["token"], tmp_path, goal="paused-task")
        time.sleep(0.6)
        still = client.get(
            f"/api/console/tasks/{paused_task['id']}", headers=_headers(user["token"])
        ).json()["task"]
        assert still["status"] == "queued"

        client.post("/api/console/resume", headers=_headers(user["token"]))
        _wait(client, user["token"], paused_task["id"], {"completed"})

        slow = _create(client, user["token"], tmp_path, goal="slow-task")
        _wait(client, user["token"], slow["id"], {"running"})
        stop = client.post(
            f"/api/console/tasks/{slow['id']}/stop", headers=_headers(user["token"])
        )
        assert stop.status_code == 200
        cancelled = _wait(client, user["token"], slow["id"], {"cancelled"})
        assert cancelled["status"] == "cancelled"

    def test_retry_creates_new_task(self, env):
        client, runner, tmp_path = env
        user = _register(client)
        task = _create(client, user["token"], tmp_path)
        _wait(client, user["token"], task["id"], {"completed"})
        retry = client.post(
            f"/api/console/tasks/{task['id']}/retry", headers=_headers(user["token"])
        )
        assert retry.status_code == 200
        new_task = retry.json()["task"]
        assert new_task["id"] != task["id"]
        _wait(client, user["token"], new_task["id"], {"completed"})

    def test_member_cannot_read_others_task(self, env):
        client, runner, tmp_path = env
        admin = _register(client, "owner")
        member = _register(client, "dev1")
        task = _create(client, admin["token"], tmp_path)
        _wait(client, admin["token"], task["id"], {"completed"})

        denied = client.get(
            f"/api/console/tasks/{task['id']}", headers=_headers(member["token"])
        )
        assert denied.status_code == 403
        allowed = client.get(
            f"/api/console/tasks/{task['id']}", headers=_headers(admin["token"])
        )
        assert allowed.status_code == 200


class TestSystemAndFixApi:
    def test_system_snapshot(self, env):
        client, _, _ = env
        user = _register(client)
        resp = client.get("/api/console/system", headers=_headers(user["token"]))
        assert resp.status_code == 200
        data = resp.json()
        assert data["recommended"] >= 1
        assert data["scheduler"]["target_workers"] >= 1
        assert "db_path" in data

    def test_fix_validate_endpoint(self, env):
        client, _, tmp_path = env
        user = _register(client)
        src = tmp_path / "src"
        src.mkdir()
        (src / "game.js").write_text("let hp = 100;\n", encoding="utf-8")
        patch = (
            "diff --git a/game.js b/game.js\n"
            "--- a/game.js\n+++ b/game.js\n"
            "@@ -1 +1 @@\n-let hp = 100;\n+let hp = 120;\n"
        )
        resp = client.post(
            "/api/console/fixes/validate",
            headers=_headers(user["token"]),
            json={"root": str(src), "patch": patch},
        )
        assert resp.status_code == 200
        assert resp.json()["ok"] is True

    def test_fix_verify_rejects_arbitrary_test_command(self, env):
        client, _, tmp_path = env
        user = _register(client)
        src = tmp_path / "src"
        src.mkdir()
        (src / "game.js").write_text("let hp = 100;\n", encoding="utf-8")
        patch = (
            "diff --git a/game.js b/game.js\n"
            "--- a/game.js\n+++ b/game.js\n"
            "@@ -1 +1 @@\n-let hp = 100;\n+let hp = 120;\n"
        )
        resp = client.post(
            "/api/console/fixes/verify",
            headers=_headers(user["token"]),
            json={"root": str(src), "patch": patch, "test_command": "echo unsafe"},
        )
        assert resp.status_code == 400
        assert "测试命令" in resp.json()["detail"]

    def test_fix_verify_applies_patch_without_running_commands(self, env):
        client, _, tmp_path = env
        user = _register(client)
        src = tmp_path / "src"
        src.mkdir()
        (src / "game.js").write_text("let hp = 100;\n", encoding="utf-8")
        patch = (
            "diff --git a/game.js b/game.js\n"
            "--- a/game.js\n+++ b/game.js\n"
            "@@ -1 +1 @@\n-let hp = 100;\n+let hp = 120;\n"
        )
        resp = client.post(
            "/api/console/fixes/verify",
            headers=_headers(user["token"]),
            json={"root": str(src), "patch": patch},
        )
        assert resp.status_code == 200
        result = resp.json()
        assert result["applied"] is True
        assert result["test"] is None
        assert "let hp = 120;" in (Path(result["sandbox_dir"]) / "game.js").read_text(
            encoding="utf-8"
        )
