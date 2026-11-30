"""Windows 原生窗口会话适配的单元测试（不需要真实窗口）。"""

from __future__ import annotations

from playranger.core.agent.contracts import SessionAction
from playranger.core.agent.native_session import NativeSession, extract_hp
from playranger.core.security.authorization import Authorization


def _authorization() -> Authorization:
    return Authorization.from_mapping(
        {
            "basis": "fixture",
            "evidence": "tests/fixtures/owned-game",
            "targets": ["windows:title:Demo"],
            "allow_actions": ["click", "key", "wait"],
            "allow_reset": True,
        }
    )


class FakeAdapter:
    def __init__(self) -> None:
        self.state = {
            "scene": "menu",
            "render_mode": "native_render",
            "scene_confidence": 0.8,
            "ocr_text": "HP: 50 / 100",
            "available_actions": ["click", "key", "wait"],
            "_nodes": [{"text": "开始游戏", "center": [100, 200], "visible": True}],
            "anomaly": None,
            "loop": None,
            "action_seq": 3,
        }
        self.executed: list[tuple] = []
        self.reset_called = False
        self.get_state_calls = 0

    def get_state(self):
        self.get_state_calls += 1
        return dict(self.state)

    def execute(self, action_type, target, params):
        self.executed.append((action_type, target, params))
        self.state = {
            **self.state,
            "scene": "level1",
            "ocr_text": "HP: 100 / 100",
            "action_seq": 4,
        }
        return {"ok": True, "error": None, "duration_ms": 12}

    def reset(self):
        self.reset_called = True

    def probe(self):
        return {"title": "Demo"}


def test_extract_hp_handles_common_labels() -> None:
    assert extract_hp("HP: 50 / 100") == 50
    assert extract_hp("血量：75") == 75
    assert extract_hp("生命 30") == 30
    assert extract_hp("no health here") is None


def test_observe_maps_state_scene_and_interactables() -> None:
    session = NativeSession(title="Demo", adapter=FakeAdapter(), authorization=_authorization())
    obs = session.observe()

    assert obs.scene == "menu"
    assert obs.state["hp"] == 50
    assert obs.state["ocr_text"] == "HP: 50 / 100"
    assert "click" in obs.available_actions
    assert obs.interactables[0]["text"] == "开始游戏"
    assert obs.interactables[0]["selector"] == "100,200"


def test_act_returns_state_diff_and_caches_next_observation() -> None:
    adapter = FakeAdapter()
    session = NativeSession(title="Demo", adapter=adapter, authorization=_authorization())
    session.observe()

    result = session.act(SessionAction("click", "100,200"))

    assert result.ok is True
    assert result.changed["hp"] == {"from": 50, "to": 100}
    assert result.changed["scene"] == {"from": "menu", "to": "level1"}
    assert adapter.executed == [("click", "100,200", {})]

    calls_before = adapter.get_state_calls
    cached = session.observe()
    assert cached.state["scene"] == "level1"
    assert adapter.get_state_calls == calls_before  # 复用了 act 后的观察，没有重复截图


def test_reset_is_noop_unless_allow_reset() -> None:
    adapter = FakeAdapter()
    session = NativeSession(title="Demo", adapter=adapter, authorization=_authorization())

    session.reset(7)
    assert adapter.reset_called is False

    session = NativeSession(title="Demo", adapter=adapter, authorization=_authorization(), allow_reset=True)
    session.reset(7)
    assert adapter.reset_called is True


def test_info_exposes_probe() -> None:
    session = NativeSession(adapter=FakeAdapter(), title="Demo", authorization=_authorization())
    info = session.info()
    assert info["kind"] == "native"
    assert info["title"] == "Demo"
    assert info["probe"]["title"] == "Demo"
