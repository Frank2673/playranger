"""MVP2 OCR 接入层测试：ROI 裁剪、变化帧触发、节流、缓存、降级。

不依赖 rapidocr / numpy：全部用注入的假引擎。
"""

from __future__ import annotations

import json
from io import BytesIO

import pytest

pytest.importorskip("PIL")

from PIL import Image, ImageDraw  # noqa: E402

from playranger.core.engines.ocr import (  # noqa: E402
    DEFAULT_ROI_PRESETS,
    OcrConfig,
    OcrRunner,
)


def _png(w: int = 1280, h: int = 720) -> bytes:
    img = Image.new("RGB", (w, h), (18, 20, 28))
    d = ImageDraw.Draw(img)
    d.rectangle([40, int(h * 0.7), 400, int(h * 0.8)], fill=(235, 235, 235))
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class FakeEngine:
    """记录调用次数与被裁剪图像的尺寸。"""

    def __init__(self, texts: list[dict] | None = None) -> None:
        self.calls = 0
        self.sizes: list[tuple[int, int]] = []
        self.texts = texts or [{"text": "开始游戏", "score": 0.98, "box": []}]

    def __call__(self, img) -> list[dict]:
        self.calls += 1
        self.sizes.append(img.size)
        return list(self.texts)


def test_roi_crop_matches_preset() -> None:
    eng = FakeEngine()
    cfg = OcrConfig(min_roi_width=1)  # 关掉放大，便于断言裁剪尺寸
    runner = OcrRunner(cfg, engine=eng)
    png = _png(1280, 720)
    r = runner.maybe_run(png, scene="dialogue", frame_sig="sig1", frame_changed=True, now=100.0)
    assert r is not None and r.texts
    x0, y0, x1, y1 = DEFAULT_ROI_PRESETS["dialogue"]
    assert r.roi_px == [int(1280 * x0), int(720 * y0), int(1280 * x1), int(720 * y1)]
    assert eng.sizes[0] == (r.roi_px[2] - r.roi_px[0], r.roi_px[3] - r.roi_px[1])


def test_roi_upscale_small_crop() -> None:
    eng = FakeEngine()
    runner = OcrRunner(OcrConfig(min_roi_width=480), engine=eng)
    runner.maybe_run(_png(640, 360), scene="dialogue", frame_sig="s", now=100.0)
    assert eng.sizes[0][0] >= 480  # 小图被放大到最小宽度


def test_scene_not_in_whitelist_skips() -> None:
    eng = FakeEngine()
    runner = OcrRunner(OcrConfig(), engine=eng)
    for scene in ("loading", "error", "unknown", "map"):
        assert runner.maybe_run(_png(), scene=scene, frame_sig="s", now=100.0) is None
    assert eng.calls == 0


def test_throttle_blocks_second_call() -> None:
    eng = FakeEngine()
    runner = OcrRunner(OcrConfig(min_interval_s=1.0), engine=eng)
    png = _png()
    first = runner.maybe_run(png, scene="dialogue", frame_sig="a", now=100.0)
    assert first is not None and first.elapsed_ms >= 0 and eng.calls == 1

    # 0.3s 后换了一帧，但仍在节流窗口内 → 跳过，不调用引擎
    second = runner.maybe_run(png, scene="dialogue", frame_sig="b", now=100.3)
    assert second is not None and second.skipped and "节流" in second.skipped
    assert eng.calls == 1

    # 窗口过后允许调用
    third = runner.maybe_run(png, scene="dialogue", frame_sig="c", now=101.5)
    assert third is not None and not third.skipped
    assert eng.calls == 2


def test_same_frame_uses_cache() -> None:
    eng = FakeEngine()
    runner = OcrRunner(OcrConfig(min_interval_s=0.0), engine=eng)
    png = _png()
    runner.maybe_run(png, scene="dialogue", frame_sig="same", now=100.0)
    again = runner.maybe_run(png, scene="dialogue", frame_sig="same",
                             frame_changed=False, now=200.0)
    assert again is not None and again.cached is True
    assert eng.calls == 1  # 未重复识别
    assert again.texts == eng.texts

    stats = runner.stats()
    assert stats["calls"] == 1 and stats["cache_hits"] >= 1


def test_low_score_filtered() -> None:
    eng = FakeEngine(texts=[
        {"text": "开始游戏", "score": 0.95, "box": []},
        {"text": "噪声", "score": 0.1, "box": []},
    ])
    runner = OcrRunner(OcrConfig(min_score=0.3), engine=eng)
    r = runner.maybe_run(_png(), scene="menu", frame_sig="s", now=100.0)
    assert r is not None
    assert [t["text"] for t in r.texts] == ["开始游戏"]
    assert r.plain_text == "开始游戏"


def test_engine_missing_degrades_gracefully(monkeypatch) -> None:
    """未安装 rapidocr 时必须降级为 skipped，不抛异常。"""
    import playranger.core.engines.ocr as ocr_mod

    def _boom():
        raise ImportError("no rapidocr")

    monkeypatch.setattr(ocr_mod, "_rapidocr_engine", _boom)
    runner = OcrRunner(OcrConfig())
    r = runner.maybe_run(_png(), scene="dialogue", frame_sig="s", now=100.0)
    assert r is not None
    assert r.skipped and "rapidocr" in r.skipped
    assert r.texts == []


def test_engine_exception_does_not_raise() -> None:
    def _bad(_img):
        raise RuntimeError("boom")

    runner = OcrRunner(OcrConfig(min_interval_s=0.0), engine=_bad)
    r = runner.maybe_run(_png(), scene="dialogue", frame_sig="s", now=100.0)
    assert r is not None and "识别异常" in r.skipped


def test_roi_override_and_config_serializable() -> None:
    cfg = OcrConfig(roi_overrides={"dialogue": (0.0, 0.5, 1.0, 1.0)})
    assert cfg.resolved_roi("dialogue") == (0.0, 0.5, 1.0, 1.0)
    assert cfg.resolved_roi("menu") == DEFAULT_ROI_PRESETS["menu"]
    text = json.dumps(cfg.to_dict(), ensure_ascii=False)
    assert "roi_presets" in text and "min_interval_s" in text


def test_cache_bounded_by_max_cache() -> None:
    eng = FakeEngine()
    runner = OcrRunner(OcrConfig(min_interval_s=0.0, max_cache=2), engine=eng)
    png = _png()
    for i in range(5):
        runner.maybe_run(png, scene="dialogue", frame_sig=f"s{i}", now=100.0 + i)
    assert runner.stats()["cache_size"] <= 2
