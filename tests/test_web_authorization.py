"""浏览器执行前的目标、动作与插桩授权。"""

from __future__ import annotations

import pytest

from playranger.core.engines.play_engine import PlayEngine
from playranger.core.security.authorization import AuthorizationError

URL = "file:///owned-game/index.html"


def _auth(**overrides):
    values = {
        "basis": "fixture",
        "evidence": "tests/fixtures/owned-game",
        "targets": [URL],
        "allow_actions": ["click", "wait", "goto"],
        "allow_page_instrumentation": True,
    }
    values.update(overrides)
    return values


def test_start_without_authorization_does_not_launch_browser(monkeypatch):
    launched = []
    monkeypatch.setattr("playranger.core.engines.play_engine.sync_playwright", lambda: launched.append(True))
    engine = PlayEngine(URL)
    with pytest.raises(AuthorizationError, match="缺少授权"):
        engine.start()
    assert launched == []


def test_seed_and_perf_require_instrumentation_permission():
    engine = PlayEngine(
        URL,
        seed=42,
        authorization=_auth(
            allow_actions=["click", "wait", "sdk_set_seed"],
            allow_page_instrumentation=False,
        ),
    )
    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        engine.start()
    engine = PlayEngine(URL, perf=True, authorization=_auth(allow_page_instrumentation=False))
    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        engine.start()


def test_seed_requires_set_seed_action_before_browser_launch(monkeypatch):
    launched = []
    monkeypatch.setattr("playranger.core.engines.play_engine.sync_playwright", lambda: launched.append(True))
    engine = PlayEngine(URL, seed=42, authorization=_auth(allow_actions=["click", "wait"]))
    with pytest.raises(AuthorizationError, match="sdk_set_seed"):
        engine.start()
    assert launched == []


def test_action_permission_checked_before_reading_page():
    class _Page:
        evaluated = False

        def evaluate(self, *_args):
            self.evaluated = True
            return {}

    engine = PlayEngine(URL, authorization=_auth(allow_actions=["wait"]))
    engine._page = _Page()
    with pytest.raises(AuthorizationError, match="动作未授权"):
        engine.execute("click")
    assert engine._page.evaluated is False


def test_goto_checked_before_browser_navigation():
    class _Page:
        def __init__(self):
            self.visited = []

        def goto(self, url):
            self.visited.append(url)

    engine = PlayEngine(URL, authorization=_auth(), sdk_mode=False, settle=False)
    engine._page = _Page()
    with pytest.raises(AuthorizationError, match="导航目标未授权"):
        engine._do_execute("goto", "https://unapproved.example/", {})
    assert engine._page.visited == []


def test_redirect_origin_must_be_explicitly_allowed():
    engine = PlayEngine(URL, authorization=_auth(allowed_origins=["https://cdn.example"]))

    class _Request:
        def __init__(self, url, main=True):
            self.url = url
            self._main = main

        def is_navigation_request(self):
            return True

    class _Frame:
        def __init__(self, main):
            self.parent_frame = None if main else object()

    request = _Request("https://cdn.example/redirect")
    request.frame = _Frame(main=True)
    class _Route:
        def __init__(self, request):
            self.request = request
            self.continued = False

        def continue_(self):
            self.continued = True

    route = _Route(request)
    engine._check_navigation_request(route)
    assert route.continued is True
    request.url = "https://cdn.example.evil/redirect"
    with pytest.raises(AuthorizationError):
        engine._check_navigation_request(_Route(request))


def test_sdk_seed_and_reset_require_independent_permissions():
    class _Page:
        def __init__(self):
            self.evaluated = []

        def evaluate(self, script, *args):
            self.evaluated.append(script)
            return True

    engine = PlayEngine(
        URL,
        authorization=_auth(
            allow_actions=["sdk_set_seed", "sdk_reset"],
            allow_reset=False,
            allow_page_instrumentation=False,
        ),
        sdk_mode=True,
        settle=False,
    )
    engine._page = _Page()
    with pytest.raises(AuthorizationError, match="页面插桩未授权"):
        engine.sdk_set_seed(42)
    with pytest.raises(AuthorizationError, match="重置未授权"):
        engine.sdk_reset()
    assert engine._page.evaluated == []


def test_direct_observation_helpers_require_authorization(tmp_path):
    class _Page:
        def __init__(self):
            self.evaluated = []
            self.captured = []

        def evaluate(self, script, *args):
            self.evaluated.append(script)
            return {} if "capabilities" in script else None

        def screenshot(self, **kwargs):
            self.captured.append(kwargs)

    engine = PlayEngine(URL, sdk_mode=True, settle=False)
    engine._page = _Page()
    with pytest.raises(AuthorizationError, match="缺少授权"):
        engine.screenshot(str(tmp_path / "shot.png"))
    with pytest.raises(AuthorizationError, match="缺少授权"):
        engine.sdk_get_seed()
    with pytest.raises(AuthorizationError, match="缺少授权"):
        engine.get_capabilities()
    assert engine._page.evaluated == []
    assert engine._page.captured == []


def test_non_navigation_resource_does_not_expand_target_scope():
    engine = PlayEngine(URL, authorization=_auth())

    class _Request:
        url = "https://unapproved.example/asset.png"

        def is_navigation_request(self):
            return False

    class _Route:
        def __init__(self, request):
            self.request = request
            self.continued = False

        def continue_(self):
            self.continued = True

    route = _Route(_Request())
    engine._check_navigation_request(route)
    assert route.continued is True
