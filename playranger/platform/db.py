"""SQLite 持久层 —— 账号、会话、任务、事件。

设计约束：
- 单文件、零运维，适合独立开发者本机使用；
- 每次操作独立连接（WAL），避免 FastAPI 多线程共享连接；
- 任务状态机：queued → running → completed | failed | cancelled | interrupted。
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DB_PATH = "output/platform.db"

def _env_positive(name: str, default: float, cast):
    """读取正数环境变量，缺失或非法时回退默认值（导入时求值，需在 import 前设置）。"""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = cast(raw)
    except ValueError:
        return default
    return value if value > 0 else default


# 正则搜索保护：单次查询的时间预算（秒）、被匹配文本截断长度（字符）。
# 可用 PLAYRANGER_REGEX_BUDGET / PLAYRANGER_REGEX_LIMIT 覆盖。
REGEX_BUDGET_SECONDS = _env_positive("PLAYRANGER_REGEX_BUDGET", 2.0, float)
REGEX_TEXT_LIMIT = _env_positive("PLAYRANGER_REGEX_LIMIT", 512, int)
# 典型的回溯爆炸形态：括号组内已有量词，组外再叠加量词，如 (a+)+、(.*)*。
_RISKY_NESTED_QUANTIFIER = re.compile(r"\([^()]*[*+?][^()]*\)\s*[*+?{]")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin', 'member')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    project_id TEXT NOT NULL DEFAULT 'default',
    game_url TEXT NOT NULL,
    goal TEXT NOT NULL,
    max_steps INTEGER NOT NULL DEFAULT 50,
    seed INTEGER,
    authorization_json TEXT,
    source_root TEXT,
    batch_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    workers INTEGER NOT NULL DEFAULT 1,
    output_dir TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    current_step INTEGER NOT NULL DEFAULT 0,
    total_steps INTEGER NOT NULL DEFAULT 0,
    bugs_found INTEGER NOT NULL DEFAULT 0,
    progress_json TEXT,
    result_json TEXT,
    error TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_batch ON tasks(batch_id, created_at);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT,
    level TEXT NOT NULL DEFAULT 'info',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, id);

CREATE TABLE IF NOT EXISTS batches (
    batch_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    project_id TEXT,
    goal TEXT,
    max_steps INTEGER,
    seed INTEGER,
    source_root TEXT,
    total INTEGER NOT NULL DEFAULT 0,
    duplicates_json TEXT,
    failed_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
);
"""

_INIT_LOCK = threading.Lock()
_INITIALIZED: set[str] = set()

TASK_FIELDS = {
    "project_id",
    "game_url",
    "goal",
    "max_steps",
    "seed",
    "authorization_json",
    "source_root",
    "batch_id",
    "status",
    "workers",
    "output_dir",
    "created_at",
    "started_at",
    "finished_at",
    "current_step",
    "total_steps",
    "bugs_found",
    "progress_json",
    "result_json",
    "error",
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db_path() -> Path:
    """数据库路径；测试可通过 PLAYRANGER_DB_PATH 指向临时文件。"""
    raw = os.environ.get("PLAYRANGER_DB_PATH", "").strip() or DEFAULT_DB_PATH
    path = Path(raw)
    if not path.is_absolute():
        path = Path.cwd() / path
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def reset_initialized_cache() -> None:
    """测试切换数据库路径后清掉 schema 缓存。"""
    with _INIT_LOCK:
        _INITIALIZED.clear()


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    path = db_path()
    conn = sqlite3.connect(str(path), timeout=20, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.isolation_level = None  # 手动事务，避免隐式 BEGIN 冲突
    try:
        # WAL 需要共享内存文件（-shm），在 NFS/网络盘（如魔搭 /mnt/workspace）上会
        # 抛 sqlite3.OperationalError: disk I/O error。默认用 DELETE，单机可显式开 WAL。
        journal = os.environ.get("PLAYRANGER_SQLITE_JOURNAL", "DELETE").strip().upper()
        if journal not in {"DELETE", "TRUNCATE", "PERSIST", "MEMORY", "WAL", "OFF"}:
            journal = "DELETE"
        try:
            conn.execute(f"PRAGMA journal_mode={journal}")
        except sqlite3.OperationalError:
            conn.execute("PRAGMA journal_mode=DELETE")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=10000")
        key = str(path)
        if key not in _INITIALIZED:
            with _INIT_LOCK:
                if key not in _INITIALIZED:
                    conn.executescript(_SCHEMA)
                    # 轻量迁移：老库补 source_root 列
                    columns = {
                        row["name"] for row in conn.execute("PRAGMA table_info(tasks)").fetchall()
                    }
                    if "source_root" not in columns:
                        conn.execute("ALTER TABLE tasks ADD COLUMN source_root TEXT")
                    # 轻量迁移：老库补 batch_id 列（批量入队分组用）
                    if "batch_id" not in columns:
                        conn.execute("ALTER TABLE tasks ADD COLUMN batch_id TEXT")
                    if "authorization_json" not in columns:
                        conn.execute("ALTER TABLE tasks ADD COLUMN authorization_json TEXT")
                    _INITIALIZED.add(key)
        yield conn
    except Exception:
        try:
            conn.rollback()
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


def init_db() -> Path:
    with connect():
        pass
    return db_path()


def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


# ─── 用户 ───────────────────────────────────────────────────────


def create_user(username: str, password_hash: str, salt: str) -> dict:
    """创建用户；表为空时第一个用户自动成为管理员。"""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            count = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
            role = "admin" if count == 0 else "member"
            cur = conn.execute(
                "INSERT INTO users(username, password_hash, salt, role, created_at)"
                " VALUES(?,?,?,?,?)",
                (username, password_hash, salt, role, now_iso()),
            )
            user_id = int(cur.lastrowid)
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
        return {
            "id": user_id,
            "username": username,
            "role": role,
            "created_at": now_iso(),
        }


def get_user_by_username(username: str) -> dict | None:
    with connect() as conn:
        return _row(conn.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone())


def get_user(user_id: int) -> dict | None:
    with connect() as conn:
        return _row(conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())


def list_users() -> list[dict]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT id, username, role, created_at FROM users ORDER BY id"
        ).fetchall()
    return [dict(r) for r in rows]


# ─── 会话 ───────────────────────────────────────────────────────


def create_session(token_hash: str, user_id: int, expires_at: str) -> None:
    with connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO sessions(token_hash, user_id, created_at, expires_at)"
            " VALUES(?,?,?,?)",
            (token_hash, user_id, now_iso(), expires_at),
        )


def get_session_user(token_hash: str) -> dict | None:
    with connect() as conn:
        row = conn.execute(
            "SELECT u.id, u.username, u.role, u.created_at, s.expires_at"
            " FROM sessions s JOIN users u ON u.id = s.user_id"
            " WHERE s.token_hash=?",
            (token_hash,),
        ).fetchone()
        if row is None:
            return None
        data = dict(row)
        if data["expires_at"] <= now_iso():
            conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
            return None
        return data


def delete_session(token_hash: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))


def purge_expired_sessions() -> int:
    with connect() as conn:
        cur = conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_iso(),))
        return int(cur.rowcount or 0)


# ─── 任务 ───────────────────────────────────────────────────────


def create_task(task: dict) -> dict:
    payload = {
        "id": task["id"],
        "user_id": int(task["user_id"]),
        "project_id": task.get("project_id") or "default",
        "game_url": task["game_url"],
        "goal": task.get("goal") or "找到所有可复现的缺陷",
        "max_steps": int(task.get("max_steps") or 50),
        "seed": task.get("seed"),
        "authorization_json": (
            json.dumps(task["authorization"], ensure_ascii=False, sort_keys=True)
            if task.get("authorization") is not None else None
        ),
        "source_root": task.get("source_root"),
        "batch_id": task.get("batch_id") or None,
        "status": task.get("status") or "queued",
        "workers": int(task.get("workers") or 1),
        "output_dir": task.get("output_dir"),
        "created_at": task.get("created_at") or now_iso(),
        "started_at": task.get("started_at"),
        "finished_at": task.get("finished_at"),
        "current_step": int(task.get("current_step") or 0),
        "total_steps": int(task.get("total_steps") or 0),
        "bugs_found": int(task.get("bugs_found") or 0),
        "progress_json": task.get("progress_json"),
        "result_json": task.get("result_json"),
        "error": task.get("error"),
    }
    with connect() as conn:
        conn.execute(
            "INSERT INTO tasks(id, user_id, project_id, game_url, goal, max_steps, seed,"
            " authorization_json, source_root, batch_id, status, workers, output_dir, created_at, started_at,"
            " finished_at, current_step, total_steps, bugs_found, progress_json,"
            " result_json, error)"
            " VALUES(:id, :user_id, :project_id, :game_url, :goal, :max_steps, :seed,"
            " :authorization_json, :source_root, :batch_id, :status, :workers, :output_dir, :created_at, :started_at,"
            " :finished_at, :current_step, :total_steps, :bugs_found, :progress_json,"
            " :result_json, :error)",
            payload,
        )
    return get_task(task["id"]) or payload


def get_task(task_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    return _row(row)


def save_batch(
    batch_id: str,
    user_id: int,
    *,
    project_id: str,
    goal: str,
    max_steps: int,
    seed: int | None,
    source_root: str,
    total: int,
    duplicates: list[dict],
    failed: list[dict],
) -> None:
    """落库批次元数据：重复/失败明细刷新页面后仍可查。"""
    now = now_iso()
    with connect() as conn:
        conn.execute(
            "INSERT INTO batches(batch_id, user_id, project_id, goal, max_steps, seed,"
            " source_root, total, duplicates_json, failed_json, created_at, updated_at)"
            " VALUES(:batch_id, :user_id, :project_id, :goal, :max_steps, :seed,"
            " :source_root, :total, :duplicates_json, :failed_json, :created_at, :updated_at)"
            " ON CONFLICT(batch_id) DO UPDATE SET total=excluded.total,"
            " duplicates_json=excluded.duplicates_json, failed_json=excluded.failed_json,"
            " updated_at=excluded.updated_at",
            {
                "batch_id": batch_id,
                "user_id": user_id,
                "project_id": project_id,
                "goal": goal,
                "max_steps": max_steps,
                "seed": seed,
                "source_root": source_root,
                "total": total,
                "duplicates_json": json.dumps(duplicates, ensure_ascii=False),
                "failed_json": json.dumps(failed, ensure_ascii=False),
                "created_at": now,
                "updated_at": now,
            },
        )
    prune_batches()


def prune_batches(keep: int | None = None, max_age_days: int | None = None) -> int:
    """清理批次元数据：只保留最近 keep 个且不超过 max_age_days；不动任务表。

    参数为 None 时读 PLAYRANGER_BATCH_KEEP / PLAYRANGER_BATCH_MAX_AGE_DAYS（默认 50 / 30 天）。
    """
    if keep is None:
        try:
            keep = int(os.environ.get("PLAYRANGER_BATCH_KEEP", "50"))
        except ValueError:
            keep = 50
    if max_age_days is None:
        try:
            max_age_days = int(os.environ.get("PLAYRANGER_BATCH_MAX_AGE_DAYS", "30"))
        except ValueError:
            max_age_days = 30
    keep = max(1, int(keep))
    cutoff = (datetime.now(timezone.utc) - timedelta(days=max(1, int(max_age_days)))
              ).isoformat(timespec="seconds")
    with connect() as conn:
        cur = conn.execute(
            "DELETE FROM batches WHERE created_at < ? OR batch_id NOT IN ("
            " SELECT batch_id FROM batches ORDER BY created_at DESC, rowid DESC LIMIT ?)",
            (cutoff, keep),
        )
        return cur.rowcount


def get_batch_record(batch_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM batches WHERE batch_id=?", (batch_id,)).fetchone()
    if row is None:
        return None
    data = dict(row)
    for key in ("duplicates_json", "failed_json"):
        try:
            data[key] = json.loads(data.get(key) or "[]")
        except json.JSONDecodeError:
            data[key] = []
    return data


def normalize_batch_time(raw: str | None, end_of_day: bool = False) -> str | None:
    """把日期 / ISO 时间统一为 UTC 秒级 ISO，便于与 created_at 字符串比较。

    - 纯日期（YYYY-MM-DD）按 UTC 当天 00:00:00 起算；end_of_day=True 取 23:59:59；
    - 带时区的时间换算到 UTC，不带时区按 UTC；
    - 空值返回 None，非法格式抛 ValueError（由接口层转为 400）。
    """
    text = (raw or "").strip()
    if not text:
        return None
    try:
        if len(text) == 10:
            value = datetime.fromisoformat(text).replace(tzinfo=timezone.utc)
            if end_of_day:
                value = value + timedelta(days=1) - timedelta(seconds=1)
        else:
            value = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"时间格式无效：{raw}") from exc
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def list_batches(
    user_id: int | None = None,
    limit: int = 20,
    offset: int = 0,
    query: str | None = None,
    regex: bool = False,
    since: str | None = None,
    until: str | None = None,
) -> tuple[list[dict], int]:
    """分页列出批次，返回 (items, 匹配总数)。

    query 默认按批次号/目标做包含匹配；regex=True 时按正则匹配（忽略大小写）。
    since / until 为时间范围（since 含、until 含），格式见 normalize_batch_time。
    状态计数按库内聚合，不受明细行数上限影响。
    """
    limit = max(1, min(int(limit), 200))
    offset = max(0, int(offset))
    since_at = normalize_batch_time(since, end_of_day=False)
    until_at = normalize_batch_time(until, end_of_day=True)
    where = []
    params: list = []
    if user_id is not None:
        where.append("user_id=?")
        params.append(user_id)
    compiled = None
    if query:
        if regex:
            if _RISKY_NESTED_QUANTIFIER.search(query):
                raise ValueError("正则包含嵌套量词（如 (a+)+），可能触发回溯爆炸，请简化表达式")
            try:
                compiled = re.compile(query, re.IGNORECASE)
            except re.error as exc:
                raise ValueError(f"正则表达式无效：{exc}") from exc
            where.append("(batch_id REGEXP ? OR goal REGEXP ?)")
            params.extend([query, query])
        else:
            escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            where.append("(batch_id LIKE ? ESCAPE '\\' OR goal LIKE ? ESCAPE '\\')")
            params.extend([f"%{escaped}%", f"%{escaped}%"])
    if since_at:
        where.append("created_at >= ?")
        params.append(since_at)
    if until_at:
        where.append("created_at <= ?")
        params.append(until_at)
    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    timed_out = False
    with connect() as conn:
        if compiled is not None:
            deadline = time.monotonic() + REGEX_BUDGET_SECONDS
            state = {"timeout": False}

            def over_budget() -> bool:
                return time.monotonic() > deadline

            def regexp_match(_pattern: str, value: str | None) -> int:
                # 已超预算则直接短路；单次匹配后再核对预算，超时标记让整次查询失败。
                if state["timeout"] or over_budget():
                    state["timeout"] = True
                    return 0
                hit = compiled.search((value or "")[:REGEX_TEXT_LIMIT])
                if over_budget():
                    state["timeout"] = True
                return 1 if hit else 0

            conn.create_function("regexp", 2, regexp_match, deterministic=True)
            # 每 2 万条 VM 指令检查一次预算，让无法在单次匹配内中断的长扫描被整体中止。
            conn.set_progress_handler(lambda: 1 if over_budget() else 0, 20000)
        try:
            total = int(conn.execute(
                f"SELECT COUNT(*) FROM batches{where_sql}", params,
            ).fetchone()[0])
            rows = conn.execute(
                "SELECT batch_id, user_id, project_id, goal, total, created_at, updated_at"
                f" FROM batches{where_sql} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
        except sqlite3.OperationalError as exc:
            if compiled is not None and "interrupted" in str(exc).lower():
                timed_out = True
            else:
                raise
        finally:
            if compiled is not None:
                conn.set_progress_handler(None, 0)
        if compiled is not None and state["timeout"]:
            timed_out = True
        if timed_out:
            raise ValueError(
                f"正则执行超出 {REGEX_BUDGET_SECONDS:g} 秒预算，请简化表达式或改用包含模式"
            )
        items = [dict(r) for r in rows]
        if not items:
            return [], total
        ids = [item["batch_id"] for item in items]
        marks = ",".join("?" for _ in ids)
        if user_id is None:
            count_rows = conn.execute(
                f"SELECT batch_id, status, COUNT(*) AS n FROM tasks"
                f" WHERE batch_id IN ({marks}) GROUP BY batch_id, status",
                ids,
            ).fetchall()
        else:
            count_rows = conn.execute(
                f"SELECT batch_id, status, COUNT(*) AS n FROM tasks"
                f" WHERE batch_id IN ({marks}) AND user_id=? GROUP BY batch_id, status",
                (*ids, user_id),
            ).fetchall()
    by_batch: dict[str, dict[str, int]] = {}
    for row in count_rows:
        by_batch.setdefault(row["batch_id"], {})[(row["status"] or "unknown")] = int(row["n"])
    out = []
    for item in items:
        counts = by_batch.get(item["batch_id"], {})
        out.append({**item, "counts": counts, "total": sum(counts.values()) or int(item["total"] or 0)})
    return out, total


def list_tasks(user_id: int | None = None, limit: int = 100) -> list[dict]:
    limit = max(1, min(int(limit), 500))
    with connect() as conn:
        if user_id is None:
            rows = conn.execute(
                "SELECT * FROM tasks ORDER BY created_at DESC, rowid DESC LIMIT ?", (limit,)
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE user_id=?"
                " ORDER BY created_at DESC, rowid DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
    return [dict(r) for r in rows]


def list_batch_tasks(batch_id: str, user_id: int | None = None, limit: int = 200) -> list[dict]:
    """按 batch_id 取一批任务；user_id 为 None 表示管理员看全部。"""
    limit = max(1, min(int(limit), 500))
    with connect() as conn:
        if user_id is None:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE batch_id=?"
                " ORDER BY created_at ASC, rowid ASC LIMIT ?",
                (batch_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE batch_id=? AND user_id=?"
                " ORDER BY created_at ASC, rowid ASC LIMIT ?",
                (batch_id, user_id, limit),
            ).fetchall()
    return [dict(r) for r in rows]


def batch_status_counts(batch_id: str, user_id: int | None = None) -> tuple[int, dict[str, int]]:
    """按批次在库里聚合状态计数，不受明细查询行数上限影响。"""
    with connect() as conn:
        if user_id is None:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS n FROM tasks WHERE batch_id=? GROUP BY status",
                (batch_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS n FROM tasks WHERE batch_id=? AND user_id=?"
                " GROUP BY status",
                (batch_id, user_id),
            ).fetchall()
    counts = {(row["status"] or "unknown"): int(row["n"]) for row in rows}
    return sum(counts.values()), counts


def update_task(task_id: str, **fields: Any) -> None:
    clean = {k: v for k, v in fields.items() if k in TASK_FIELDS}
    if not clean:
        return
    assignments = ", ".join(f"{k}=?" for k in clean)
    with connect() as conn:
        conn.execute(
            f"UPDATE tasks SET {assignments} WHERE id=?",
            (*clean.values(), task_id),
        )


def claim_next_queued() -> dict | None:
    """原子地把最早排队的任务置为 running 并返回（多 worker 不会重复领）。"""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT * FROM tasks WHERE status='queued'"
                " ORDER BY created_at ASC, rowid ASC LIMIT 1"
            ).fetchone()
            if row is None:
                conn.execute("COMMIT")
                return None
            task_id = row["id"]
            conn.execute(
                "UPDATE tasks SET status='running', started_at=? WHERE id=?",
                (now_iso(), task_id),
            )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
    task = dict(row)
    task["status"] = "running"
    task["started_at"] = now_iso()
    return task


def queued_task_ids() -> list[str]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT id FROM tasks WHERE status='queued' ORDER BY created_at ASC, rowid ASC"
        ).fetchall()
    return [r["id"] for r in rows]


def enqueue_task(task_id: str) -> None:
    """幂等入队：只把非 queued/running 的任务置回 queued。

    条件更新是原子的，避免「提交时把调度器刚领走的 running 写回 queued」，
    否则同一个任务会被领取两次。
    """
    with connect() as conn:
        conn.execute(
            "UPDATE tasks SET status='queued', finished_at=NULL, error=NULL"
            " WHERE id=? AND status NOT IN ('queued','running')",
            (task_id,),
        )


def task_counts() -> dict[str, int]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT status, COUNT(*) AS c FROM tasks GROUP BY status"
        ).fetchall()
    return {r["status"]: int(r["c"]) for r in rows}


def mark_running_interrupted(reason: str = "服务进程重启，任务被中断") -> int:
    """启动时把遗留 running 任务标记为 interrupted，避免永久占位。"""
    with connect() as conn:
        ids = [
            r["id"]
            for r in conn.execute("SELECT id FROM tasks WHERE status='running'").fetchall()
        ]
        if not ids:
            return 0
        stamp = now_iso()
        for task_id in ids:
            conn.execute(
                "UPDATE tasks SET status='interrupted', finished_at=?, error=? WHERE id=?",
                (stamp, reason, task_id),
            )
            conn.execute(
                "INSERT INTO events(task_id, level, message, created_at) VALUES(?,?,?,?)",
                (task_id, "warn", reason, stamp),
            )
    return len(ids)


# ─── 事件 ───────────────────────────────────────────────────────


def add_event(task_id: str | None, level: str, message: str) -> int:
    with connect() as conn:
        cur = conn.execute(
            "INSERT INTO events(task_id, level, message, created_at) VALUES(?,?,?,?)",
            (task_id, level, str(message)[:1000], now_iso()),
        )
        return int(cur.lastrowid)


def list_events(
    since: int = 0,
    limit: int = 200,
    user_id: int | None = None,
    is_admin: bool = False,
) -> list[dict]:
    limit = max(1, min(int(limit), 500))
    sql = (
        "SELECT e.id, e.task_id, e.level, e.message, e.created_at"
        " FROM events e LEFT JOIN tasks t ON t.id = e.task_id"
        " WHERE e.id > ?"
    )
    params: list[Any] = [int(since)]
    if not is_admin:
        sql += " AND (e.task_id IS NULL OR t.user_id = ?)"
        params.append(int(user_id or -1))
    sql += " ORDER BY e.id ASC LIMIT ?"
    params.append(limit)
    with connect() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [dict(r) for r in rows]


def reset_platform_data() -> None:
    """仅供测试/演示重置：清空任务与事件，保留账号。"""
    with connect() as conn:
        conn.execute("DELETE FROM events")
        conn.execute("DELETE FROM tasks")


def task_to_public(row: dict, include_result: bool = False) -> dict:
    """把数据库行转成 API 友好的结构。"""
    progress: dict = {}
    if row.get("progress_json"):
        try:
            progress = json.loads(row["progress_json"])
        except (TypeError, json.JSONDecodeError):
            progress = {}
    result = None
    if include_result and row.get("result_json"):
        try:
            result = json.loads(row["result_json"])
        except (TypeError, json.JSONDecodeError):
            result = None
    authorization = None
    if row.get("authorization_json"):
        try:
            authorization = json.loads(row["authorization_json"])
        except (TypeError, json.JSONDecodeError):
            authorization = None
    return {
        "id": row["id"],
        "user_id": row["user_id"],
        "project_id": row.get("project_id") or "default",
        "game_url": row["game_url"],
        "goal": row["goal"],
        "max_steps": row["max_steps"],
        "seed": row.get("seed"),
        "authorization": authorization,
        "source_root": row.get("source_root"),
        "batch_id": row.get("batch_id"),
        "status": row["status"],
        "created_at": row.get("created_at"),
        "started_at": row.get("started_at"),
        "finished_at": row.get("finished_at"),
        "current_step": row.get("current_step") or 0,
        "total_steps": row.get("total_steps") or 0,
        "bugs_found": row.get("bugs_found") or 0,
        "progress": progress,
        "error": row.get("error"),
        "output_dir": row.get("output_dir"),
        "result": result,
    }
