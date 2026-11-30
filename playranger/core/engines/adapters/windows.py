"""Windows 适配器 —— 基于 Win32 API 的真实实现（无需第三方依赖即可动作）。

能力边界（诚实声明）：
- ✅ 能读：客户区截图（Pillow ImageGrab）、窗口枚举与标题匹配
- ✅ 能做：鼠标点击/拖拽、按键、文本输入（剪贴板粘贴）、重启进程
- ⚠️ UI 元素树：标准 Win32/WPF/UWP 控件在装了 `uiautomation` 时可读；
  Unity / Unreal / 自绘 DirectX 游戏通常为空 → 自动降级为「截图 + 视觉」
- ⚠️ 截图要求窗口在前台（后台/最小化时 ImageGrab 可能截到别的窗口）
- ❌ 不做：注入 DLL、绕过反作弊、内核级操作

宿主要求：Windows 10/11。仅在 Windows 上可用，其他系统 probe() 返回不可用。
"""

from __future__ import annotations

import ctypes
import io
import os
import sys
import time
from typing import Any

from playranger.core.engines.adapters.base import AdapterUnavailable
from playranger.core.engines.adapters.native_base import (
    NATIVE_ACTION_TYPES,
    NativeAdapterBase,
    NativeState,
    frame_signature,
    run_command,
    summarize_ui_nodes,
)
from playranger.core.engines.ocr import OcrRunner
from playranger.core.engines.scene_rules import SceneClassifier, StuckDetector
from playranger.core.security.authorization import AuthorizationError

# ── Win32 常量 ────────────────────────────────────────────────
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_KEYEVENTF_KEYUP = 0x0002
_CF_UNICODETEXT = 13
_GMEM_MOVEABLE = 0x0002

_VK = {
    "enter": 0x0D,
    "return": 0x0D,
    "escape": 0x1B,
    "esc": 0x1B,
    "tab": 0x09,
    "space": 0x20,
    "backspace": 0x08,
    "delete": 0x2E,
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
    "shift": 0x10,
    "ctrl": 0x11,
    "control": 0x11,
    "alt": 0x12,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73,
    "f5": 0x74, "f6": 0x75, "f7": 0x76, "f8": 0x77,
    "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
}


class _BITMAPINFOHEADER(ctypes.Structure):
    """GDI GetDIBits 所需的 BITMAPINFOHEADER（40 字节）。"""

    _fields_ = [
        ("biSize", ctypes.c_uint32),
        ("biWidth", ctypes.c_int32),
        ("biHeight", ctypes.c_int32),
        ("biPlanes", ctypes.c_uint16),
        ("biBitCount", ctypes.c_uint16),
        ("biCompression", ctypes.c_uint32),
        ("biSizeImage", ctypes.c_uint32),
        ("biXPelsPerMeter", ctypes.c_int32),
        ("biYPelsPerMeter", ctypes.c_int32),
        ("biClrUsed", ctypes.c_uint32),
        ("biClrImportant", ctypes.c_uint32),
    ]


class WindowsAdapter(NativeAdapterBase):
    """Win32 窗口级游戏适配器。"""

    name = "windows"
    platform_id = "windows"

    def __init__(
        self,
        title: str | None = None,
        *,
        exe_path: str | None = None,
        title_regex: str | None = None,
        activate_on_action: bool = True,
        capture_mode: str | None = None,
        scene_rules: bool = True,
        ocr: bool | None = None,
        ocr_runner: Any = None,
        pid: int | None = None,
        authorization: Any = None,
    ) -> None:
        super().__init__(authorization=authorization)
        self.title = title or os.environ.get("PLAYRANGER_WINDOW_TITLE") or None
        self.title_regex = title_regex or os.environ.get("PLAYRANGER_WINDOW_REGEX") or None
        self.exe_path = exe_path or os.environ.get("PLAYRANGER_GAME_EXE") or None
        self.activate_on_action = activate_on_action
        # 可选：只在该进程的窗口里选；PID 非法时必须失败，不能回落到标题选择。
        env_pid = os.environ.get("PLAYRANGER_WINDOW_PID", "").strip()
        raw_pid = pid if pid is not None else (env_pid or None)
        if raw_pid is None:
            self.pid = None
        else:
            try:
                self.pid = int(raw_pid)
            except (TypeError, ValueError) as e:
                raise ValueError("pid 必须是正整数") from e
            if self.pid <= 0:
                raise ValueError("pid 必须是正整数")
        self._hwnd: int | None = None
        self._last_png: bytes | None = None
        self._last_sig: str = ""
        # MVP1 规则感知：场景分类 + 卡死检测（纯本地，无 OCR/VLM）
        self.scene_rules_enabled = scene_rules
        self.capture_mode = capture_mode or os.environ.get("PLAYRANGER_CAPTURE_MODE") or "imagegrab"
        self._classifier = SceneClassifier()
        self._stuck = StuckDetector()
        self._action_seq = 0
        self._last_action_key = ""
        self._expect_change = True
        self._capture_meta: dict[str, Any] = {"mode": self.capture_mode, "fallback": False}
        # MVP2 OCR：默认关闭（单次约 430ms），PLAYRANGER_OCR=1 或显式传 ocr=True 开启
        env_ocr = os.environ.get("PLAYRANGER_OCR", "").strip().lower()
        self.ocr_enabled = (env_ocr in ("1", "true", "yes", "on")) if ocr is None else bool(ocr)
        self._ocr = ocr_runner

    # ── 可用性探测 ────────────────────────────────────────────

    def probe(self) -> dict[str, Any]:
        info: dict[str, Any] = {"available": False, "adapter": self.name}
        if sys.platform != "win32":
            info["reason"] = f"Windows 适配器仅支持 Windows 宿主，当前为 {sys.platform}"
            return info

        info["dpi"] = _ensure_dpi_aware()
        try:
            import PIL  # noqa: F401
        except ImportError:
            info["reason"] = "缺少 Pillow（截图依赖）：pip install pillow"
            return info

        info["uia_available"] = _uia_available()
        info["uia_note"] = (
            "uiautomation 已安装，可读标准控件树"
            if info["uia_available"]
            else "未安装 uiautomation，仅截图模式（对 Unity/Unreal 无影响）"
        )

        # capabilities/probe_all 只探测宿主能力，不枚举或绑定任何目标窗口。
        info.update(
            {
                "available": True,
                "target_ready": False,
                "note": "宿主能力可用；目标观察需另行校验精确 PID 或标题授权",
            }
        )
        return info

    @property
    def authorization_target(self) -> str:
        if self.pid is not None:
            return f"windows:pid:{self.pid}"
        if self.title:
            return f"windows:title:{self.title}"
        raise AuthorizationError("Windows 目标必须显式指定 pid 或精确 title")

    def _prepare_window(self) -> None:
        self._ensure_available()
        hwnd = self._find_window()
        if hwnd is None:
            raise AdapterUnavailable("未找到目标窗口")
        self._hwnd = hwnd

    def _find_window(self) -> int | None:
        """按精确 PID 或精确标题找窗口；无 PID 时多个匹配必须拒绝。"""
        candidates: list[tuple[int, str]] = []
        if self.pid is None and self.title_regex:
            raise AuthorizationError("无 PID 时不能使用 title_regex 扩大目标范围")
        if self.title_regex:
            import re

            pat = re.compile(self.title_regex, re.I)
            candidates = [(h, t) for h, t in _enum_windows() if pat.search(t)]
        elif self.title:
            candidates = [(h, t) for h, t in _enum_windows() if t == self.title]
        else:
            candidates = list(_enum_windows())

        if self.pid is not None:
            candidates = [(h, t) for h, t in candidates if _window_pid(h) == self.pid]
            if not candidates:
                return None
        elif len(candidates) > 1:
            raise AdapterUnavailable(
                f"精确标题 {self.title!r} 匹配到多个窗口，必须显式指定 pid"
            )
        if not candidates:
            return None

        def _area(hwnd: int) -> int:
            rect = _client_rect_screen(hwnd)
            if not rect:
                return 0
            return max(0, rect[2] - rect[0]) * max(0, rect[3] - rect[1])

        return max(candidates, key=lambda pair: _area(pair[0]))[0]

    # ── 状态读取 ──────────────────────────────────────────────

    def _capture_imagegrab(self) -> bytes | None:
        from PIL import ImageGrab

        if not self._hwnd:
            return None
        rect = _client_rect_screen(self._hwnd)
        if not rect or rect[2] <= rect[0] or rect[3] <= rect[1]:
            return None
        try:
            img = ImageGrab.grab(bbox=rect, all_screens=True)
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            return buf.getvalue()
        except Exception:
            return None

    def _capture_printwindow(self) -> bytes | None:
        """PrintWindow 截取客户区（可截被遮挡的后台窗口，需 Win32/GDI 渲染）。

        对 DirectX 独占全屏游戏可能返回黑图，失败时由 _capture 回退 ImageGrab。
        """
        if not self._hwnd or sys.platform != "win32":
            return None
        from ctypes import wintypes

        from PIL import Image

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
        user32.GetDC.restype = ctypes.c_void_p
        user32.GetDC.argtypes = [wintypes.HWND]
        user32.ReleaseDC.argtypes = [wintypes.HWND, ctypes.c_void_p]
        gdi32.CreateCompatibleDC.restype = ctypes.c_void_p
        gdi32.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
        gdi32.CreateCompatibleBitmap.restype = ctypes.c_void_p
        gdi32.CreateCompatibleBitmap.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
        gdi32.SelectObject.restype = ctypes.c_void_p
        gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
        gdi32.DeleteDC.argtypes = [ctypes.c_void_p]
        # 关键：不声明 argtypes 时 ctypes 会把 64 位句柄当 32 位 int 传入，
        # 触发 "int too long to convert"（实测在 win11 + py3.13 复现）
        gdi32.GetDIBits.restype = ctypes.c_int
        gdi32.GetDIBits.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_uint,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_uint,
        ]
        user32.PrintWindow.argtypes = [wintypes.HWND, ctypes.c_void_p, ctypes.c_uint]

        rect = _client_rect_screen(self._hwnd)
        if not rect or rect[2] <= rect[0] or rect[3] <= rect[1]:
            return None
        client_w, client_h = rect[2] - rect[0], rect[3] - rect[1]

        # PrintWindow 从窗口原点（含标题栏/边框）开始绘制，因此必须按窗口整体
        # 尺寸建位图，画完再裁到客户区；否则会截进 DWM 自绘标题栏且内容错位。
        wrect = wintypes.RECT()
        user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        if not user32.GetWindowRect(self._hwnd, ctypes.byref(wrect)):
            return None
        win_w, win_h = wrect.right - wrect.left, wrect.bottom - wrect.top
        if win_w <= 0 or win_h <= 0:
            return None
        off_x, off_y = rect[0] - wrect.left, rect[1] - wrect.top
        # 偏移为负说明客户区坐标与窗口矩形不在同一坐标系，裁不准就放弃（交给回退链），
        # 否则会把标题栏一起截进画面。
        if off_x < 0 or off_y < 0:
            return None
        if off_x >= win_w or off_y >= win_h:
            return None
        crop_w = min(client_w, win_w - off_x)
        crop_h = min(client_h, win_h - off_y)
        if crop_w <= 0 or crop_h <= 0:
            return None

        hdc_window = user32.GetDC(self._hwnd)
        if not hdc_window:
            return None
        hdc_mem = gdi32.CreateCompatibleDC(hdc_window)
        hbitmap = gdi32.CreateCompatibleBitmap(hdc_window, win_w, win_h)
        if not hdc_mem or not hbitmap:
            user32.ReleaseDC(self._hwnd, hdc_window)
            return None

        try:
            gdi32.SelectObject(hdc_mem, hbitmap)
            # PW_CLIENTONLY(0x1) | PW_RENDERFULLCONTENT(0x2)：后者支持部分 DWM 合成窗口
            if not user32.PrintWindow(self._hwnd, hdc_mem, 0x1 | 0x2):
                return None

            bmi = _BITMAPINFOHEADER()
            bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
            bmi.biWidth = win_w
            bmi.biHeight = -win_h  # 负数 = 自上而下，避免再翻转
            bmi.biPlanes = 1
            bmi.biBitCount = 32
            bmi.biCompression = 0  # BI_RGB
            buf = ctypes.create_string_buffer(win_w * win_h * 4)
            got = gdi32.GetDIBits(hdc_mem, hbitmap, 0, win_h, buf, ctypes.byref(bmi), 0)
            if got != win_h:
                return None
            full = Image.frombuffer("RGB", (win_w, win_h), buf, "raw", "BGRX", 0, 1)
            img = full.crop((off_x, off_y, off_x + crop_w, off_y + crop_h))
            out = io.BytesIO()
            img.save(out, format="PNG")
            return out.getvalue()
        except Exception:
            return None
        finally:
            gdi32.DeleteObject(hbitmap)
            gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(self._hwnd, hdc_window)

    def _capture(self) -> bytes | None:
        _ensure_dpi_aware()
        mode = (self.capture_mode or "imagegrab").lower()
        self._capture_meta = {"mode": mode, "fallback": False}
        if mode == "printwindow":
            png = self._capture_printwindow()
            if png:
                return png
            self._capture_meta = {
                "mode": mode,
                "fallback": True,
                "reason": "PrintWindow 失败或返回空图，已回退 ImageGrab（窗口可能被遮挡）",
            }
        return self._capture_imagegrab()

    def _dump_ui_nodes(self) -> tuple[list[dict[str, Any]], str]:
        if not _uia_available() or not self._hwnd:
            return [], "uiautomation 未安装或窗口句柄缺失"
        try:
            import uiautomation as auto

            root = auto.ControlFromHandle(self._hwnd)
            nodes: list[dict[str, Any]] = []
            for ctrl in root.GetChildren():
                try:
                    r = ctrl.BoundingRectangle
                    nodes.append(
                        {
                            "class": ctrl.ControlTypeName,
                            "text": (ctrl.Name or "").strip()[:80],
                            "desc": (ctrl.HelpText or "").strip()[:80],
                            "clickable": ctrl.IsEnabled,
                            "enabled": ctrl.IsEnabled,
                            "bounds": [r.left, r.top, r.right, r.bottom],
                            "center": [(r.left + r.right) // 2, (r.top + r.bottom) // 2],
                        }
                    )
                except Exception:
                    continue
            return nodes, ""
        except Exception as e:  # noqa: BLE001
            return [], f"UIA 读取失败: {type(e).__name__}: {e}"

    def get_state(self) -> dict:
        self._require_authorization()
        self._prepare_window()

        png = self._capture()
        nodes, tree_error = self._dump_ui_nodes()
        sig = frame_signature(png) if png else ""
        changed = sig != self._last_sig if self._last_sig else True
        self._last_png = png
        self._last_sig = sig

        summary = summarize_ui_nodes(nodes)
        summary["ui_tree_available"] = bool(nodes)
        if tree_error:
            summary["ui_tree_error"] = tree_error

        render_mode = "ui_tree" if nodes else "native_render"
        scene_label, scene_conf, scene_source = render_mode, 0.0, "fallback"
        scene_evidence: dict[str, Any] = {}
        anomaly: dict[str, Any] | None = None
        loop: dict[str, Any] | None = None
        ocr_info: dict[str, Any] | None = None
        if png and self.scene_rules_enabled:
            try:
                result = self._classifier.classify(png)
                scene_label = result.scene
                scene_conf = result.confidence
                scene_source = result.source
                scene_evidence = result.evidence
                stuck = self._stuck.update(
                    png,
                    scene=result.scene,
                    action_key=self._last_action_key,
                    action_seq=self._action_seq,
                    state_key=(
                        result.scene,
                        summary.get("node_count"),
                        tuple((summary.get("sample_texts") or [])[:5]),
                    ),
                    expect_change=self._expect_change,
                )
                loop = stuck.to_dict()
                anomaly = stuck.anomaly.to_dict() if stuck.anomaly else result.evidence.get("anomaly")
                if self.ocr_enabled and png:
                    ocr_info = self._run_ocr(png, result.scene, sig, changed)
            except Exception as e:  # noqa: BLE001 — 规则层失败不能阻断试玩
                scene_source = "fallback"
                scene_evidence = {"error": f"{type(e).__name__}: {e}"}

        state = NativeState(
            platform=self.platform_id,
            scene=scene_label,
            screenshot_png=png,
            frame_sig=sig,
            ui_tree_summary=summary,
            available_actions=list(NATIVE_ACTION_TYPES),
            extra={
                "frame_changed": changed,
                "render_mode": render_mode,
                "scene_confidence": scene_conf,
                "scene_source": scene_source,
                "scene_evidence": scene_evidence,
                "anomaly": anomaly,
                "loop": loop,
                "ocr": ocr_info,
                # 顶层冗余一份纯文本，便于 trace 记录与复现断言直接读取
                "ocr_text": (ocr_info or {}).get("plain_text") or "",
                "action_seq": self._action_seq,
                "capture": dict(self._capture_meta),
                "window_title": _window_title(self._hwnd) if self._hwnd else None,
                "client_rect": _client_rect_screen(self._hwnd) if self._hwnd else None,
            },
        )
        raw = state.raw()
        raw["_screenshot_png"] = png
        raw["_nodes"] = nodes
        return raw

    # ── 动作执行 ──────────────────────────────────────────────

    def _run_ocr(self, png: bytes, scene: str, sig: str, changed: bool) -> dict[str, Any] | None:
        """按场景 ROI + 变化帧 + 节流执行 OCR；失败只记录不抛出。"""
        if self._ocr is None:
            self._ocr = OcrRunner()
        try:
            result = self._ocr.maybe_run(png, scene=scene, frame_sig=sig, frame_changed=changed)
        except Exception as exc:  # noqa: BLE001 — OCR 不得阻断试玩
            return {"error": f"{type(exc).__name__}: {exc}"}
        return result.to_dict() if result is not None else None

    def ocr_stats(self) -> dict[str, Any]:
        return self._ocr.stats() if self._ocr is not None else {"enabled": False}

    def _focus(self) -> None:
        if self.activate_on_action and self._hwnd:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            user32.SetForegroundWindow(self._hwnd)
            time.sleep(0.05)

    def _click_at(self, x: int, y: int) -> None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.SetCursorPos(int(x), int(y))
        time.sleep(0.02)
        user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        time.sleep(0.02)
        user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)

    def _key(self, vk: int) -> None:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.keybd_event(vk, 0, 0, 0)
        time.sleep(0.02)
        user32.keybd_event(vk, 0, _KEYEVENTF_KEYUP, 0)

    def _type_text(self, text: str) -> None:
        """通过剪贴板 + Ctrl+V 输入，兼容中文。"""
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

        user32.OpenClipboard(None)
        try:
            user32.EmptyClipboard()
            buf = ctypes.create_unicode_buffer(text)
            size = ctypes.sizeof(buf)
            kernel32.GlobalAlloc.restype = ctypes.c_void_p
            handle = kernel32.GlobalAlloc(_GMEM_MOVEABLE, size)
            kernel32.GlobalLock.restype = ctypes.c_void_p
            ptr = kernel32.GlobalLock(handle)
            ctypes.memmove(ptr, buf, size)
            kernel32.GlobalUnlock(handle)
            user32.SetClipboardData(_CF_UNICODETEXT, ctypes.c_void_p(handle))
        finally:
            user32.CloseClipboard()

        vk_ctrl, vk_v = 0x11, 0x56
        user32.keybd_event(vk_ctrl, 0, 0, 0)
        user32.keybd_event(vk_v, 0, 0, 0)
        user32.keybd_event(vk_v, 0, _KEYEVENTF_KEYUP, 0)
        user32.keybd_event(vk_ctrl, 0, _KEYEVENTF_KEYUP, 0)

    def execute(
        self,
        action_type: str,
        target: str | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict:
        action = (action_type or "").lower()
        self._require_authorization(action=action, reset=action == "restart")
        self._prepare_window()
        params = params or {}
        started = time.time()

        try:
            if action in ("tap", "click"):
                x, y = self._resolve_point(params, target)
                self._focus()
                self._click_at(x, y)

            elif action == "swipe":
                x1 = int(params["x1"]); y1 = int(params["y1"])
                x2 = int(params["x2"]); y2 = int(params["y2"])
                dur = int(params.get("duration_ms", 300))
                self._focus()
                user32 = ctypes.WinDLL("user32", use_last_error=True)
                user32.SetCursorPos(x1, y1)
                user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
                steps = max(4, dur // 20)
                for i in range(1, steps + 1):
                    user32.SetCursorPos(
                        int(x1 + (x2 - x1) * i / steps),
                        int(y1 + (y2 - y1) * i / steps),
                    )
                    time.sleep(dur / 1000.0 / steps)
                user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)

            elif action in ("keypress", "key"):
                key = str(params.get("key") or target or "").lower()
                if key in _VK:
                    vk = _VK[key]
                elif len(key) == 1:
                    vk = ord(key.upper())
                else:
                    raise ValueError(
                        f"不支持的按键 {key!r}；可用: {', '.join(sorted(_VK))} 或单个字符"
                    )
                self._focus()
                self._key(vk)

            elif action == "text":
                text = str(params.get("text") or target or "")
                if not text:
                    raise ValueError("text 需要非空文本")
                self._focus()
                self._type_text(text)

            elif action == "wait":
                ms = int(params.get("ms", params.get("duration_ms", 500)))
                time.sleep(max(0, ms) / 1000.0)

            elif action == "restart":
                self.reset()

            elif action == "back":
                self._focus()
                self._key(_VK["escape"])

            elif action == "home":
                raise ValueError("Windows 适配器无 home 动作；请用 restart 或 keypress")

            else:
                raise ValueError(
                    f"Windows 适配器不支持动作 {action!r}；可用: {', '.join(NATIVE_ACTION_TYPES)}"
                )

        except (ValueError, KeyError, AdapterUnavailable) as e:
            return {
                "ok": False,
                "error": str(e),
                "state": None,
                "duration_ms": int((time.time() - started) * 1000),
                "command": None,
            }

        # 动作指纹：成功后推进序号并记录动作特征，供卡死检测判断“执行了动作但画面不变”
        self._action_seq += 1
        key_parts = [action]
        if target:
            key_parts.append(str(target))
        for k in sorted(params):
            if k in ("x", "y", "x1", "y1", "x2", "y2", "key", "text", "ms", "duration_ms"):
                key_parts.append(f"{k}={params[k]}")
        self._last_action_key = ":".join(key_parts)
        self._expect_change = action != "wait"

        return {
            "ok": True,
            "error": None,
            "state": None,
            "duration_ms": int((time.time() - started) * 1000),
            "command": None,
        }

    def _resolve_point(self, params: dict[str, Any], target: str | None) -> tuple[int, int]:
        if "x" in params and "y" in params:
            return int(params["x"]), int(params["y"])
        if target:
            nodes, _ = self._dump_ui_nodes()
            for n in nodes:
                if target in n.get("text", "") or target in n.get("desc", ""):
                    cx, cy = n["center"]
                    return int(cx), int(cy)
            raise ValueError(
                f"找不到目标控件 {target!r}（UIA 可能不可用，请改用 x/y 坐标）"
            )
        rect = _client_rect_screen(self._hwnd) if self._hwnd else None
        if not rect:
            raise ValueError("click 需要 x/y 坐标或可定位的 target")
        # 默认点客户区中心
        return (rect[0] + rect[2]) // 2, (rect[1] + rect[3]) // 2

    # ── 重置 ──────────────────────────────────────────────────

    def reset(self) -> None:
        self._require_authorization(reset=True)
        if self.pid is None:
            raise AuthorizationError("Windows reset 必须使用精确 pid 授权")
        if not self.exe_path:
            raise AdapterUnavailable(
                "重启游戏需要 exe_path（或设置 PLAYRANGER_GAME_EXE）"
            )
        self._stuck.reset()
        if self._ocr is not None:
            self._ocr.reset()
        self._action_seq = 0
        self._last_action_key = ""
        self._expect_change = True
        result = run_command(["taskkill", "/F", "/PID", str(self.pid)], timeout=15)
        if not result.ok:
            raise AdapterUnavailable(f"终止 PID {self.pid} 失败: {result.brief()}")
        self._hwnd = None
        time.sleep(0.8)
        try:
            import subprocess

            subprocess.Popen([self.exe_path], cwd=os.path.dirname(self.exe_path) or None)
        except Exception as e:  # noqa: BLE001
            raise AdapterUnavailable(f"启动 {self.exe_path} 失败: {e}") from e

    def screenshot(self, path: str) -> str:
        self._require_authorization()
        png = self._last_png
        if not png:
            self._prepare_window()
            png = self._capture()
        if not png:
            raise AdapterUnavailable("窗口截图失败（窗口可能被遮挡或最小化）")
        os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
        with open(path, "wb") as f:
            f.write(png)
        return path


# ── Win32 辅助函数 ────────────────────────────────────────────

_DPI_AWARE_STATE: dict[str, Any] = {}


def _ensure_dpi_aware() -> dict[str, Any]:
    """声明进程 DPI 感知（幂等）。

    不声明时进程是 DPI-unaware：GetClientRect 返回虚拟化尺寸（如 627×493），
    而 PrintWindow 按物理像素（1254×986）绘制，导致截图只拿到左上 1/4 且内容错放。
    实测环境：3200×2000 屏 + 200% 缩放，窗口 DPI=192。
    """
    if _DPI_AWARE_STATE:
        return _DPI_AWARE_STATE
    if sys.platform != "win32":
        _DPI_AWARE_STATE.update({"dpi_aware": False, "method": "not_win32"})
        return _DPI_AWARE_STATE

    from ctypes import wintypes

    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):  # PER_MONITOR_AWARE_V2
            _DPI_AWARE_STATE.update({"dpi_aware": True, "method": "per_monitor_v2"})
            return _DPI_AWARE_STATE
    except (AttributeError, OSError):
        pass
    try:
        shcore = ctypes.WinDLL("shcore", use_last_error=True)
        shcore.SetProcessDpiAwareness.argtypes = [ctypes.c_int]
        if shcore.SetProcessDpiAwareness(2) == 0:  # PROCESS_PER_MONITOR_DPI_AWARE
            _DPI_AWARE_STATE.update({"dpi_aware": True, "method": "shcore_per_monitor"})
            return _DPI_AWARE_STATE
    except (AttributeError, OSError):
        pass
    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        if user32.SetProcessDPIAware():
            _DPI_AWARE_STATE.update({"dpi_aware": True, "method": "system"})
            return _DPI_AWARE_STATE
    except (AttributeError, OSError):
        pass
    _DPI_AWARE_STATE.update({"dpi_aware": False, "method": "all_failed"})
    return _DPI_AWARE_STATE


def _window_dpi(hwnd: int) -> int:
    if sys.platform != "win32":
        return 96
    from ctypes import wintypes

    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetDpiForWindow.argtypes = [wintypes.HWND]
        user32.GetDpiForWindow.restype = ctypes.c_uint
        return int(user32.GetDpiForWindow(wintypes.HWND(hwnd)) or 96)
    except (AttributeError, OSError):
        return 96


def _uia_available() -> bool:
    try:
        import uiautomation  # noqa: F401

        return True
    except ImportError:
        return False


def _enum_windows() -> list[tuple[int, str]]:
    if sys.platform != "win32":
        return []
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    result: list[tuple[int, str]] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def _cb(hwnd, _lparam):  # noqa: ANN001
        if user32.IsWindowVisible(hwnd):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                if buf.value.strip():
                    result.append((int(hwnd), buf.value))
        return True

    user32.EnumWindows(_cb, 0)
    return result


def _window_title(hwnd: int | None) -> str:
    if not hwnd or sys.platform != "win32":
        return ""
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value


def _window_pid(hwnd: int) -> int | None:
    """取窗口所属进程 PID。"""
    if not hwnd or sys.platform != "win32":
        return None
    from ctypes import wintypes

    try:
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        return int(pid.value) or None
    except (AttributeError, OSError):
        return None


def _pid_tree(root_pid: int) -> set[int]:
    """返回 root_pid 及其所有后代 PID（Edge/Chrome 的窗口常属于子进程）。"""
    pids = {int(root_pid)}
    try:
        import psutil

        proc = psutil.Process(int(root_pid))
        pids |= {c.pid for c in proc.children(recursive=True)}
    except Exception:  # noqa: BLE001 — psutil 缺失/进程已退出时退化为仅匹配自身
        pass
    return pids


def _client_rect_screen(hwnd: int | None) -> tuple[int, int, int, int] | None:
    """客户区在屏幕坐标系中的矩形 (left, top, right, bottom)。

    注意：必须检查 ClientToScreen 返回值。失败时 pt 会保持 (0,0)，
    导致"客户区=屏幕原点"的错误坐标，进而让 PrintWindow 裁剪偏移为负、
    把窗口标题栏一起截进画面（曾在 Chromium 窗口上复现）。
    """
    if not hwnd or sys.platform != "win32":
        return None
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.GetClientRect.restype = wintypes.BOOL
    user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
    user32.ClientToScreen.restype = wintypes.BOOL
    rect = wintypes.RECT()
    if not user32.GetClientRect(wintypes.HWND(hwnd), ctypes.byref(rect)):
        return None
    if rect.right <= 0 or rect.bottom <= 0:
        return None
    pt = wintypes.POINT(0, 0)
    if not user32.ClientToScreen(wintypes.HWND(hwnd), ctypes.byref(pt)):
        return None
    return (pt.x, pt.y, pt.x + rect.right, pt.y + rect.bottom)


__all__ = ["WindowsAdapter"]
