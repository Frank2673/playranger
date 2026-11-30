"""统一目标授权策略：默认拒绝、精确匹配、能力最小化。"""

from __future__ import annotations

import pytest

from playranger.core.engines.adapters.native_base import NativeAdapterBase
from playranger.core.security.authorization import (
    Authorization,
    AuthorizationError,
    authorize_navigation,
)


def _authorization(**overrides):
    values = {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": ["file:///owned-game/index.html"],
        "allow_actions": ["click", "keypress", "wait"],
    }
    values.update(overrides)
    return Authorization.from_mapping(values)


def test_missing_authorization_is_rejected():
    with pytest.raises(AuthorizationError, match="缺少授权"):
        Authorization.from_value(None)


@pytest.mark.parametrize("basis", ["", "self-claimed", "guessed"])
def test_invalid_basis_is_rejected(basis):
    with pytest.raises(AuthorizationError, match="basis"):
        _authorization(basis=basis)


def test_empty_evidence_and_targets_are_rejected():
    with pytest.raises(AuthorizationError, match="evidence"):
        _authorization(evidence="  ")
    with pytest.raises(AuthorizationError, match="targets"):
        _authorization(targets=[])


def test_target_must_match_exactly():
    auth = _authorization()
    with pytest.raises(AuthorizationError, match="目标未授权"):
        auth.authorize_target("file:///other-game/index.html")


def test_action_reset_and_instrumentation_are_independent():
    auth = _authorization()
    auth.authorize_target("file:///owned-game/index.html", action="click")
    with pytest.raises(AuthorizationError, match="动作未授权"):
        auth.authorize_target("file:///owned-game/index.html", action="restart")
    with pytest.raises(AuthorizationError, match="重置未授权"):
        auth.authorize_reset()
    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        auth.authorize_instrumentation()


def test_allowed_origin_does_not_expand_primary_target_allowlist():
    auth = _authorization(
        targets=["https://owned.example/start"],
        allowed_origins=["https://cdn.example"],
    )
    authorize_navigation(auth, "https://owned.example/start", main_frame=True)
    authorize_navigation(auth, "https://cdn.example/child", main_frame=True)
    authorize_navigation(auth, "https://cdn.example/embed", main_frame=False)
    with pytest.raises(AuthorizationError):
        authorize_navigation(auth, "https://cdn.example.evil/child", main_frame=True)
    with pytest.raises(AuthorizationError):
        authorize_navigation(auth, "https://owned.example/other", main_frame=True)


def test_file_origin_cannot_authorize_other_local_files():
    with pytest.raises(AuthorizationError, match="file"):
        _authorization(allowed_origins=["file:///"])
    auth = _authorization()
    authorize_navigation(auth, "file:///owned-game/index.html", main_frame=True)
    with pytest.raises(AuthorizationError, match="file"):
        authorize_navigation(auth, "file:///etc/secrets", main_frame=True)


class _FakeNative(NativeAdapterBase):
    name = "fixture"
    platform_id = "fixture"

    def __init__(self, authorization=None):
        self.authorization = authorization
        self.calls = 0

    @property
    def authorization_target(self):
        return "fixture:window:42"

    def probe(self):
        return {"available": True}

    def get_state(self):
        self._require_authorization()
        self.calls += 1
        return {}

    def execute(self, action_type, target=None, params=None):
        self._require_authorization(action=action_type)
        self.calls += 1
        return {"ok": True}

    def reset(self):
        self._require_authorization(reset=True)
        self.calls += 1


def _native_authorization(**overrides):
    values = {"targets": ["fixture:window:42"], "allow_actions": ["tap"]}
    values.update(overrides)
    return _authorization(**values)


def test_native_observation_requires_authorization():
    adapter = _FakeNative()
    with pytest.raises(AuthorizationError):
        adapter.get_state()
    assert adapter.calls == 0


def test_native_target_action_and_reset_are_checked():
    adapter = _FakeNative(_native_authorization())
    adapter.get_state()
    adapter.execute("tap")
    with pytest.raises(AuthorizationError, match="动作未授权"):
        adapter.execute("restart")
    with pytest.raises(AuthorizationError, match="重置未授权"):
        adapter.reset()
    assert adapter.calls == 2


def test_native_wrong_window_is_rejected_before_io():
    auth = _authorization(targets=["fixture:window:99"], allow_actions=["tap"])
    adapter = _FakeNative(auth)
    with pytest.raises(AuthorizationError, match="目标未授权"):
        adapter.get_state()
    assert adapter.calls == 0
