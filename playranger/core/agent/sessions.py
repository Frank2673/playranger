"""游戏会话实现：把具体引擎适配成统一的 ``GameSession``。

当前提供浏览器会话（PlayEngine + ``window.__playranger__``）。
原生窗口 / 内存游戏后续只要实现 ``observe/act/reset/info/close`` 即可复用
A（创作）、B（NPC）、C（测试）三个组件，不需要改 Agent 代码。
"""

from __future__ import annotations

from typing import Any

from playranger.core.agent.contracts import (
    ActionResult,
    Observation,
    SessionAction,
    state_diff,
)
from playranger.core.security.authorization import Authorization, AuthorizationError


class BrowserSession:
    """浏览器游戏会话（SDK 模式优先）。

    结构化状态来自页面注入的 ``window.__playranger__.observe()``，
    动作通过 ``window.__playranger__.execute()`` 执行；两者都由游戏自己实现，
    因此 Agent 不读内存、不逆向、不注入进程。
    """

    def __init__(
        self,
        url: str,
        *,
        headless: bool = True,
        seed: int | None = None,
        sdk_mode: bool = True,
        viewport: tuple[int, int] = (1280, 720),
        executable_path: str | None = None,
        engine: Any = None,
        authorization: Any = None,
    ) -> None:
        self.authorization = (
            Authorization.from_value(authorization) if authorization is not None else None
        )
        self.url = url
        self.seed = seed
        self.headless = headless
        self.sdk_mode = sdk_mode
        self.viewport = viewport
        self.executable_path = executable_path
        self._engine = engine
        self._closed = False
        self.close_error: str | None = None

    # ── 生命周期 ──────────────────────────────────────────

    def _require_authorization(
        self,
        *,
        action: str | None = None,
        reset: bool = False,
        instrumentation: bool = False,
    ) -> Authorization:
        if self.authorization is None:
            raise AuthorizationError("缺少授权：浏览器会话必须显式提供目标授权声明")
        self.authorization.authorize_target(
            self.url,
            action=action,
            reset=reset,
            instrumentation=instrumentation,
        )
        return self.authorization

    def _engine_or_create(self) -> Any:
        # settle 默认开启，因此创建引擎前必须先取得页面插桩授权。
        self._require_authorization(instrumentation=True)
        if self._engine is None:
            from playranger.core.engines.play_engine import PlayEngine

            self._engine = PlayEngine(
                url=self.url,
                headless=self.headless,
                sdk_mode=self.sdk_mode,
                seed=self.seed,
                viewport=self.viewport,
                executable_path=self.executable_path,
                authorization=self.authorization,
            )
            self._engine.start()
        return self._engine

    def start(self) -> "BrowserSession":
        self._engine_or_create()
        return self

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self._engine is not None:
            try:
                self._engine.close()
            except Exception as e:  # 关闭失败不应掩盖主流程结果
                self.close_error = str(e)

    def __enter__(self) -> "BrowserSession":
        return self.start()

    def __exit__(self, *args: Any) -> None:
        self.close()

    # ── GameSession ──────────────────────────────────────

    def observe(self) -> Observation:
        engine = self._engine_or_create()
        game_state = engine.read_state()
        raw = dict(game_state.raw or {})
        raw.setdefault("scene", game_state.scene)
        return Observation(
            step=int(getattr(engine, "logic_step", 0)),
            state=raw,
            available_actions=list(game_state.available_actions),
            interactables=[dict(i) for i in game_state.interactables],
            scene=str(game_state.scene),
        )

    def act(self, action: SessionAction) -> ActionResult:
        self._require_authorization(action=action.action_type)
        engine = self._engine_or_create()
        record = engine.execute(
            action.action_type,
            action.target,
            dict(action.params),
        )
        before = dict(record.state_before or {})
        after = dict(record.state_after or {})
        error = record.error
        return ActionResult(
            action=action,
            ok=bool(record.ok),
            state_before=before,
            state_after=after,
            changed=state_diff(before, after),
            error=error,
            duration_ms=float(record.duration_ms or 0.0),
            source="browser_sdk" if self.sdk_mode else "browser_dom",
            rejected_by_game=bool(not record.ok and error),
        )

    def reset(self, seed: int | None = None) -> Observation:
        self._require_authorization(action="sdk_reset", reset=True)
        if seed is not None:
            self._require_authorization(action="sdk_set_seed", instrumentation=True)
        engine = self._engine_or_create()
        if seed is not None:
            self.seed = seed
            engine.sdk_set_seed(seed)
        engine.sdk_reset()
        return self.observe()

    def info(self) -> dict[str, Any]:
        info: dict[str, Any] = {
            "kind": "browser",
            "url": self.url,
            "seed": self.seed,
            "headless": self.headless,
            "sdk_mode": self.sdk_mode,
            "viewport": list(self.viewport),
        }
        if self._engine is not None:
            try:
                info["seed_mode"] = self._engine.seed_mode
                info["capabilities"] = self._engine.get_capabilities()
            except Exception as e:
                info["probe_error"] = str(e)
        return info
