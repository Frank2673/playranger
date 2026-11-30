"""默认拒绝的目标授权声明与执行前校验。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit


class AuthorizationError(ValueError):
    """目标或动作不在授权范围内。"""


@dataclass(frozen=True)
class Authorization:
    basis: str
    evidence: str
    targets: tuple[str, ...]
    allow_actions: frozenset[str] = frozenset()
    allow_reset: bool = False
    allow_page_instrumentation: bool = False
    allowed_origins: tuple[str, ...] = ()

    @classmethod
    def from_value(cls, value: Any) -> Authorization:
        if value is None:
            raise AuthorizationError("缺少授权：必须显式提供目标授权声明")
        if isinstance(value, cls):
            return value
        if not isinstance(value, Mapping):
            raise AuthorizationError("授权声明必须是对象")
        return cls.from_mapping(value)

    @classmethod
    def from_mapping(cls, value: Mapping[str, Any]) -> Authorization:
        known = {
            "basis", "evidence", "targets", "allow_actions", "allow_reset",
            "allow_page_instrumentation", "allowed_origins",
        }
        unknown = set(value) - known
        if unknown:
            raise AuthorizationError(f"授权声明含未知字段: {', '.join(sorted(unknown))}")
        basis = str(value.get("basis") or "").strip().lower()
        if basis not in {"owner", "vendor", "fixture"}:
            raise AuthorizationError("basis 必须是 owner / vendor / fixture")
        evidence = str(value.get("evidence") or "").strip()
        if not evidence:
            raise AuthorizationError("evidence 不能为空")
        targets = _string_tuple(value.get("targets"), "targets")
        if not targets:
            raise AuthorizationError("targets 不能为空")
        actions = frozenset(_string_tuple(value.get("allow_actions") or [], "allow_actions"))
        origins = _origins(value.get("allowed_origins") or [])
        return cls(
            basis=basis,
            evidence=evidence,
            targets=targets,
            allow_actions=actions,
            allow_reset=_strict_bool(value.get("allow_reset", False), "allow_reset"),
            allow_page_instrumentation=_strict_bool(
                value.get("allow_page_instrumentation", False),
                "allow_page_instrumentation",
            ),
            allowed_origins=origins,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "basis": self.basis,
            "evidence": self.evidence,
            "targets": list(self.targets),
            "allow_actions": sorted(self.allow_actions),
            "allow_reset": self.allow_reset,
            "allow_page_instrumentation": self.allow_page_instrumentation,
            "allowed_origins": list(self.allowed_origins),
        }

    def authorize_target(
        self,
        target: str,
        *,
        action: str | None = None,
        reset: bool = False,
        instrumentation: bool = False,
    ) -> None:
        if target not in self.targets:
            raise AuthorizationError(f"目标未授权: {target}")
        if action is not None and action not in self.allow_actions:
            raise AuthorizationError(f"动作未授权: {action}")
        if reset and not self.allow_reset:
            raise AuthorizationError("重置未授权")
        if instrumentation and not self.allow_page_instrumentation:
            raise AuthorizationError("页面插桩未授权")

    def authorize_reset(self) -> None:
        if not self.allow_reset:
            raise AuthorizationError("重置未授权")

    def authorize_instrumentation(self) -> None:
        if not self.allow_page_instrumentation:
            raise AuthorizationError("页面插桩未授权")


def authorize_navigation(auth: Authorization, url: str, *, main_frame: bool) -> None:
    """仅允许精确目标或显式来源；后缀/通配符不能扩大范围。"""
    if not url:
        raise AuthorizationError("导航 URL 为空")
    if main_frame and url in auth.targets:
        return
    origin = url_origin(url)
    if origin and origin in auth.allowed_origins:
        return
    if not main_frame and url in auth.targets:
        return
    raise AuthorizationError(f"导航目标未授权: {url}")


def url_origin(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme in {"http", "https"} and parts.hostname:
        if parts.username or parts.password:
            raise AuthorizationError("导航 URL 不得包含用户信息")
        host = parts.hostname.lower()
        if ":" in host:
            host = f"[{host}]"
        port = f":{parts.port}" if parts.port is not None else ""
        return f"{parts.scheme}://{host}{port}"
    if parts.scheme == "file":
        raise AuthorizationError("file 导航只能使用 targets 中的精确 URL，不支持 allowed_origins")
    raise AuthorizationError(f"不支持的导航 scheme: {parts.scheme or 'unknown'}")


def _string_tuple(value: Any, field: str) -> tuple[str, ...]:
    if not isinstance(value, (list, tuple)):
        raise AuthorizationError(f"{field} 必须是字符串数组")
    result = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise AuthorizationError(f"{field} 含空值或非字符串")
        normalized = item.strip()
        if "*" in normalized:
            raise AuthorizationError(f"{field} 不支持通配符")
        if normalized not in result:
            result.append(normalized)
    return tuple(result)


def _origins(value: Any) -> tuple[str, ...]:
    if not isinstance(value, (list, tuple)):
        raise AuthorizationError("allowed_origins 必须是字符串数组")
    result = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise AuthorizationError("allowed_origins 含空值或非字符串")
        raw = item.strip().rstrip("/")
        parts = urlsplit(raw)
        if parts.path not in {"", "/"} or parts.query or parts.fragment:
            raise AuthorizationError("allowed_origins 只能包含 scheme、host 与 port")
        origin = url_origin(raw)
        if origin not in result:
            result.append(origin)
    return tuple(result)


def _strict_bool(value: Any, field: str) -> bool:
    if not isinstance(value, bool):
        raise AuthorizationError(f"{field} 必须是布尔值")
    return value
