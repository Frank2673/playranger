"""原生适配器目标授权：所有测试均用 fake/monkeypatch，不接触真实目标。"""

from __future__ import annotations

import subprocess
from types import SimpleNamespace

import pytest

from playranger.core.agent.contracts import SessionAction
from playranger.core.agent.native_session import NativeSession
from playranger.core.engines.adapters import android as android_module
from playranger.core.engines.adapters import get_adapter
from playranger.core.engines.adapters import ios as ios_module
from playranger.core.engines.adapters import linux as linux_module
from playranger.core.engines.adapters import windows as windows_module
from playranger.core.engines.adapters.android import AndroidAdapter
from playranger.core.engines.adapters.ios import DEFAULT_WDA_ENDPOINT, IOSAdapter
from playranger.core.engines.adapters.linux import LinuxAdapter
from playranger.core.engines.adapters.native_base import CommandResult
from playranger.core.engines.adapters.windows import WindowsAdapter
from playranger.core.security.authorization import Authorization, AuthorizationError
from playranger.platform import native_runner


def _auth(
    target: str,
    *,
    actions: tuple[str, ...] = ("tap", "click", "swipe", "keypress", "text", "wait", "back", "home"),
    reset: bool = False,
    origins: tuple[str, ...] = (DEFAULT_WDA_ENDPOINT,),
) -> Authorization:
    return Authorization.from_mapping(
        {
            "basis": "fixture",
            "evidence": "tests/fixtures/owned-game",
            "targets": [target],
            "allow_actions": list(actions),
            "allow_reset": reset,
            "allowed_origins": list(origins),
        }
    )


def test_native_command_requires_authorization_before_adapter_io(monkeypatch):
    monkeypatch.setattr(native_runner, "run_native_smoke", _unexpected)
    args = SimpleNamespace(
        platform="windows", serial=None, package=None, activity=None,
        window_title="Game", exe=None, display=None, wda_endpoint=None,
        bundle_id=None, ocr=False, tap=None, auto_tap=False, steps=1,
        interval_ms=1, output="output/native", json=False,
        authorization_file=None,
    )
    assert native_runner.cmd_native(args) == 2


def _unexpected(*args, **kwargs):
    pytest.fail(f"未授权时不得执行目标 I/O: {args!r} {kwargs!r}")


def _make_adapter(kind: str, authorization=None):
    common = {} if authorization is None else {"authorization": authorization}
    if kind == "windows":
        return WindowsAdapter(title="Game", pid=101, exe_path="game.exe", **common)
    if kind == "linux":
        return LinuxAdapter(title="Game", exe_path="game", **common)
    if kind == "android":
        return AndroidAdapter(serial="device-1", package="com.example.game", **common)
    return IOSAdapter(endpoint=DEFAULT_WDA_ENDPOINT, bundle_id="com.example.game", **common)


def _module(kind: str):
    return {
        "windows": windows_module,
        "linux": linux_module,
        "android": android_module,
        "ios": ios_module,
    }[kind]


def _block_target_io(monkeypatch, kind: str, adapter) -> None:
    module = _module(kind)
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    monkeypatch.setattr(module.time, "sleep", _unexpected)
    if kind == "windows" or kind == "linux":
        monkeypatch.setattr(adapter, "_capture", _unexpected)
        monkeypatch.setattr(module, "run_command", _unexpected)
        monkeypatch.setattr(subprocess, "Popen", _unexpected)
    elif kind == "android":
        monkeypatch.setattr(adapter, "_adb", _unexpected)
    else:
        monkeypatch.setattr(adapter, "_request", _unexpected)
        monkeypatch.setattr(adapter, "_ensure_session", _unexpected)


@pytest.mark.parametrize("kind", ["windows", "linux", "android", "ios"])
@pytest.mark.parametrize("entrypoint", ["get_state", "screenshot", "execute", "reset"])
def test_every_native_entrypoint_rejects_missing_authorization_before_io(
    monkeypatch, tmp_path, kind, entrypoint
):
    adapter = _make_adapter(kind)
    _block_target_io(monkeypatch, kind, adapter)
    adapter._last_png = b"png"
    path = tmp_path / f"{kind}.png"

    with pytest.raises(AuthorizationError):
        if entrypoint == "get_state":
            adapter.get_state()
        elif entrypoint == "screenshot":
            adapter.screenshot(str(path))
        elif entrypoint == "execute":
            adapter.execute("wait", params={"ms": 0})
        else:
            adapter.reset()
    assert not path.exists()


@pytest.mark.parametrize(
    ("kind", "wrong_target"),
    [
        ("windows", "windows:pid:999"),
        ("linux", "linux:window:999"),
        ("android", "android:other-device:com.example.game"),
        ("ios", "ios:com.example.other"),
    ],
)
def test_wrong_target_is_rejected_before_io(monkeypatch, kind, wrong_target):
    adapter = _make_adapter(kind, _auth(wrong_target))
    _block_target_io(monkeypatch, kind, adapter)

    with pytest.raises(AuthorizationError, match="目标未授权"):
        adapter.get_state()


@pytest.mark.parametrize("kind", ["windows", "linux", "android", "ios"])
def test_action_permission_is_checked_before_io(monkeypatch, kind):
    target = {
        "windows": "windows:pid:101",
        "linux": "linux:title:Game",
        "android": "android:device-1:com.example.game",
        "ios": "ios:com.example.game",
    }[kind]
    adapter = _make_adapter(kind, _auth(target, actions=()))
    _block_target_io(monkeypatch, kind, adapter)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        adapter.execute("tap", params={"x": 1, "y": 2})


@pytest.mark.parametrize("kind", ["windows", "linux", "android", "ios"])
def test_restart_action_cannot_bypass_allow_reset(monkeypatch, kind):
    target = {
        "windows": "windows:pid:101",
        "linux": "linux:title:Game",
        "android": "android:device-1:com.example.game",
        "ios": "ios:com.example.game",
    }[kind]
    adapter = _make_adapter(kind, _auth(target, actions=("restart",), reset=False))
    _block_target_io(monkeypatch, kind, adapter)
    monkeypatch.setattr(adapter, "reset", _unexpected)

    with pytest.raises(AuthorizationError, match="重置未授权"):
        adapter.execute("restart")


@pytest.mark.parametrize("kind", ["windows", "linux", "android", "ios"])
def test_reset_requires_allow_reset(monkeypatch, kind):
    target = {
        "windows": "windows:pid:101",
        "linux": "linux:title:Game",
        "android": "android:device-1:com.example.game",
        "ios": "ios:com.example.game",
    }[kind]
    adapter = _make_adapter(kind, _auth(target, reset=False))
    _block_target_io(monkeypatch, kind, adapter)

    with pytest.raises(AuthorizationError, match="重置未授权"):
        adapter.reset()


@pytest.mark.parametrize(
    ("kind", "kwargs", "target"),
    [
        ("android", {"serial": "device-1", "package": "com.example.game"}, "android:device-1:com.example.game"),
        ("windows", {"pid": 101}, "windows:pid:101"),
        ("linux", {"window_id": "42"}, "linux:window:42"),
        ("ios", {"bundle_id": "com.example.game"}, "ios:com.example.game"),
    ],
)
def test_registry_forwards_authorization(kind, kwargs, target):
    auth = _auth(target)
    adapter = get_adapter(kind, authorization=auth, **kwargs)
    assert adapter.authorization is auth


def test_android_probe_never_selects_first_device_or_runs_target_shell(monkeypatch):
    auth = _auth("android:device-1:com.example.game")
    adapter = AndroidAdapter(authorization=auth)
    adapter.adb = "/fake/adb"
    commands = []

    def fake_run(cmd, **kwargs):
        commands.append(list(cmd))
        return CommandResult(
            cmd=list(cmd),
            returncode=0,
            stdout=(
                "List of devices attached\n"
                "device-1\tdevice product:a model:First\n"
                "device-2\tdevice product:b model:Second\n"
            ),
        )

    monkeypatch.setattr(android_module, "which", lambda name: "/fake/adb")
    monkeypatch.setattr(android_module, "run_command", fake_run)

    info = adapter.probe()

    assert adapter.serial is None
    assert info["available"] is True, info
    assert info["target_ready"] is False
    assert commands == [["/fake/adb", "devices", "-l"]]


def test_ios_probe_checks_status_without_creating_bundle_session(monkeypatch):
    auth = _auth("ios:com.example.game", origins=(DEFAULT_WDA_ENDPOINT,))
    adapter = IOSAdapter(
        endpoint=DEFAULT_WDA_ENDPOINT,
        bundle_id="com.example.game",
        authorization=auth,
    )
    calls = []

    def fake_request(method, path, json_body=None):
        calls.append((method, path, json_body))
        if path == "/status":
            return {"value": {"build": {"version": "test"}}}
        return {"sessionId": "must-not-be-created-by-probe"}

    monkeypatch.setattr(ios_module.sys, "platform", "darwin")
    monkeypatch.setattr(adapter, "_request", fake_request)

    info = adapter.capabilities()

    assert info["available"] is True
    assert calls == [("GET", "/status", None)]
    assert adapter._session_id is None


def test_windows_capabilities_do_not_enumerate_target_windows(monkeypatch):
    auth = _auth("windows:pid:101")
    adapter = WindowsAdapter(title="Game", pid=101, authorization=auth)
    monkeypatch.setattr(windows_module.sys, "platform", "win32")
    monkeypatch.setattr(windows_module, "_ensure_dpi_aware", lambda: {"dpi_aware": True})
    monkeypatch.setattr(windows_module, "_uia_available", lambda: False)
    monkeypatch.setattr(adapter, "_find_window", _unexpected)

    info = adapter.capabilities()

    assert info["available"] is True
    assert info["target_ready"] is False


def test_linux_capabilities_do_not_search_target_windows(monkeypatch):
    auth = _auth("linux:title:Game")
    adapter = LinuxAdapter(title="Game", authorization=auth)
    monkeypatch.setattr(linux_module.sys, "platform", "linux")
    monkeypatch.setenv("DISPLAY", ":99")
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    adapter.display = ":99"
    monkeypatch.setattr(linux_module, "which", lambda name: f"/fake/{name}")
    monkeypatch.setattr(adapter, "_search_window", _unexpected)

    info = adapter.capabilities()

    assert info["available"] is True, info
    assert info["target_ready"] is False


def test_windows_pid_filter_never_falls_back_to_other_process(monkeypatch):
    auth = _auth("windows:pid:101")
    adapter = WindowsAdapter(title="Game", pid=101, authorization=auth)
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    monkeypatch.setattr(windows_module, "_enum_windows", lambda: [(1, "Game"), (2, "Game")])
    monkeypatch.setattr(windows_module, "_window_pid", lambda hwnd: 202)
    monkeypatch.setattr(windows_module, "_client_rect_screen", lambda hwnd: (0, 0, 800, 600))
    monkeypatch.setattr(adapter, "_capture", _unexpected)

    with pytest.raises(Exception, match="未找到目标窗口"):
        adapter.get_state()


def test_windows_title_rejects_ambiguous_windows(monkeypatch):
    auth = _auth("windows:title:Game")
    adapter = WindowsAdapter(title="Game", authorization=auth)
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    monkeypatch.setattr(windows_module, "_enum_windows", lambda: [(1, "Game"), (2, "Game")])
    monkeypatch.setattr(windows_module, "_client_rect_screen", lambda hwnd: (0, 0, 800, 600))
    monkeypatch.setattr(adapter, "_capture", _unexpected)

    with pytest.raises(Exception, match="多个"):
        adapter.get_state()


def test_windows_reset_uses_exact_pid_not_image_name(monkeypatch):
    auth = _auth("windows:pid:101", reset=True)
    adapter = WindowsAdapter(pid=101, exe_path="game.exe", authorization=auth)
    commands = []
    launches = []

    monkeypatch.setattr(
        windows_module,
        "run_command",
        lambda cmd, **kwargs: commands.append(list(cmd)) or CommandResult(list(cmd), 0),
    )
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: launches.append((a, k)))
    monkeypatch.setattr(windows_module.time, "sleep", lambda seconds: None)

    adapter.reset()

    assert commands == [["taskkill", "/F", "/PID", "101"]]
    assert launches and launches[0][0] == (["game.exe"],)


def test_windows_title_authorization_cannot_reset_without_pid(monkeypatch):
    adapter = WindowsAdapter(
        title="Game", exe_path="game.exe", authorization=_auth("windows:title:Game", reset=True)
    )
    monkeypatch.setattr(windows_module, "run_command", _unexpected)

    with pytest.raises(AuthorizationError, match="pid"):
        adapter.reset()


def test_linux_capture_never_falls_back_to_root_or_fullscreen(monkeypatch):
    adapter = LinuxAdapter(title="Game", authorization=_auth("linux:title:Game"))
    monkeypatch.setattr(linux_module, "which", lambda name: f"/fake/{name}")
    monkeypatch.setattr(linux_module, "run_command", _unexpected)

    assert adapter._capture() is None


def test_linux_title_rejects_ambiguous_windows(monkeypatch):
    adapter = LinuxAdapter(title="Game", authorization=_auth("linux:title:Game"))
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)

    def fake_run(cmd, **kwargs):
        if cmd[1:3] == ["search", "--name"]:
            return CommandResult(cmd, 0, stdout="1\n2\n")
        if cmd[1:2] == ["getwindowname"]:
            return CommandResult(cmd, 0, stdout="Game\n")
        _unexpected(cmd, **kwargs)

    monkeypatch.setattr(linux_module, "run_command", fake_run)
    monkeypatch.setattr(adapter, "_capture", _unexpected)

    with pytest.raises(Exception, match="多个"):
        adapter.get_state()


def test_linux_input_focuses_exact_authorized_window_first(monkeypatch):
    adapter = LinuxAdapter(window_id="42", authorization=_auth("linux:window:42"))
    adapter._window_id = "42"
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    commands = []

    def fake_run(cmd, **kwargs):
        commands.append(list(cmd))
        return CommandResult(list(cmd), 0)

    monkeypatch.setattr(linux_module, "run_command", fake_run)

    result = adapter.execute("tap", params={"x": 10, "y": 20})

    assert result["ok"] is True
    assert commands[:2] == [
        ["xdotool", "windowactivate", "--sync", "42"],
        ["xdotool", "windowfocus", "--sync", "42"],
    ]


def test_linux_reset_kills_only_window_pid_and_never_uses_pkill(monkeypatch):
    adapter = LinuxAdapter(
        window_id="42", exe_path="game", authorization=_auth("linux:window:42", reset=True)
    )
    adapter._window_id = "42"
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    commands = []
    launches = []

    def fake_run(cmd, **kwargs):
        commands.append(list(cmd))
        stdout = "123\n" if cmd[1:2] == ["getwindowpid"] else ""
        return CommandResult(list(cmd), 0, stdout=stdout)

    monkeypatch.setattr(linux_module, "run_command", fake_run)
    monkeypatch.setattr(linux_module.subprocess, "Popen", lambda *a, **k: launches.append((a, k)))
    monkeypatch.setattr(linux_module.time, "sleep", lambda seconds: None)

    adapter.reset()

    assert ["kill", "-TERM", "123"] in commands
    assert not any(cmd and cmd[0] == "pkill" for cmd in commands)
    assert launches and launches[0][0] == (["game"],)


def test_linux_reset_rejects_when_window_pid_cannot_be_resolved(monkeypatch):
    adapter = LinuxAdapter(
        window_id="42", exe_path="game", authorization=_auth("linux:window:42", reset=True)
    )
    adapter._window_id = "42"
    monkeypatch.setattr(adapter, "_ensure_available", lambda: None)
    monkeypatch.setattr(
        linux_module,
        "run_command",
        lambda cmd, **kwargs: CommandResult(list(cmd), 0, stdout="not-a-pid\n"),
    )
    monkeypatch.setattr(linux_module.subprocess, "Popen", _unexpected)

    with pytest.raises(Exception, match="PID"):
        adapter.reset()


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://127.0.0.1:8100/status",
        "http://user:pass@127.0.0.1:8100",
        "http://127.0.0.1:8100?debug=1",
        "http://127.0.0.1:8100/#fragment",
    ],
)
def test_ios_endpoint_rejects_paths_userinfo_query_and_fragment(endpoint):
    auth = _auth("ios:com.example.game", origins=(DEFAULT_WDA_ENDPOINT,))
    with pytest.raises(AuthorizationError):
        IOSAdapter(endpoint=endpoint, bundle_id="com.example.game", authorization=auth)


@pytest.mark.parametrize("origins", [(), ("http://localhost:8100",)])
def test_ios_default_endpoint_must_be_explicitly_allowed(origins):
    auth = _auth("ios:com.example.game", origins=origins)
    with pytest.raises(AuthorizationError, match="origin"):
        IOSAdapter(bundle_id="com.example.game", authorization=auth)


class _SessionAdapter:
    def __init__(self) -> None:
        self.calls = 0
        self.executed = []
        self.reset_called = False

    def get_state(self):
        self.calls += 1
        return {"scene": "menu", "available_actions": ["tap"]}

    def execute(self, action_type, target, params):
        self.executed.append((action_type, target, params))
        return {"ok": True, "error": None, "duration_ms": 0}

    def reset(self):
        self.reset_called = True

    def probe(self):
        return {"available": True}


@pytest.mark.parametrize("entrypoint", ["observe", "act", "reset"])
def test_native_session_rejects_missing_authorization(entrypoint):
    adapter = _SessionAdapter()
    session = NativeSession(title="Game", adapter=adapter)
    with pytest.raises(AuthorizationError):
        if entrypoint == "observe":
            session.observe()
        elif entrypoint == "act":
            session.act(SessionAction("tap", params={"x": 1, "y": 2}))
        else:
            session.reset()
    assert adapter.calls == 0
    assert adapter.executed == []
    assert adapter.reset_called is False


def test_native_session_restart_requires_reset_even_when_action_is_allowed():
    adapter = _SessionAdapter()
    auth = _auth("windows:title:Game", actions=("restart",), reset=False)
    session = NativeSession(title="Game", adapter=adapter, authorization=auth, allow_reset=True)

    with pytest.raises(AuthorizationError, match="重置未授权"):
        session.act(SessionAction("restart"))
    assert adapter.executed == []


def test_native_session_reset_requires_both_session_and_auth_permission():
    adapter = _SessionAdapter()
    auth = _auth("windows:title:Game", reset=True)
    session = NativeSession(title="Game", adapter=adapter, authorization=auth, allow_reset=False)
    session.reset()
    assert adapter.reset_called is False

    no_reset_auth = _auth("windows:title:Game", reset=False)
    session = NativeSession(
        title="Game", adapter=adapter, authorization=no_reset_auth, allow_reset=True
    )
    with pytest.raises(AuthorizationError, match="重置未授权"):
        session.reset()
    assert adapter.reset_called is False


def test_native_session_forwards_authorization_to_created_adapter(monkeypatch):
    auth = _auth("windows:pid:101")
    captured = {}

    class CreatedAdapter(_SessionAdapter):
        pass

    def fake_get_adapter(kind, title="", **kwargs):
        captured.update(kind=kind, **kwargs)
        return CreatedAdapter()

    monkeypatch.setattr("playranger.core.engines.adapters.get_adapter", fake_get_adapter)
    session = NativeSession(pid=101, authorization=auth)
    session.observe()

    assert captured["kind"] == "windows"
    assert captured["authorization"] is auth


class _RunnerAdapter:
    name = "windows"
    platform_id = "windows"
    authorization_target = "windows:pid:101"

    def __init__(self) -> None:
        self.state_calls = 0
        self.execute_calls = 0

    def capabilities(self):
        return {"available": True, "adapter": "windows"}

    def get_state(self):
        self.state_calls += 1
        return {"scene": "menu", "frame_sig": "sig", "_screenshot_png": None}

    def execute(self, action_type, target=None, params=None):
        self.execute_calls += 1
        return {"ok": True}


def test_native_runner_requires_authorization_keyword(monkeypatch, tmp_path):
    fake = _RunnerAdapter()
    monkeypatch.setattr(native_runner, "get_adapter", lambda *a, **k: fake)

    with pytest.raises(TypeError):
        native_runner.run_native_smoke("windows", steps=1, output=str(tmp_path))
    assert fake.state_calls == 0


def test_native_runner_checks_target_before_observation(monkeypatch, tmp_path):
    fake = _RunnerAdapter()
    monkeypatch.setattr(native_runner, "get_adapter", lambda *a, **k: fake)

    with pytest.raises(AuthorizationError, match="目标未授权"):
        native_runner.run_native_smoke(
            "windows",
            authorization=_auth("windows:pid:999"),
            steps=1,
            output=str(tmp_path),
        )
    assert fake.state_calls == 0


def test_native_runner_auto_tap_requires_tap_before_observation(monkeypatch, tmp_path):
    fake = _RunnerAdapter()
    monkeypatch.setattr(native_runner, "get_adapter", lambda *a, **k: fake)

    with pytest.raises(AuthorizationError, match="动作未授权"):
        native_runner.run_native_smoke(
            "windows",
            authorization=_auth("windows:pid:101", actions=()),
            auto_tap=True,
            tap_xy=(10, 20),
            steps=1,
            output=str(tmp_path),
        )
    assert fake.state_calls == 0
    assert fake.execute_calls == 0
