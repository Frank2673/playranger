"""MVP2 OCR 接入层：按场景预设 ROI + 变化帧触发 + 结果缓存。

设计约束（来自实测）：
- RapidOCR 单次识别约 430–470 ms，**不能每帧调用**；
- 因此只对"变化帧 + 指定场景 + ROI 子区域"调用，并做最小间隔节流与缓存；
- OCR 是可选依赖：未安装 rapidocr_onnxruntime 时整体降级为不可用，不阻断试玩。

用法：
    runner = OcrRunner()
    result = runner.maybe_run(png, scene="dialogue", frame_sig=sig)
    if result and result.texts:
        ...
"""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from io import BytesIO
from typing import Any, Callable

# 归一化 ROI：(x0, y0, x1, y1)，取值 0–1，相对客户区宽高
RoiBox = tuple[float, float, float, float]

# 场景 → ROI 预设。未列出的场景不做 OCR。
DEFAULT_ROI_PRESETS: dict[str, RoiBox] = {
    # 底部对话框：字幕/NPC 台词/选项
    "dialogue": (0.04, 0.62, 0.96, 0.96),
    # 菜单：中央面板（标题/按钮/选项）
    "menu": (0.12, 0.20, 0.88, 0.85),
    # 战斗：顶部 HUD（关卡名/目标/计分）
    "combat": (0.0, 0.0, 1.0, 0.14),
    # 解谜：顶部与底部（分步提示常在底部）
    "puzzle": (0.0, 0.0, 1.0, 0.30),
    # 过场字幕
    "cutscene": (0.04, 0.74, 0.96, 0.98),
}

# 引擎签名：接收已裁剪的 PIL 图像，返回 [{"text": str, "score": float, "box": [[x,y],...]}]
EngineCallable = Callable[[Any], list[dict[str, Any]]]


@dataclass
class OcrConfig:
    """OCR 运行参数（可序列化归档）。"""

    enabled: bool = True
    # 最小调用间隔（秒）：实测单次 ~0.43 s，默认 1 s 以把平均开销压到 50 ms 级
    min_interval_s: float = 1.0
    # 允许 OCR 的场景（其余场景直接跳过）
    scenes: tuple[str, ...] = ("dialogue", "menu", "combat", "puzzle", "cutscene")
    # 场景 ROI 覆盖：{scene: (x0, y0, x1, y1)}
    roi_overrides: dict[str, RoiBox] = field(default_factory=dict)
    # 缓存上限（按 frame_sig + scene + roi）
    max_cache: int = 256
    # 送入引擎前把 ROI 放大到的最小宽度（小字更准，代价是耗时）
    min_roi_width: int = 480
    # 低于该置信度的结果丢弃
    min_score: float = 0.3

    def resolved_roi(self, scene: str) -> RoiBox | None:
        if scene in self.roi_overrides:
            return self.roi_overrides[scene]
        return DEFAULT_ROI_PRESETS.get(scene)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["scenes"] = list(self.scenes)
        d["roi_presets"] = {k: list(v) for k, v in DEFAULT_ROI_PRESETS.items()}
        return d


@dataclass
class OcrResult:
    """一次 OCR 调用的结果或跳过原因。"""

    texts: list[dict[str, Any]] = field(default_factory=list)
    elapsed_ms: int = 0
    cached: bool = False
    skipped: str = ""
    roi_px: list[int] = field(default_factory=list)

    @property
    def plain_text(self) -> str:
        return " ".join(t.get("text", "") for t in self.texts if t.get("text"))

    def to_dict(self) -> dict[str, Any]:
        return {
            "texts": self.texts,
            "elapsed_ms": self.elapsed_ms,
            "cached": self.cached,
            "skipped": self.skipped,
            "roi_px": self.roi_px,
            "plain_text": self.plain_text,
        }


def _rapidocr_engine() -> EngineCallable:
    """懒加载 RapidOCR；未安装时抛 ImportError，由调用方降级。"""
    from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]

    engine = RapidOCR()

    def _call(img: Any) -> list[dict[str, Any]]:
        import numpy as np  # rapidocr 的既有依赖

        res = engine(np.array(img.convert("RGB")))
        rows = res[0] if isinstance(res, tuple) else res
        out: list[dict[str, Any]] = []
        for row in rows or []:
            box, text, score = row[0], row[1], row[2]
            out.append({"text": str(text), "score": float(score), "box": box})
        return out

    return _call


class OcrRunner:
    """按场景 ROI + 变化帧 + 节流 + 缓存执行 OCR。"""

    def __init__(self, config: OcrConfig | None = None, engine: EngineCallable | None = None) -> None:
        self.config = config or OcrConfig()
        self._engine = engine
        self._load_error = ""
        self._cache: dict[tuple[str, str, tuple[float, float, float, float]], OcrResult] = {}
        self._last_run_ts = 0.0
        self._calls = 0
        self._cache_hits = 0
        self._skips = 0
        self._total_ms = 0

    # ── 引擎 ────────────────────────────────────────────────
    def available(self) -> tuple[bool, str]:
        if self._engine is not None:
            return True, "injected"
        if getattr(self, "_load_attempted", False):
            return (self._engine is not None), self._load_error
        self._load_attempted = True
        try:
            self._engine = _rapidocr_engine()
            return True, "rapidocr_onnxruntime"
        except ImportError as exc:
            self._load_error = (
                f"未安装 rapidocr_onnxruntime，OCR 降级关闭（pip install rapidocr-onnxruntime）：{exc}"
            )
        except Exception as exc:  # noqa: BLE001 — 初始化失败同样降级
            self._load_error = f"RapidOCR 初始化失败：{type(exc).__name__}: {exc}"
        return False, self._load_error

    # ── 主入口 ──────────────────────────────────────────────
    def maybe_run(
        self,
        png_bytes: bytes | None,
        scene: str,
        frame_sig: str,
        *,
        frame_changed: bool = True,
        now: float | None = None,
    ) -> OcrResult | None:
        """在满足条件时执行 OCR；不满足返回 None（不产生调用开销）。"""
        c = self.config
        if not c.enabled:
            return None
        if not png_bytes:
            return None
        if scene not in c.scenes:
            self._skips += 1
            return None
        roi = c.resolved_roi(scene)
        if roi is None:
            self._skips += 1
            return None
        # 帧未变化：直接复用缓存，不重复识别
        key = (frame_sig or "", scene, roi)
        if not frame_changed and key in self._cache:
            self._cache_hits += 1
            hit = self._cache[key]
            return OcrResult(texts=hit.texts, elapsed_ms=0, cached=True, roi_px=hit.roi_px)

        ok, reason = self.available()
        if not ok:
            return OcrResult(skipped=reason)

        now = time.time() if now is None else now
        elapsed_since = now - self._last_run_ts
        if elapsed_since < c.min_interval_s:
            # 节流窗口内：有缓存就用缓存，没有就跳过
            if key in self._cache:
                self._cache_hits += 1
                hit = self._cache[key]
                return OcrResult(texts=hit.texts, elapsed_ms=0, cached=True, roi_px=hit.roi_px)
            self._skips += 1
            return OcrResult(skipped=f"节流：距上次调用 {elapsed_since * 1000:.0f}ms < {c.min_interval_s * 1000:.0f}ms")

        img, roi_px = self._crop(png_bytes, roi)
        if img is None:
            return OcrResult(skipped="ROI 裁剪失败")
        started = time.perf_counter()
        try:
            raw = self._engine(img)  # type: ignore[misc]
        except Exception as exc:  # noqa: BLE001 — 单次识别失败不影响主流程
            return OcrResult(skipped=f"识别异常：{type(exc).__name__}: {exc}", roi_px=roi_px)
        elapsed_ms = int((time.perf_counter() - started) * 1000)

        texts = [t for t in raw if float(t.get("score", 0.0)) >= c.min_score]
        result = OcrResult(texts=texts, elapsed_ms=elapsed_ms, roi_px=roi_px)
        self._last_run_ts = now
        self._calls += 1
        self._total_ms += elapsed_ms
        self._store(key, result)
        return result

    # ── 内部 ────────────────────────────────────────────────
    def _crop(self, png_bytes: bytes, roi: RoiBox) -> tuple[Any, list[int]]:
        try:
            from PIL import Image
        except ImportError:
            return None, []
        try:
            with Image.open(BytesIO(png_bytes)) as src:
                img = src.convert("RGB")
        except Exception:  # noqa: BLE001
            return None, []
        w, h = img.size
        x0 = max(0, min(w - 1, int(w * max(0.0, min(1.0, roi[0])))))
        y0 = max(0, min(h - 1, int(h * max(0.0, min(1.0, roi[1])))))
        x1 = max(x0 + 1, min(w, int(w * max(0.0, min(1.0, roi[2])))))
        y1 = max(y0 + 1, min(h, int(h * max(0.0, min(1.0, roi[3])))))
        crop = img.crop((x0, y0, x1, y1))
        # 小字放大：宽度不足时按比例放大，避免识别率骤降
        if crop.width < self.config.min_roi_width and crop.width > 0:
            scale = self.config.min_roi_width / crop.width
            crop = crop.resize((int(crop.width * scale), int(crop.height * scale)))
        return crop, [x0, y0, x1, y1]

    def _store(self, key: tuple[str, str, RoiBox], result: OcrResult) -> None:
        if len(self._cache) >= self.config.max_cache:
            self._cache.clear()
        self._cache[key] = result

    # ── 运维 ────────────────────────────────────────────────
    def reset(self) -> None:
        self._cache.clear()
        self._last_run_ts = 0.0

    def stats(self) -> dict[str, Any]:
        return {
            "calls": self._calls,
            "cache_hits": self._cache_hits,
            "skips": self._skips,
            "cache_size": len(self._cache),
            "avg_ms": round(self._total_ms / self._calls, 1) if self._calls else 0.0,
            "config": self.config.to_dict(),
        }
