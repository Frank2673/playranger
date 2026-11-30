"""统一 Agent 契约：结构化状态 / 结构化动作 / 规则闸门 / 会话接口。

A（创作）、B（NPC 与玩法）、C（自动试玩与测试）三个组件共用这一套接口，
保证「读状态 → 决策 → 规则校验 → 执行 → 观察 → 重决策」的闭环只实现一次。

设计约束：
- 不依赖具体引擎：浏览器、原生窗口、内存游戏都实现 ``GameSession`` 即可接入。
- 规则校验分两层：游戏侧（available_actions + interactables）与语义侧（ActionValidator）。
- 所有对象都可序列化，便于写进 trace / 缺陷包 / 评审报告。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable


# ── 结构化动作 ─────────────────────────────────────────────


@dataclass(frozen=True)
class SessionAction:
    """跨组件统一的结构化动作。

    字段与游戏侧 SDK（``window.__playranger__.execute``）以及
    :class:`playranger.core.brain.planner.GameAction` 保持兼容。
    """

    action_type: str
    target: str | None = None
    params: dict[str, Any] = field(default_factory=dict)
    reason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "action_type": self.action_type,
            "target": self.target,
            "params": dict(self.params),
            "reason": self.reason,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SessionAction":
        return cls(
            action_type=str(data.get("action_type") or data.get("type") or ""),
            target=data.get("target"),
            params=dict(data.get("params") or {}),
            reason=str(data.get("reason") or ""),
        )

    @property
    def key(self) -> str:
        """动作指纹，用于循环检测与轨迹去重。"""
        params = ",".join(f"{k}={self.params[k]}" for k in sorted(self.params))
        return f"{self.action_type}|{self.target or ''}|{params}"


# ── 结构化状态 ─────────────────────────────────────────────


def state_diff(before: dict[str, Any], after: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """比较两个状态快照，返回 ``{字段: {"from": x, "to": y}}``。"""
    changed: dict[str, dict[str, Any]] = {}
    for key in sorted(set(before) | set(after)):
        old = before.get(key)
        new = after.get(key)
        if old != new:
            changed[key] = {"from": old, "to": new}
    return changed


@dataclass
class Observation:
    """一次结构化观察。"""

    step: int
    state: dict[str, Any]
    available_actions: list[str] = field(default_factory=list)
    interactables: list[dict[str, Any]] = field(default_factory=list)
    scene: str = "unknown"

    def to_dict(self) -> dict[str, Any]:
        return {
            "step": self.step,
            "state": dict(self.state),
            "available_actions": list(self.available_actions),
            "interactables": [dict(i) for i in self.interactables],
            "scene": self.scene,
        }

    def find_target(self, hint: str | None) -> str | None:
        """把 LLM 给的 id / 文本 / 选择器解析成真实选择器。

        命中顺序：selector 全等 → id 全等 → 文本包含（双向）。
        """
        if not hint:
            return None
        text = hint.strip()
        for item in self.interactables:
            selector = item.get("selector") or (
                f"#{item['id']}" if item.get("id") else None
            )
            if selector and selector == text:
                return selector
        for item in self.interactables:
            if item.get("id") and item["id"] == text:
                return item.get("selector") or f"#{item['id']}"
        for item in self.interactables:
            label = str(item.get("text") or "").strip()
            if label and (label in text or text in label):
                return item.get("selector") or (
                    f"#{item['id']}" if item.get("id") else None
                )
        return None


# ── 规则闸门 ───────────────────────────────────────────────


@dataclass
class ActionVerdict:
    """动作合法性判定。"""

    ok: bool
    layer: str = ""  # game_rules / whitelist / precondition / params
    reason: str = ""
    suggestion: str = ""
    legal_actions: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "layer": self.layer,
            "reason": self.reason,
            "suggestion": self.suggestion,
            "legal_actions": list(self.legal_actions),
        }

    @classmethod
    def allow(cls) -> "ActionVerdict":
        return cls(ok=True)

    @classmethod
    def deny(cls, layer: str, reason: str, suggestion: str = "",
             legal_actions: list[str] | None = None) -> "ActionVerdict":
        return cls(
            ok=False,
            layer=layer,
            reason=reason,
            suggestion=suggestion,
            legal_actions=list(legal_actions or []),
        )


_COORD_RE = r"^\s*(?:xy:|@)?\s*-?[0-9]+(?:\.[0-9]+)?\s*,\s*-?[0-9]+(?:\.[0-9]+)?\s*$"


class RuleGate:
    """把「游戏规则」与「语义校验」合成一道闸门。

    两层：
    1. game_rules —— 动作类型必须在游戏当前报出的 ``available_actions`` 内；
       click 目标必须是当前可交互元素（游戏暴露的 interactables），坐标点击放行。
    2. semantics —— 复用 :class:`ActionValidator` 的白名单 / 前置条件 / 参数校验。
    """

    def __init__(self, validator: Any = None) -> None:
        self.validator = validator
        self.checks = 0
        self.denials: list[dict[str, Any]] = []

    def check(self, action: SessionAction, obs: Observation) -> ActionVerdict:
        self.checks += 1
        verdict = self._check_game_rules(action, obs)
        if not verdict.ok:
            self._remember(action, verdict)
            return verdict

        if self.validator is not None:
            result = self.validator.validate(action, obs.state)
            if not result.ok:
                verdict = ActionVerdict.deny(
                    layer=result.failed_layer or "semantics",
                    reason=result.reason,
                    suggestion=result.suggestion,
                    legal_actions=list(obs.available_actions),
                )
                self._remember(action, verdict)
                return verdict

        return verdict

    def _check_game_rules(self, action: SessionAction, obs: Observation) -> ActionVerdict:
        allowed = list(obs.available_actions or [])
        if allowed and action.action_type not in allowed:
            return ActionVerdict.deny(
                layer="game_rules",
                reason=f"动作 '{action.action_type}' 不在游戏当前允许的动作里",
                suggestion=f"从 {allowed} 中选一个",
                legal_actions=allowed,
            )
        if action.action_type == "click" and action.target:
            import re

            if re.match(_COORD_RE, action.target):
                return ActionVerdict.allow()
            if obs.find_target(action.target) is None:
                labels = [
                    item.get("text") or item.get("id")
                    for item in obs.interactables
                    if item.get("text") or item.get("id")
                ]
                return ActionVerdict.deny(
                    layer="game_rules",
                    reason=f"目标 '{action.target}' 不是当前场景的可交互元素",
                    suggestion=f"可选目标: {labels}",
                    legal_actions=allowed,
                )
        return ActionVerdict.allow()

    def _remember(self, action: SessionAction, verdict: ActionVerdict) -> None:
        self.denials.append({"action": action.to_dict(), **verdict.to_dict()})

    def snapshot(self) -> dict[str, Any]:
        return {"checks": self.checks, "denials": list(self.denials)}


# ── 执行结果与会话接口 ─────────────────────────────────────


@dataclass
class ActionResult:
    """一次结构化动作的执行结果。"""

    action: SessionAction
    ok: bool
    state_before: dict[str, Any] = field(default_factory=dict)
    state_after: dict[str, Any] = field(default_factory=dict)
    changed: dict[str, dict[str, Any]] = field(default_factory=dict)
    error: str | None = None
    duration_ms: float = 0.0
    source: str = ""
    blocked: bool = False
    rejected_by_game: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "action": self.action.to_dict(),
            "ok": self.ok,
            "state_before": dict(self.state_before),
            "state_after": dict(self.state_after),
            "changed": dict(self.changed),
            "error": self.error,
            "duration_ms": self.duration_ms,
            "source": self.source,
            "blocked": self.blocked,
            "rejected_by_game": self.rejected_by_game,
        }


@runtime_checkable
class GameSession(Protocol):
    """任何可被 Agent 驱动的游戏会话。"""

    def observe(self) -> Observation:
        ...

    def act(self, action: SessionAction) -> ActionResult:
        ...

    def reset(self, seed: int | None = None) -> Observation:
        ...

    def info(self) -> dict[str, Any]:
        ...

    def close(self) -> None:
        ...
