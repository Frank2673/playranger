"""控制台 API —— 账号、系统资源、任务、事件、修复沙箱。

独立前缀 /api/console，与既有 /api/v1 兼容并存。
"""

from __future__ import annotations

import asyncio
import json
import os
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from playranger import __version__
from playranger.core.security.authorization import Authorization, AuthorizationError
from playranger.platform import auth, db, fixes, system
from playranger.platform.orchestrator import get_orchestrator
from playranger.platform.runner import normalize_game_url, task_output_dir

router = APIRouter(prefix="/api/console", tags=["console"])


# ─── 鉴权 ───────────────────────────────────────────────────────

SESSION_COOKIE = "pr_session"
SESSION_MAX_AGE = 7 * 24 * 3600


def _bearer(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _session_token(
    authorization: str | None,
    session_cookie: str | None,
    session_header: str | None = None,
) -> str | None:
    """会话凭证优先级：自定义头 > Cookie > Bearer。

    魔搭创空间把应用嵌在 modelscope.cn 的 iframe 里，属于第三方上下文：
    - 反代会拦截 Authorization 头；
    - Cookie 被平台改写成 SameSite=None; Partitioned，现代浏览器在第三方
      iframe 中会阻断，表现为"登录成功但立刻过期"。
    因此浏览器端改用非保留自定义头 X-Pr-Session 作为主通道，Cookie 兜底。
    """
    if session_header and session_header.strip():
        return session_header.strip()
    if session_cookie and session_cookie.strip():
        return session_cookie.strip()
    return _bearer(authorization)


def require_user(
    authorization: str | None = Header(default=None),
    pr_session: str | None = Cookie(default=None),
    x_pr_session: str | None = Header(default=None),
) -> dict:
    user = auth.authenticate(_session_token(authorization, pr_session, x_pr_session))
    if user is None:
        raise HTTPException(status_code=401, detail="未登录或 Token 已过期")
    return user


def require_admin(user: dict = Depends(require_user)) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="仅管理员可访问")
    return user


def _public_task(task: dict, include_result: bool = True) -> dict:
    data = db.task_to_public(task, include_result=include_result)
    owner = db.get_user(int(task["user_id"]))
    data["owner"] = owner["username"] if owner else "unknown"
    # 结果里可能包含大字段，列表页只需要摘要
    if not include_result:
        data.pop("result", None)
    return data


def _load_task(task_id: str, user: dict) -> dict:
    task = db.get_task(task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"任务 {task_id} 不存在")
    if user.get("role") != "admin" and int(task["user_id"]) != int(user["id"]):
        raise HTTPException(status_code=403, detail="无权访问该任务")
    return task


# ─── 请求模型 ───────────────────────────────────────────────────


class RegisterRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=32)
    password: str = Field(..., min_length=8, max_length=128)


class LoginRequest(BaseModel):
    username: str
    password: str


class CreateTaskRequest(BaseModel):
    game_url: str = Field(..., description="http(s)/file URL，或本地游戏文件路径")
    authorization: dict[str, Any] = Field(..., description="明确的目标与动作授权声明")
    goal: str = Field("找到所有可复现的缺陷", max_length=500)
    max_steps: int = Field(50, ge=1, le=500)
    seed: int | None = None
    source_root: str = Field("", description="源码根目录（可选，用于定位与修复建议）")
    project_id: str = Field("default", max_length=40)


class ScaleRequest(BaseModel):
    workers: int = Field(..., ge=1, le=32)


class BatchCreateRequest(BaseModel):
    game_urls: list[str] = Field(
        ..., min_length=1, max_length=50, description="多个游戏 URL/路径，每行一个"
    )
    authorization: dict[str, Any] = Field(..., description="批次内每个目标的明确授权声明")
    goal: str = Field("找到所有可复现的缺陷", max_length=500)
    max_steps: int = Field(50, ge=1, le=500)
    seed: int | None = None
    source_root: str = Field("", description="源码根目录（可选）")
    project_id: str = Field("default", max_length=40)


class FixValidateRequest(BaseModel):
    root: str = Field(..., description="源码根目录")
    patch: str = Field(..., description="unified diff 文本")
    test_command: str = Field("", description="已禁用：非空时拒绝执行")
    timeout_s: int = Field(120, ge=5, le=600, description="兼容旧请求，当前不执行测试命令")


# ─── 账号 ───────────────────────────────────────────────────────


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
    )


def _registration_allowed() -> bool:
    """公开注册开关：PLAYRANGER_ALLOW_REGISTER=0 时仅允许首位用户注册。

    部署指南要求首个账号成为管理员后即可关闭公开注册，避免陌生人占用实例。
    """
    raw = os.environ.get("PLAYRANGER_ALLOW_REGISTER", "1").strip().lower()
    if raw in {"0", "false", "no", "off"}:
        return not db.list_users()
    return True


@router.post("/auth/register")
def register(req: RegisterRequest, response: Response) -> dict:
    if not _registration_allowed():
        raise HTTPException(status_code=403, detail="该实例已关闭公开注册")
    try:
        user, token = auth.register(req.username, req.password)
    except auth.AuthError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    db.add_event(None, "info", f"新用户注册：{user['username']}（{user['role']}）")
    _set_session_cookie(response, token)
    return {"token": token, "user": auth.public_user(user)}


@router.post("/auth/login")
def login(req: LoginRequest, response: Response) -> dict:
    try:
        user, token = auth.login(req.username, req.password)
    except auth.AuthError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    _set_session_cookie(response, token)
    return {"token": token, "user": user}


@router.post("/auth/logout")
def logout(
    response: Response,
    authorization: str | None = Header(default=None),
    pr_session: str | None = Cookie(default=None),
    x_pr_session: str | None = Header(default=None),
) -> dict:
    auth.logout(_session_token(authorization, pr_session, x_pr_session))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.get("/auth/me")
def me(user: dict = Depends(require_user)) -> dict:
    return {"user": auth.public_user(user)}


# ─── 系统资源 ───────────────────────────────────────────────────


@router.get("/system")
def system_info(user: dict = Depends(require_user)) -> dict:
    orch = get_orchestrator()
    orch.ensure_started()
    snap = system.snapshot()
    snap["scheduler"] = orch.state()
    snap["version"] = __version__
    snap["db_path"] = str(db.db_path())
    snap["terminal"] = "idle" if orch.state()["active"] == 0 else "busy"
    return snap


# 真机/真实宿主闭环验证登记（人工证据，非本机 probe）。
# 关键区分：probe 的 available 只代表「这台运行机此刻能否驱动该端」，
# 不代表「该端已完成真实闭环验证」。两者必须分列，禁止把「代码就绪」说成「已实测」。
# 每条证据可回溯到 docs/COMPATIBILITY_多端支持矩阵.md；新增真机证据时连同 source 一起更新。
_VERIFICATION_LEDGER: dict[str, dict] = {
    "web": {
        "verified": True,
        "tier": "verified",
        "evidence": "DOM 生产可用；Canvas/WebGL 以 2048 MIT 夹具做真实对照（SHA-256 校验）",
        "scope": "DOM 全链路；Canvas/WebGL 断言须走视觉",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
    },
    "windows": {
        "verified": True,
        "tier": "verified",
        "evidence": "Win11 1600×952 PNG 截图 3/3；静止窗口正确标记 suspected_freeze",
        "scope": "仅 Windows 非游戏窗口截图与静止帧检测；输入、reset 与游戏 E2E 未验证",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
    },
    "android": {
        "verified": False,
        "tier": "unverified",
        "evidence": "代码+单测；本机无 adb/真机，未做闭环",
        "scope": "adb shell input + uiautomator XML；原生渲染节点树可能为空",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
        "next_step": "Android emulator(软件渲染)+adb 跑通，或接真机录证",
    },
    "linux": {
        "verified": False,
        "tier": "unverified",
        "evidence": "代码+单测；无 Linux 宿主，未做闭环",
        "scope": "仅 X11/XWayland + xdotool；Wayland 原生无法注入",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
        "next_step": "Docker + Xvfb + xdotool + llvmpipe 软渲染验证 X11 链路",
    },
    "ios": {
        "verified": False,
        "tier": "blocked",
        "evidence": "代码+单测；无 macOS 宿主，WDA 闭环无法在本环境验证",
        "scope": "需 macOS + WebDriverAgent(8100)；免费证书 7 天重签",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
        "next_step": "外部 Mac CI 跑 WDA；本环境只能保留契约测试，禁止标记已验证",
    },
    "unity-altester": {
        "verified": False,
        "tier": "stub",
        "evidence": "纯协议占位，capabilities 恒为 available=False，真值/动作均未实现",
        "scope": "无；闭环未验证",
        "source": "docs/COMPATIBILITY_多端支持矩阵.md",
        "date": "2026-11-23",
        "next_step": "接入 AltTester WebSocket 协议并用示例 Unity 工程验证",
    },
}


@router.get("/system/capabilities")
def system_capabilities(user: dict = Depends(require_user)) -> dict:
    """兼容探针墙数据：本机动态能力（只读 probe）× 真机闭环验证登记（静态证据）。

    - local：来自 probe_all()/run_doctor()，描述「这台机器现在能不能驱动」，随环境变化。
    - verification：人工真机证据登记，描述「该端有没有真实闭环过」，不随本机环境变化。
    - 矩阵每格同时给两个维度，前端据 tier 上色：verified 绿 / unverified 灰 / blocked 琥珀 / stub 描边。
    """
    from playranger.platform.doctor import run_doctor

    report = run_doctor(network=False)
    rows: list[dict] = []
    for kind, info in report.get("adapters", {}).items():
        ledger = _VERIFICATION_LEDGER.get(
            kind,
            {
                "verified": False,
                "tier": "unverified",
                "evidence": "缺验证登记",
                "source": None,
                "date": None,
            },
        )
        rows.append(
            {
                "kind": kind,
                "local_available": bool(info.get("available")),
                "local_reason": info.get("reason"),
                "local_warning": info.get("warning"),
                "verification": ledger,
            }
        )
    return {
        "os": report.get("os"),
        "summary": report.get("summary"),
        "remediation": report.get("remediation"),
        "rows": rows,
        "legend": {
            "verified": "有真实宿主/真机闭环证据",
            "unverified": "代码+单测就绪，缺真机闭环（显示为未验证）",
            "blocked": "本环境无法验证（需特定硬件/系统）",
            "stub": "协议占位，功能未实现",
        },
        "generated_at": db.now_iso(),
    }


# ─── 任务 ───────────────────────────────────────────────────────


@router.get("/tasks")
def list_tasks(
    limit: int = Query(100, ge=1, le=500),
    user: dict = Depends(require_user),
) -> dict:
    uid = None if user.get("role") == "admin" else int(user["id"])
    rows = db.list_tasks(uid, limit=limit)
    return {"total": len(rows), "tasks": [_public_task(r, include_result=False) for r in rows]}


def _task_authorization(value: Any, game_url: str) -> dict[str, Any]:
    try:
        raw = dict(value)
        targets = []
        declared = raw.get("targets")
        if isinstance(declared, (list, tuple)):
            for target in declared:
                if isinstance(target, str) and not target.startswith(("http://", "https://", "file://")):
                    target = normalize_game_url(target)
                targets.append(target)
            raw["targets"] = targets
        authorization = Authorization.from_mapping(raw)
        authorization.authorize_target(game_url)
        return authorization.to_dict()
    except (AuthorizationError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _enqueue_task(
    user: dict,
    *,
    game_url: str,
    goal: str,
    max_steps: int,
    seed: int | None,
    source_root: str,
    project_id: str,
    authorization: Any,
    batch_id: str = "",
) -> dict:
    """归一化 URL → 落库 → 交给调度器；单任务与批量共用。"""
    try:
        normalized = normalize_game_url(game_url)
        root = fixes.resolve_root(source_root) if source_root.strip() else ""
    except (ValueError, fixes.SandboxError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    task_id = uuid.uuid4().hex[:12]
    scope = _task_authorization(authorization, normalized)
    db.create_task({
        "id": task_id,
        "user_id": int(user["id"]),
        "project_id": project_id or "default",
        "game_url": normalized,
        "goal": goal,
        "max_steps": max_steps,
        "seed": seed,
        "authorization": scope,
        "source_root": str(root) if root else "",
        "batch_id": batch_id or None,
        "status": "queued",
        "output_dir": str(task_output_dir(task_id)),
        "created_at": db.now_iso(),
    })
    task = get_orchestrator().submit(task_id)
    db.add_event(task_id, "info", f"用户 {user['username']} 创建任务：{normalized}")
    return task or db.get_task(task_id) or {}


@router.post("/tasks")
def create_task(req: CreateTaskRequest, user: dict = Depends(require_user)) -> dict:
    task = _enqueue_task(
        user,
        game_url=req.game_url,
        goal=req.goal,
        max_steps=req.max_steps,
        seed=req.seed,
        source_root=req.source_root,
        project_id=req.project_id,
        authorization=req.authorization,
    )
    return {"task": _public_task(task)}


@router.post("/tasks/batch")
def create_tasks_batch(req: BatchCreateRequest, user: dict = Depends(require_user)) -> dict:
    batch_id = "b" + uuid.uuid4().hex[:8]
    created: list[dict] = []
    failed: list[dict] = []
    duplicates: list[dict] = []
    seen: dict[str, int] = {}
    for index, raw in enumerate(req.game_urls):
        url = (raw or "").strip()
        if not url:
            continue
        first = seen.get(url)
        if first is not None:  # 同批重复行只入队一次，避免重复烧浏览器时长
            duplicates.append({"game_url": url, "index": index, "first_index": first})
            continue
        seen[url] = index
        try:
            created.append(_enqueue_task(
                user,
                game_url=url,
                goal=req.goal,
                max_steps=req.max_steps,
                seed=req.seed,
                source_root=req.source_root,
                project_id=req.project_id,
                authorization=req.authorization,
                batch_id=batch_id,
            ))
        except HTTPException as exc:
            failed.append({"game_url": url, "error": str(exc.detail)})
    if not created and failed:
        raise HTTPException(status_code=400, detail="批量任务全部创建失败：" + failed[0]["error"])
    if created:
        db.save_batch(
            batch_id,
            int(user["id"]),
            project_id=req.project_id,
            goal=req.goal,
            max_steps=req.max_steps,
            seed=req.seed,
            source_root=req.source_root or "",
            total=len(created),
            duplicates=duplicates,
            failed=failed,
        )
        db.add_event(
            None,
            "info",
            f"批次 {batch_id} 入队 {len(created)} 个任务"
            f"（重复 {len(duplicates)}，失败 {len(failed)}）",
        )
    return {
        "batch_id": batch_id if created else "",
        "created": [_public_task(t, include_result=False) for t in created],
        "failed": failed,
        "duplicates": duplicates,
        "total": len(created),
    }


@router.get("/batches")
def list_batches(
    limit: int = Query(20, ge=1, le=200),
    offset: int = Query(0, ge=0),
    q: str | None = Query(None, max_length=120),
    regex: bool = Query(False),
    since: str | None = Query(None, max_length=40),
    until: str | None = Query(None, max_length=40),
    user: dict = Depends(require_user),
) -> dict:
    """批次历史列表：分页 + 搜索（包含/正则）+ 时间范围，供前端切换查看历史批次。"""
    uid = None if user.get("role") == "admin" else int(user["id"])
    text = (q or "").strip() or None
    try:
        rows, total = db.list_batches(
            uid, limit=limit, offset=offset, query=text,
            regex=regex, since=since, until=until,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"total": total, "offset": offset, "limit": limit, "batches": rows}


@router.get("/batches/{batch_id}")
def get_batch(batch_id: str, user: dict = Depends(require_user)) -> dict:
    uid = None if user.get("role") == "admin" else int(user["id"])
    record = db.get_batch_record(batch_id)
    if record is not None and uid is not None and int(record["user_id"]) != uid:
        raise HTTPException(status_code=404, detail=f"批次 {batch_id} 不存在或无权访问")
    rows = db.list_batch_tasks(batch_id, user_id=uid, limit=500)
    if record is None and not rows:
        raise HTTPException(status_code=404, detail=f"批次 {batch_id} 不存在或无权访问")
    total, counts = db.batch_status_counts(batch_id, user_id=uid)
    if not total and record is not None:
        total = int(record["total"] or 0)
    return {
        "batch_id": batch_id,
        "total": total,
        "counts": counts,
        "created_at": record["created_at"] if record else None,
        "goal": record["goal"] if record else None,
        "max_steps": record["max_steps"] if record else None,
        "duplicates": record["duplicates_json"] if record else [],
        "failed": record["failed_json"] if record else [],
        "tasks": [_public_task(r, include_result=False) for r in rows],
    }


RERUN_STATUSES = ("failed", "cancelled", "interrupted")


@router.post("/batches/{batch_id}/rerun")
def rerun_batch(batch_id: str, user: dict = Depends(require_user)) -> dict:
    """按批次重跑未完成任务（failed/cancelled/interrupted），生成新批次便于对照。"""
    uid = None if user.get("role") == "admin" else int(user["id"])
    record = db.get_batch_record(batch_id)
    if record is not None and uid is not None and int(record["user_id"]) != uid:
        raise HTTPException(status_code=404, detail=f"批次 {batch_id} 不存在或无权访问")
    rows = db.list_batch_tasks(batch_id, user_id=uid, limit=500)
    if not rows:
        raise HTTPException(status_code=404, detail=f"批次 {batch_id} 不存在或无权访问")
    targets = [row for row in rows if (row.get("status") or "") in RERUN_STATUSES]
    if not targets:
        raise HTTPException(
            status_code=409,
            detail="批次内没有可重跑的未完成任务（仅 failed/cancelled/interrupted 会重跑）",
        )

    owner_id = int(record["user_id"]) if record else int(targets[0]["user_id"])
    owner = db.get_user(owner_id) or {"id": owner_id, "username": f"user#{owner_id}"}
    new_batch = "b" + uuid.uuid4().hex[:8]
    fallback = targets[0]
    goal = (record or {}).get("goal") or fallback.get("goal") or ""
    max_steps = (record or {}).get("max_steps") or fallback.get("max_steps") or 50
    seed = (record or {}).get("seed")
    source_root = (record or {}).get("source_root") or fallback.get("source_root") or ""
    project_id = (record or {}).get("project_id") or fallback.get("project_id") or "default"

    created: list[dict] = []
    failed: list[dict] = []
    for row in targets:
        try:
            created.append(_enqueue_task(
                owner,
                game_url=row["game_url"],
                goal=row.get("goal") or goal,
                max_steps=row.get("max_steps") or max_steps,
                seed=row.get("seed", seed),
                source_root=row.get("source_root") or source_root,
                project_id=row.get("project_id") or project_id,
                authorization=(
                    json.loads(row["authorization_json"])
                    if row.get("authorization_json") else None
                ),
                batch_id=new_batch,
            ))
        except HTTPException as exc:
            failed.append({"game_url": row.get("game_url"), "error": str(exc.detail)})
    if not created:
        raise HTTPException(status_code=400, detail="重跑全部失败：" + (failed[0]["error"] if failed else "未知原因"))

    db.save_batch(
        new_batch,
        owner_id,
        project_id=project_id,
        goal=goal,
        max_steps=max_steps,
        seed=seed,
        source_root=source_root,
        total=len(created),
        duplicates=[],
        failed=failed,
    )
    db.add_event(
        None,
        "info",
        f"批次 {batch_id} 重跑未完成任务 → 新批次 {new_batch}"
        f"（入队 {len(created)}，失败 {len(failed)}）",
    )
    return {
        "batch_id": new_batch,
        "source_batch_id": batch_id,
        "total": len(created),
        "skipped": len(rows) - len(targets),
        "created": [_public_task(t, include_result=False) for t in created],
        "failed": failed,
    }


@router.get("/tasks/{task_id}")
def get_task(task_id: str, user: dict = Depends(require_user)) -> dict:
    task = _load_task(task_id, user)
    return {"task": _public_task(task)}


def _read_steps(task: dict, offset: int, limit: int) -> dict:
    out_dir = Path(task.get("output_dir") or task_output_dir(task["id"]))
    path = out_dir / "steps.jsonl"
    if not path.exists():
        return {"task_id": task["id"], "total": 0, "steps": []}
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    total = len(lines)
    selected = lines[offset: offset + limit]
    steps: list[dict] = []
    for line in selected:
        try:
            steps.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return {"task_id": task["id"], "total": total, "steps": steps}


@router.get("/tasks/{task_id}/steps")
def get_steps(
    task_id: str,
    offset: int = Query(0, ge=0),
    limit: int = Query(200, ge=1, le=500),
    user: dict = Depends(require_user),
) -> dict:
    return _read_steps(_load_task(task_id, user), offset, limit)


def _task_bug_summaries(task: dict) -> list[dict]:
    out_dir = Path(task.get("output_dir") or task_output_dir(task["id"]))
    bug_root = out_dir / "bugs"
    if not bug_root.is_dir():
        return []
    summaries: list[dict] = []
    for child in sorted(bug_root.iterdir()):
        if not child.is_dir():
            continue
        item: dict = {"bug_id": child.name, "bug_dir": str(child)}
        defect_path = child / "defect.json"
        if defect_path.exists():
            try:
                defect = json.loads(defect_path.read_text(encoding="utf-8"))
                item.update({
                    "bug_id": defect.get("bug_id") or child.name,
                    "title": defect.get("title", ""),
                    "anomaly_type": defect.get("anomaly_type", ""),
                    "severity": defect.get("severity", ""),
                    "conclusion": defect.get("conclusion", ""),
                    "description": defect.get("description", ""),
                    "tags": defect.get("tags", []),
                    # 溯源字段：缺陷由哪一步/哪个通道检出，全部来自 defect.json 真实落盘，缺失即为 None。
                    "source": defect.get("source") or {},
                    "provenance_summary": defect.get("provenance_summary") or {},
                    "reproduction_rate": defect.get("reproduction_rate"),
                    "reproduction_attempts": defect.get("reproduction_attempts"),
                    "action_count": defect.get("action_count"),
                })
            except (OSError, json.JSONDecodeError):
                pass
        for name, key in (("fix_plan.json", "fix_plan"), ("provenance.json", "provenance")):
            path = child / name
            if path.exists():
                try:
                    item[key] = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    item[key] = {}
        summaries.append(item)
    return summaries


@router.get("/tasks/{task_id}/bugs")
def get_task_bugs(task_id: str, user: dict = Depends(require_user)) -> dict:
    task = _load_task(task_id, user)
    bugs = _task_bug_summaries(task)
    return {"task_id": task_id, "total": len(bugs), "bugs": bugs}


@router.post("/tasks/{task_id}/stop")
def stop_task(task_id: str, user: dict = Depends(require_user)) -> dict:
    _load_task(task_id, user)
    task = get_orchestrator().stop_task(task_id)
    return {"task": _public_task(task or {})}


@router.post("/tasks/{task_id}/retry")
def retry_task(task_id: str, user: dict = Depends(require_user)) -> dict:
    task = _load_task(task_id, user)
    new_task = get_orchestrator().retry_task(task)
    return {"task": _public_task(new_task)}


@router.get("/tasks/{task_id}/artifacts/{name:path}")
def get_artifact(task_id: str, name: str, user: dict = Depends(require_user)):
    task = _load_task(task_id, user)
    out_dir = Path(task.get("output_dir") or task_output_dir(task["id"])).resolve()
    target = (out_dir / name).resolve()
    if out_dir != target and not target.is_relative_to(out_dir):
        raise HTTPException(status_code=400, detail="非法产物路径")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="产物不存在")
    return FileResponse(str(target))


# ─── 主控指令 ───────────────────────────────────────────────────


@router.post("/scale")
def scale(req: ScaleRequest, user: dict = Depends(require_user)) -> dict:
    state = get_orchestrator().scale(req.workers)
    return {"scheduler": state, "system": system.snapshot()}


@router.post("/pause")
def pause(user: dict = Depends(require_user)) -> dict:
    return {"scheduler": get_orchestrator().pause()}


@router.post("/resume")
def resume(user: dict = Depends(require_user)) -> dict:
    return {"scheduler": get_orchestrator().resume()}


@router.post("/stop-all")
def stop_all(user: dict = Depends(require_user)) -> dict:
    return {"scheduler": get_orchestrator().stop_all()}


# ─── 事件流 ─────────────────────────────────────────────────────


@router.get("/events")
def events(
    since: int = Query(0, ge=0),
    limit: int = Query(200, ge=1, le=500),
    user: dict = Depends(require_user),
) -> dict:
    rows = db.list_events(
        since=since,
        limit=limit,
        user_id=int(user["id"]),
        is_admin=user.get("role") == "admin",
    )
    return {
        "events": rows,
        "last_id": rows[-1]["id"] if rows else since,
    }


def _task_snapshot(user_id: int, is_admin: bool, limit: int = 200) -> dict:
    """任务看板轻量快照：SSE 推送用，避免前端只能靠轮询刷列表。"""
    rows = db.list_tasks(None if is_admin else user_id, limit=limit)
    tasks = [
        {
            "id": row["id"],
            "status": row.get("status"),
            "current_step": row.get("current_step") or 0,
            "max_steps": row.get("max_steps") or 0,
            "bugs_found": row.get("bugs_found") or 0,
            "batch_id": row.get("batch_id"),
        }
        for row in rows
    ]
    return {"tasks": tasks}


@router.get("/stream")
async def stream_events(
    request: Request,
    since: int = Query(0, ge=0),
    token: str | None = Query(None, description="EventSource 无法带自定义头时用查询参数传会话令牌"),
    authorization: str | None = Header(default=None),
    pr_session: str | None = Cookie(default=None),
    x_pr_session: str | None = Header(default=None),
) -> StreamingResponse:
    """SSE 增量事件流：按 since 游标推送新事件，客户端断线可续传。

    除逐条事件（pr_events）外，每 2 秒尝试推送任务快照（pr_snapshot），
    仅在内容变化时下发，前端据此免轮询刷新任务列表。
    """
    credential = _session_token(authorization, pr_session, x_pr_session) or (token or "").strip()
    user = auth.authenticate(credential)
    if user is None:
        raise HTTPException(status_code=401, detail="未登录或 Token 已过期")

    uid = int(user["id"])
    is_admin = user.get("role") == "admin"
    cursor = since

    async def gen():
        nonlocal cursor
        yield ": connected\n\n"
        idle = 0
        tick = 0
        last_snapshot = ""
        while not await request.is_disconnected():
            rows = await asyncio.to_thread(
                db.list_events, since=cursor, limit=200, user_id=uid, is_admin=is_admin
            )
            if rows:
                cursor = int(rows[-1]["id"])
                payload = json.dumps({"events": rows, "last_id": cursor}, ensure_ascii=False)
                yield f"id: {cursor}\nevent: pr_events\ndata: {payload}\n\n"
                idle = 0
            else:
                idle += 1
                if idle % 10 == 0:  # 每 10 秒心跳，避免代理 idle 断流
                    yield ": keep-alive\n\n"
            tick += 1
            if tick % 2 == 0:  # 每 2 秒比较一次快照，内容不变不推送
                snap = await asyncio.to_thread(_task_snapshot, uid, is_admin)
                text = json.dumps(snap, ensure_ascii=False, sort_keys=True)
                if text != last_snapshot:
                    last_snapshot = text
                    yield f"event: pr_snapshot\ndata: {text}\n\n"
            await asyncio.sleep(1.0)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ─── 修复沙箱 ───────────────────────────────────────────────────


@router.post("/fixes/validate")
def validate_fix(req: FixValidateRequest, user: dict = Depends(require_user)) -> dict:
    try:
        result = fixes.validate_patch(req.root, req.patch)
    except fixes.SandboxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return result


@router.post("/fixes/verify")
def verify_fix(req: FixValidateRequest, user: dict = Depends(require_user)) -> dict:
    try:
        result = fixes.verify_patch(req.root, req.patch, test_command=req.test_command)
    except fixes.SandboxError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return result


# ─── 管理员 ─────────────────────────────────────────────────────


@router.get("/admin/users")
def admin_users(user: dict = Depends(require_admin)) -> dict:
    users = db.list_users()
    return {"total": len(users), "users": users}


@router.get("/admin/overview")
def admin_overview(user: dict = Depends(require_admin)) -> dict:
    counts = db.task_counts()
    return {
        "users": len(db.list_users()),
        "tasks": sum(counts.values()),
        "counts": counts,
        "scheduler": get_orchestrator().state(),
    }


# ─── 缺陷聚类 ───────────────────────────────────────────────────


def _cluster_key(bug: dict) -> str:
    """确定性聚类键：异常类型优先，缺失时退回严重度/标题。"""
    atype = str(bug.get("anomaly_type") or "").strip()
    if atype:
        return atype
    sev = str(bug.get("severity") or "").strip()
    title = str(bug.get("title") or "").strip()
    return f"unknown@{sev}" if sev else (title[:40] or "unknown")


def _bump(bucket: dict, name: str) -> None:
    if not name:
        return
    bucket[name] = bucket.get(name, 0) + 1


def _build_defect_clusters() -> dict:
    """按确定性签名聚合所有任务的缺陷包，不引入外部依赖。"""
    tasks = db.list_tasks(limit=500)
    clusters: dict[str, dict] = {}
    total_bugs = 0
    for task in tasks:
        for bug in _task_bug_summaries(task):
            total_bugs += 1
            key = _cluster_key(bug)
            item = clusters.get(key)
            if item is None:
                item = clusters[key] = {
                    "cluster_key": key,
                    "anomaly_type": bug.get("anomaly_type") or key,
                    "count": 0,
                    "severities": {},
                    "conclusions": {},
                    "tags": {},
                    "task_ids": [],
                    "bug_refs": [],
                    "sample_title": "",
                    "sample_description": "",
                    "affected_modules": [],
                    "fix_hints": [],
                }
            item["count"] += 1
            _bump(item["severities"], str(bug.get("severity") or ""))
            _bump(item["conclusions"], str(bug.get("conclusion") or ""))
            for tag in bug.get("tags") or []:
                _bump(item["tags"], str(tag))
            tid = task["id"]
            if tid not in item["task_ids"]:
                item["task_ids"].append(tid)
            item["bug_refs"].append({"task_id": tid, "bug_id": bug.get("bug_id", "")})
            if not item["sample_title"] and bug.get("title"):
                item["sample_title"] = str(bug["title"])
                item["sample_description"] = str(bug.get("description") or "")
            plan = bug.get("fix_plan") or {}
            for module in plan.get("affected_modules") or []:
                if module not in item["affected_modules"]:
                    item["affected_modules"].append(str(module))
            for step in plan.get("fix_steps") or []:
                title = str((step or {}).get("title") or "")
                if title and title not in item["fix_hints"]:
                    item["fix_hints"].append(title)
    rows = sorted(clusters.values(), key=lambda c: (-c["count"], c["cluster_key"]))
    for row in rows:
        row["task_count"] = len(row["task_ids"])
    return {
        "generated_at": db.now_iso(),
        "total_tasks_scanned": len(tasks),
        "total_bugs": total_bugs,
        "total_clusters": len(rows),
        "clusters": rows,
    }


def _clusters_csv(data: dict) -> str:
    import csv
    import io

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "cluster_key", "count", "task_count", "severities", "conclusions",
        "tags", "tasks", "bug_ids", "sample_title", "affected_modules", "fix_hints",
    ])
    for c in data["clusters"]:
        writer.writerow([
            c["cluster_key"],
            c["count"],
            c["task_count"],
            "; ".join(f"{k}={v}" for k, v in sorted(c["severities"].items()) if k),
            "; ".join(f"{k}={v}" for k, v in sorted(c["conclusions"].items()) if k),
            "; ".join(f"{k}={v}" for k, v in sorted(c["tags"].items())),
            "; ".join(c["task_ids"]),
            "; ".join(b["bug_id"] for b in c["bug_refs"]),
            c["sample_title"],
            "; ".join(c["affected_modules"]),
            "; ".join(c["fix_hints"]),
        ])
    return buf.getvalue()


def _clusters_markdown(data: dict) -> str:
    lines = [
        "# 缺陷聚类报告",
        "",
        f"- 生成时间：{data['generated_at']}",
        f"- 扫描任务：{data['total_tasks_scanned']}",
        f"- 缺陷总数：{data['total_bugs']}",
        f"- 聚类数：{data['total_clusters']}",
        "",
        "| 聚类键 | 数量 | 任务数 | 严重度 | 样例标题 |",
        "|---|---|---|---|---|",
    ]
    for c in data["clusters"]:
        sev = ", ".join(f"{k}={v}" for k, v in sorted(c["severities"].items()) if k)
        title = (c["sample_title"] or "-").replace("|", "\\|")
        lines.append(f"| `{c['cluster_key']}` | {c['count']} | {c['task_count']} | {sev or '-'} | {title} |")
    lines.append("")
    for c in data["clusters"]:
        detail = [f"## {c['cluster_key']}（{c['count']} 个）", ""]
        if c["sample_description"]:
            detail.append(f"- 样例描述：{c['sample_description']}")
        if c["affected_modules"]:
            detail.append(f"- 影响模块：{' / '.join(c['affected_modules'])}")
        if c["fix_hints"]:
            detail.append(f"- 修复线索：{'；'.join(c['fix_hints'])}")
        detail.append(f"- 涉及任务：{', '.join(c['task_ids']) or '-'}")
        detail.append(f"- 缺陷 ID：{', '.join(b['bug_id'] for b in c['bug_refs']) or '-'}")
        lines.extend(detail)
        lines.append("")
    return "\n".join(lines)


@router.get("/admin/clusters")
def admin_clusters(user: dict = Depends(require_admin)) -> dict:
    return _build_defect_clusters()


@router.get("/admin/clusters/export")
def admin_clusters_export(
    format: str = Query("json", pattern="^(json|csv|md)$"),
    user: dict = Depends(require_admin),
) -> Response:
    data = _build_defect_clusters()
    if format == "csv":
        body = _clusters_csv(data)
        media, filename = "text/csv; charset=utf-8", "defect-clusters.csv"
    elif format == "md":
        body = _clusters_markdown(data)
        media, filename = "text/markdown; charset=utf-8", "defect-clusters.md"
    else:
        body = json.dumps(data, ensure_ascii=False, indent=2)
        media, filename = "application/json; charset=utf-8", "defect-clusters.json"
    return Response(
        content=body,
        media_type=media,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
