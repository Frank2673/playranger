"""原生窗口会话：把 WindowsAdapter 适配成统一的 ``GameSession``。

这样 A/B/C 三个组件不需要改代码就能驱动端游窗口：
结构化状态来自适配器的场景分类 + OCR 文本 + UI 树摘要，
动作通过适配器模拟键鼠执行（不读内存、不注入进程）。
"""

from __future__ import annotations

import re
from typing import Any

from playranger.core.agent.contracts import (
    ActionResult,
    Observation,
    SessionAction,
    state_diff,
)
from playranger.core.security.authorization import Authorization, AuthorizationError

_HP_RE = re.compile(r"(?:HP|Hp|hp|血量|生命)\s*[:：]?\s*(\d{1,4})")


def extract_hp(ocr_text: str) -> int | None:
    """从 OCR 文本里提取血量；提不到就返回 None（不猜）。"""
    match = _HP_RE.search(ocr_text or "")
    return int(match.group(1)) if match else None


def _node_to_interactable(node: dict[str, Any]) -> dict[str, Any] | None:
    text = str(node.get("text") or node.get("desc") or "").strip()
    center = node.get("center")
    selector = None
    if isinstance(center, (list, tuple)) and len(center) >= 2:
        selector = f"{int(center[0])},{int(center[1])}"
    if not text and not selector:
        return None
    return {
        "id": node.get("automation_id") or node.get("id") or selector,
        "text": text,
        "selector": selector,
        "visible": bool(node.get("visible", True)),
    }


class NativeSession:
    """Windows 原生窗口会话（端游 / 模拟器窗口）。"""

    def __init__(
        self,
        *,
        title: str | None = None,
        pid: int | None = None,
        adapter: Any = None,
        capture_mode: str | None = None,
        ocr: bool = False,
        allow_reset: bool = False,
        authorization: Any = None,
    ) -> None:
        self.authorization = (
            Authorization.from_value(authorization) if authorization is not None else None
        )
        self.title = title
        self.pid = pid
        self.capture_mode = capture_mode
        self.ocr = ocr
        self.allow_reset = allow_reset
        self._adapter = adapter
        self._last_state: dict[str, Any] = {}
        self._pending: Observation | None = None
        self._closed = False

    # ── 生命周期 ─────────────────────────────────────────

    @property
    def authorization_target(self) -> str:
        if self.pid is not None:
            return f"windows:pid:{self.pid}"
        if self.title:
            return f"windows:title:{self.title}"
        raise AuthorizationError("NativeSession 必须显式指定 pid 或精确 title")

    def _require_authorization(
        self, *, action: str | None = None, reset: bool = False
    ) -> None:
        if self.authorization is None:
            raise AuthorizationError("缺少授权：原生会话观察与输入必须显式授权")
        self.authorization.authorize_target(
            self.authorization_target,
            action=action,
            reset=reset,
        )

    def _adapter_or_create(self) -> Any:
        if self._adapter is None:
            from playranger.core.engines.adapters import get_adapter

            kwargs: dict[str, Any] = {
                "ocr": self.ocr,
                "pid": self.pid,
                "authorization": self.authorization,
            }
            if self.capture_mode:
                kwargs["capture_mode"] = self.capture_mode
            self._adapter = get_adapter("windows", self.title or "", **kwargs)
        return self._adapter

    def close(self) -> None:
        self._closed = True

    def __enter__(self) -> "NativeSession":
        self._adapter_or_create()
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    # ── GameSession ──────────────────────────────────────

    def observe(self) -> Observation:
        self._require_authorization()
        if self._pending is not None:
            obs = self._pending
            self._pending = None
            return obs
        return self._capture()

    def act(self, action: SessionAction) -> ActionResult:
        action_type = (action.action_type or "").lower()
        self._require_authorization(action=action_type, reset=action_type == "restart")
        adapter = self._adapter_or_create()
        before = dict(self._last_state)
        result = adapter.execute(action.action_type, action.target, dict(action.params)) or {}
        obs_after = self._capture()
        self._pending = obs_after
        after = dict(obs_after.state)
        return ActionResult(
            action=action,
            ok=bool(result.get("ok")),
            state_before=before,
            state_after=after,
            changed=state_diff(before, after),
            error=result.get("error"),
            duration_ms=float(result.get("duration_ms") or 0.0),
            source="native",
            rejected_by_game=bool(not result.get("ok") and result.get("error")),
        )

    def reset(self, seed: int | None = None) -> Observation:
        """原生会话默认不重启游戏（seed 对端游无意义）。"""
        self._require_authorization(reset=True)
        if self.allow_reset:
            self._adapter_or_create().reset()
            self._pending = None
        return self.observe()

    def info(self) -> dict[str, Any]:
        info: dict[str, Any] = {
            "kind": "native",
            "title": self.title,
            "pid": self.pid,
            "capture_mode": self.capture_mode,
            "ocr": self.ocr,
            "allow_reset": self.allow_reset,
        }
        if self._adapter is not None:
            try:
                info["probe"] = self._adapter.probe()
            except Exception as e:
                info["probe_error"] = str(e)
        return info

    # ── 内部 ─────────────────────────────────────────────

    def _capture(self) -> Observation:
        adapter = self._adapter_or_create()
        raw = dict(adapter.get_state() or {})
        ocr_text = str(raw.get("ocr_text") or "")
        scene = str(raw.get("scene") or "unknown")
        state = {
            "scene": scene,
            "render_mode": raw.get("render_mode"),
            "scene_confidence": raw.get("scene_confidence", 0.0),
            "ocr_text": ocr_text,
            "hp": extract_hp(ocr_text),
            "anomaly": raw.get("anomaly"),
            "loop": raw.get("loop"),
        }
        nodes = raw.get("_nodes") or []
        interactables = [
            item for item in (_node_to_interactable(n) for n in nodes) if item
        ]
        self._last_state = state
        return Observation(
            step=int(raw.get("action_seq") or 0),
            state=state,
            available_actions=list(raw.get("available_actions") or []),
            interactables=interactables[:30],
            scene=scene,
        )
