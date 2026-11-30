"""平台基础件测试：账号、持久化、内存并发公式、CDP 兜底、修复沙箱。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from playranger.core.engines import perf
from playranger.core.security.authorization import AuthorizationError
from playranger.platform import auth, db, fixes, system, runner
from playranger.platform.orchestrator import reset_orchestrator


@pytest.fixture()
def platform_env(tmp_path, monkeypatch):
    monkeypatch.setenv("PLAYRANGER_DB_PATH", str(tmp_path / "platform.db"))
    monkeypatch.setenv("PLAYRANGER_WORKSPACE_ROOTS", str(tmp_path))
    monkeypatch.setenv("PLAYRANGER_SANDBOX_ROOT", str(tmp_path / "sandboxes"))
    db.reset_initialized_cache()
    reset_orchestrator()
    yield tmp_path
    reset_orchestrator()
    db.reset_initialized_cache()


class TestAuth:
    def test_first_user_is_admin_second_is_member(self, platform_env):
        admin, token1 = auth.register("owner", "password123")
        member, token2 = auth.register("dev1", "password123")
        assert admin["role"] == "admin"
        assert member["role"] == "member"
        assert token1 != token2

        assert auth.authenticate(token1)["role"] == "admin"
        assert auth.authenticate(token2)["role"] == "member"
        assert auth.authenticate("bad-token") is None

    def test_password_is_hashed_and_verified(self, platform_env):
        user, _ = auth.register("owner", "password123")
        raw = db.get_user(int(user["id"]))
        assert raw["password_hash"] != "password123"
        assert auth.verify_password("password123", raw["salt"], raw["password_hash"])
        assert not auth.verify_password("wrong-password", raw["salt"], raw["password_hash"])

    def test_duplicate_and_weak_credentials_rejected(self, platform_env):
        auth.register("owner", "password123")
        with pytest.raises(auth.AuthError) as dup:
            auth.register("owner", "password456")
        assert dup.value.status == 409
        with pytest.raises(auth.AuthError):
            auth.register("ab", "password123")
        with pytest.raises(auth.AuthError):
            auth.register("user2", "short")
        with pytest.raises(auth.AuthError) as wrong:
            auth.login("owner", "not-the-password")
        assert wrong.value.status == 401

    def test_logout_invalidates_token(self, platform_env):
        _, token = auth.register("owner", "password123")
        assert auth.authenticate(token) is not None
        auth.logout(token)
        assert auth.authenticate(token) is None


class TestSystem:
    def test_recommendation_matches_formula(self):
        assert system.compute_recommendation(32, 16, per_worker_mb_value=1536, reserve_gb_value=2.0, hard_max=8) == 8
        assert system.compute_recommendation(8, 16, per_worker_mb_value=1536, reserve_gb_value=2.0, hard_max=8) == 4
        assert system.compute_recommendation(3, 16, per_worker_mb_value=1536, reserve_gb_value=2.0, hard_max=8) == 1
        assert system.compute_recommendation(1, 2, per_worker_mb_value=1536, reserve_gb_value=2.0, hard_max=8) == 1

    def test_cpu_is_a_cap(self):
        assert system.compute_recommendation(64, 3, per_worker_mb_value=1024, reserve_gb_value=1.0, hard_max=8) == 3

    def test_snapshot_has_recomputable_fields(self):
        snap = system.snapshot()
        assert snap["recommended"] >= 1
        assert snap["recommended"] <= snap["hard_max"]
        assert snap["per_worker_mb"] >= 512
        assert "memory_source" in snap


class TestCdpFallback:
    def _metrics(self, task, script, layout, heap):
        return {
            "TaskDuration": task,
            "ScriptDuration": script,
            "LayoutDuration": layout,
            "JSHeapUsedSize": heap,
        }

    def test_busy_ratio_and_no_fps(self):
        sample = perf.summarize_cdp(
            self._metrics(1.0, 0.5, 0.1, 100 * 1024 * 1024),
            self._metrics(1.8, 1.4, 0.2, 120 * 1024 * 1024),
            1.0,
        )
        assert sample.mode == "cdp_fallback"
        assert sample.fps_unavailable is True
        assert sample.insufficient_data is False
        assert sample.busy_ratio == 0.8
        assert sample.avg_fps == 0.0
        assert sample.violations == []

    def test_busy_overload_and_heap_violation(self):
        sample = perf.summarize_cdp(
            self._metrics(1.0, 0.5, 0.1, 100 * 1024 * 1024),
            self._metrics(1.95, 1.9, 0.1, 900 * 1024 * 1024),
            1.0,
        )
        assert any("主线程忙碌" in v for v in sample.violations)
        assert any("JS 堆" in v for v in sample.violations)
        assert sample.passed is False

    def test_missing_metrics_or_short_window_is_insufficient(self):
        assert perf.summarize_cdp({}, {}, 0.0).insufficient_data is True
        assert perf.summarize_cdp({"TaskDuration": 1}, {"TaskDuration": 2}, 0.05).insufficient_data is True
        fields = perf.build_bug_fields(
            perf.summarize_cdp(
                self._metrics(1.0, 0.5, 0.1, 1),
                self._metrics(2.0, 1.9, 0.1, 1),
                1.0,
            ).to_dict()
        )
        assert "CDP" in fields["description"]
        assert "FPS 不可用" in fields["description"]


PATCH = """diff --git a/game.js b/game.js
--- a/game.js
+++ b/game.js
@@ -1,2 +1,2 @@
 let score = 0;
-let hp = 100;
+let hp = 120;
"""


class TestFixSandbox:
    def _source(self, tmp_path: Path) -> Path:
        src = tmp_path / "src"
        src.mkdir()
        (src / "game.js").write_text("let score = 0;\nlet hp = 100;\n", encoding="utf-8")
        return src

    def test_validate_does_not_modify_source(self, platform_env):
        src = self._source(platform_env)
        result = fixes.validate_patch(str(src), PATCH)
        assert result["ok"] is True
        assert result["files"] == ["game.js"]
        assert (src / "game.js").read_text(encoding="utf-8").endswith("let hp = 100;\n")

    def test_invalid_patch_is_rejected(self, platform_env):
        src = self._source(platform_env)
        bad = PATCH.replace("-let hp = 100;", "-let hp = 999;")
        result = fixes.validate_patch(str(src), bad)
        assert result["ok"] is False

    def test_verify_applies_in_sandbox_only(self, platform_env):
        src = self._source(platform_env)
        result = fixes.verify_patch(str(src), PATCH)
        assert result["ok"] is True
        assert result["applied"] is True
        sandbox_file = Path(result["sandbox_dir"]) / "game.js"
        assert "let hp = 120;" in sandbox_file.read_text(encoding="utf-8")
        assert "let hp = 100;" in (src / "game.js").read_text(encoding="utf-8")

    def test_lf_source_accepts_lf_patch_on_windows(self, platform_env):
        src = platform_env / "src"
        src.mkdir()
        source = src / "game.js"
        source.write_bytes(b"let score = 0;\nlet hp = 100;\n")
        result = fixes.verify_patch(str(src), PATCH)
        assert result["ok"] is True
        assert result["applied"] is True
        assert "let hp = 120;" in (Path(result["sandbox_dir"]) / "game.js").read_text(encoding="utf-8")
        assert source.read_bytes() == b"let score = 0;\nlet hp = 100;\n"

    def test_path_outside_whitelist_is_rejected(self, platform_env):
        outside = platform_env.parent / "outside_root"
        outside.mkdir(exist_ok=True)
        with pytest.raises(fixes.SandboxError):
            fixes.resolve_root(str(outside))

    def test_arbitrary_test_command_is_rejected(self, platform_env):
        src = self._source(platform_env)
        with pytest.raises(fixes.SandboxError, match="不支持.*测试命令"):
            fixes.verify_patch(str(src), PATCH, test_command="echo unsafe")


class TestRunnerAuthorization:
    def test_direct_runner_rejects_missing_authorization_before_output(self, platform_env):
        with pytest.raises(AuthorizationError, match="缺少授权"):
            runner.run_task({
                "id": "no-auth",
                "game_url": "file:///owned-game/index.html",
                "output_dir": str(platform_env / "no-auth"),
            })
        assert not (platform_env / "no-auth").exists()

    @pytest.mark.parametrize(
        ("allow_actions", "allow_instrumentation", "message"),
        [
            (["wait"], True, "sdk_set_seed"),
            (["sdk_set_seed"], False, "页面插桩未授权"),
        ],
    )
    def test_runner_rejects_unauthorized_seed_before_output(
        self, platform_env, allow_actions, allow_instrumentation, message
    ):
        with pytest.raises(AuthorizationError, match=message):
            runner.run_task({
                "id": "unauthorized-seed",
                "game_url": "file:///owned-game/index.html",
                "seed": 42,
                "authorization": {
                    "basis": "fixture",
                    "evidence": "tests/fixtures/owned-game",
                    "targets": ["file:///owned-game/index.html"],
                    "allow_actions": allow_actions,
                    "allow_page_instrumentation": allow_instrumentation,
                },
                "output_dir": str(platform_env / "unauthorized-seed"),
            })
        assert not (platform_env / "unauthorized-seed").exists()

    def test_runner_passes_authorization_without_enabling_instrumentation(
        self, platform_env, monkeypatch
    ):
        captured = {}

        class _Engine:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def start(self):
                raise RuntimeError("stop before browser")

        monkeypatch.setenv("PLAYRANGER_SDK_MODE", "0")
        monkeypatch.setattr(
            "playranger.core.engines.play_engine.PlayEngine", _Engine
        )
        authorization = {
            "basis": "fixture",
            "evidence": "tests/fixtures/owned-game",
            "targets": ["file:///owned-game/index.html"],
            "allow_actions": ["wait"],
            "allow_reset": False,
            "allow_page_instrumentation": False,
            "allowed_origins": [],
        }
        with pytest.raises(RuntimeError, match="stop before browser"):
            runner.run_task({
                "id": "authorized",
                "game_url": "file:///owned-game/index.html",
                "authorization": authorization,
                "output_dir": str(platform_env / "authorized"),
            })
        assert captured["authorization"] == authorization
        assert captured["perf"] is False
        assert captured["settle"] is False


class TestTaskStore:
    def test_legacy_database_gains_authorization_column(self, platform_env):
        user, _ = auth.register("owner", "password123")
        task = db.create_task({
            "id": "legacy-schema",
            "user_id": user["id"],
            "game_url": "file:///demo/index.html",
        })
        with db.connect() as conn:
            conn.execute("ALTER TABLE tasks DROP COLUMN authorization_json")
        db.reset_initialized_cache()
        migrated = db.get_task(task["id"])
        assert migrated["authorization_json"] is None
        assert db.task_to_public(migrated)["authorization"] is None

    def test_tasks_and_events_persist(self, platform_env):
        user, _ = auth.register("owner", "password123")
        task = db.create_task({
            "id": "t-001",
            "user_id": user["id"],
            "game_url": "file:///demo/index.html",
            "goal": "找 bug",
            "output_dir": str(platform_env / "tasks" / "t-001"),
        })
        assert task["status"] == "queued"
        db.add_event("t-001", "info", "入队")
        claimed = db.claim_next_queued()
        assert claimed["id"] == "t-001"
        assert claimed["status"] == "running"
        db.update_task("t-001", status="completed", bugs_found=2,
                       result_json=json.dumps({"total_steps": 5}))
        row = db.get_task("t-001")
        assert row["status"] == "completed"
        public = db.task_to_public(row, include_result=True)
        assert public["result"]["total_steps"] == 5
        events = db.list_events(since=0, user_id=user["id"], is_admin=False)
        assert events and events[-1]["message"] == "入队"
