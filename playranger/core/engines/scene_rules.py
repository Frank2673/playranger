"""MVP1 规则感知层：固定场景分类 + 卡死/明显异常检测。

设计约束（与 docs/DESIGN_VLA游戏试玩智能体_技术设计文档.md 第 5.1/5.2.4 节一致）：

- 纯本地、无 VLM、无 OCR、无游戏内存读取，输入只有一帧 PNG 字节。
- 不伪造结果：模板缺失、Pillow 缺失、图像解码失败时返回 ``unknown`` 并写明原因。
- 阈值全部集中在 :class:`SceneRulesConfig`，可序列化后随任务快照存档。
- 场景枚举固定，便于统计准确率：dialogue / combat / loading / puzzle / menu /
  map / cutscene / error / unknown。
- 卡死判定三信号融合：画面重复（感知哈希）+ 动作指纹 + 状态停滞；
  合法等待（loading / cutscene）不报冻结，改为加载超时判定。
"""

from __future__ import annotations

import math
import os
import time
from dataclasses import asdict, dataclass, field
from io import BytesIO
from typing import Any, Callable

from playranger.core.engines.adapters.native_base import dhash, hamming_distance

SCENES: tuple[str, ...] = (
    "dialogue",
    "combat",
    "loading",
    "puzzle",
    "menu",
    "map",
    "cutscene",
    "error",
    "unknown",
)

STATIC_ANOMALIES: tuple[str, ...] = ("black_screen", "white_screen")
ANOMALY_SEVERITY: dict[str, str] = {
    "black_screen": "P1",
    "white_screen": "P1",
    "frozen_screen": "P1",
    "loading_timeout": "P1",
}

_WORK_W = 320
_WORK_H = 180
_TEMPLATE_W = 96
_TEMPLATE_H = 54
_EDGE_THRESHOLD = 40  # FIND_EDGES 后 0..255 强度，超过该值计为边缘像素
_DARK_LUMA = 16
_BRIGHT_LUMA = 240


def default_template_dir() -> str:
    """默认模板目录：<repo>/assets/scene_templates/<scene>/*.png。

    本文件位于 <repo>/playranger/core/engines/scene_rules.py，
    因此向上 3 级（engines → core → playranger 包）后再上 1 级才是仓库根。
    """
    pkg_dir = os.path.dirname(os.path.abspath(__file__))          # <repo>/playranger/core/engines
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(pkg_dir)))  # <repo>
    return os.path.join(repo_root, "assets", "scene_templates")


@dataclass
class SceneRulesConfig:
    """场景分类与卡死检测的全部阈值（可序列化存档）。"""

    # 静态异常
    black_mean_luma: float = 16.0
    black_dark_ratio: float = 0.96
    black_std: float = 10.0
    white_mean_luma: float = 240.0
    white_bright_ratio: float = 0.96
    white_std: float = 10.0

    # 场景分类
    template_min_score: float = 0.80
    dialogue_min_score: float = 0.75
    combat_min_score: float = 0.75
    loading_min_score: float = 0.60
    # 对话框判据：底部边缘密度 / 全帧边缘密度的比值下限（局部文字区 vs 满屏纹理）
    dialogue_focus_ratio: float = 2.0
    # 加载画面判据：边缘率与方差上限（超过即认为有结构，不是加载画面）
    loading_max_edge_ratio: float = 0.012
    loading_max_std: float = 18.0
    # 血条判据：顶部最长横向连续红/绿条带占宽比（真实窄血条实测 1.3%–16%）
    combat_bar_run: float = 0.015
    template_dir: str = ""  # 空 = default_template_dir()

    # 卡死检测
    freeze_hamming: int = 2
    freeze_frames: int = 6
    action_repeat_m: int = 3
    state_stagnant_s: float = 20.0
    loading_timeout_s: float = 20.0
    wait_scenes: tuple[str, ...] = ("loading", "cutscene")
    weight_frame: float = 0.4
    weight_action: float = 0.3
    weight_state: float = 0.3
    retry_score: float = 0.60
    report_score: float = 0.85
    abort_score: float = 0.95

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def resolved_template_dir(self) -> str:
        return self.template_dir or default_template_dir()


@dataclass
class FrameStats:
    """单帧的低成本统计量（一次解码，多处复用）。"""

    width: int = 0
    height: int = 0
    mean_luma: float = 0.0
    std_luma: float = 0.0
    dark_ratio: float = 0.0
    bright_ratio: float = 0.0
    edge_ratio: float = 0.0
    bottom_edge_ratio: float = 0.0
    bottom_std: float = 0.0
    # 底部信息带"有边缘的行占比"：对话框的文字集中在少数行（0.2-0.5），
    # 棋盘/地图等均匀纹理 UI 几乎每行都有边缘（≈1.0）。实测 3 类真实素材分离度最好。
    bottom_edge_row_ratio: float = 0.0
    top_saturated_ratio: float = 0.0
    top_red_ratio: float = 0.0
    top_green_ratio: float = 0.0
    # 顶部最长横向连续红/绿条带占宽度比：血条的本质特征（零散红色 UI 不会形成长条带）
    top_bar_run_ratio: float = 0.0

    def to_dict(self) -> dict[str, float]:
        return asdict(self)


@dataclass
class AnomalyResult:
    """单帧/时序异常结论。"""

    type: str = ""
    severity: str = "info"
    detail: str = ""
    evidence: dict[str, Any] = field(default_factory=dict)

    @property
    def triggered(self) -> bool:
        return bool(self.type)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SceneResult:
    """场景分类结论。"""

    scene: str
    confidence: float
    source: str = "rule"  # rule / template / anomaly / fallback
    scores: dict[str, float] = field(default_factory=dict)
    evidence: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _ratio(hist: list[int], total: int, lo: int, hi: int) -> float:
    if total <= 0:
        return 0.0
    return sum(hist[lo:hi]) / total


def _mean_std(hist: list[int], total: int) -> tuple[float, float]:
    if total <= 0:
        return 0.0, 0.0
    mean = sum(i * c for i, c in enumerate(hist)) / total
    var = sum(((i - mean) ** 2) * c for i, c in enumerate(hist)) / total
    return mean, math.sqrt(max(0.0, var))


def frame_stats(png_bytes: bytes) -> FrameStats:
    """计算一帧的亮度/边缘/颜色统计。

    只依赖 Pillow；解码失败抛 ValueError，由调用方决定降级策略。
    """
    try:
        from PIL import Image, ImageFilter, ImageStat
    except ImportError as exc:  # pragma: no cover - 环境缺失时明确报错
        raise RuntimeError("场景规则层需要 Pillow，请先安装：pip install pillow>=10.0.0") from exc

    with Image.open(BytesIO(png_bytes)) as src:
        img = src.convert("RGB")
    img.thumbnail((_WORK_W, _WORK_H))
    w, h = img.size
    if w <= 0 or h <= 0:
        raise ValueError("空图像")

    gray = img.convert("L")
    hist = gray.histogram()
    total = w * h
    mean, std = _mean_std(hist, total)

    edges = gray.filter(ImageFilter.FIND_EDGES)
    ehist = edges.histogram()
    edge_ratio = _ratio(ehist, total, _EDGE_THRESHOLD, 256)

    bottom = gray.crop((0, int(h * 0.62), w, int(h * 0.95)))
    bw, bh = bottom.size
    btotal = bw * bh
    bmean, bstd = _mean_std(bottom.histogram(), btotal)
    b_edges = bottom.filter(ImageFilter.FIND_EDGES)
    b_edge_ratio = _ratio(b_edges.histogram(), btotal, _EDGE_THRESHOLD, 256)

    # 有边缘的行占比：缩到 64 宽后逐行判，避免逐像素拖慢（实测 <1ms）
    probe = b_edges.resize((64, max(1, min(24, bh))))
    pw_, ph_ = probe.size
    pp = probe.load()
    rows_with_edges = 0
    for y in range(ph_):
        for x in range(pw_):
            if pp[x, y] > _EDGE_THRESHOLD:
                rows_with_edges += 1
                break
    b_edge_row_ratio = rows_with_edges / max(1, ph_)

    # 血条等彩色元素集中在顶部；小图逐像素判色，避免误判大面积背景。
    top = img.crop((0, 0, w, max(1, int(h * 0.14)))
                   ).resize((160, max(1, int(160 * h * 0.14 / w))))
    pixels = list(top.getdata())
    n_top = max(1, len(pixels))
    red = green = saturated = 0
    for r, g, b in pixels:
        mx, mn = max(r, g, b), min(r, g, b)
        if mx >= 110 and (mx - mn) >= 60 and mx >= mn * 1.6:
            saturated += 1
            if r >= 110 and r >= g * 1.5 and r >= b * 1.5:
                red += 1
            elif g >= 100 and g >= r * 1.25 and g >= b * 1.25:
                green += 1

    # 最长横向连续条带（血条特征）：按行扫描，取最长连续彩色段 / 顶区宽度
    tw, th = top.size
    tp = top.load()
    best_run = 0
    for y in range(0, th, 2):
        run = 0
        for x in range(tw):
            r, g, b = tp[x, y]
            mx, mn = max(r, g, b), min(r, g, b)
            if mx >= 110 and (mx - mn) >= 60 and mx >= mn * 1.6:
                run += 1
                if run > best_run:
                    best_run = run
            else:
                run = 0

    del bmean
    return FrameStats(
        width=w,
        height=h,
        mean_luma=mean,
        std_luma=std,
        dark_ratio=_ratio(hist, total, 0, _DARK_LUMA + 1),
        bright_ratio=_ratio(hist, total, _BRIGHT_LUMA + 1, 256),
        edge_ratio=edge_ratio,
        bottom_edge_ratio=b_edge_ratio,
        bottom_std=bstd,
        bottom_edge_row_ratio=b_edge_row_ratio,
        top_saturated_ratio=saturated / n_top,
        top_red_ratio=red / n_top,
        top_green_ratio=green / n_top,
        top_bar_run_ratio=best_run / max(1, tw),
    )


def _png_size_key(png_bytes: bytes) -> str | None:
    """返回截图像素尺寸键 "WxH"，用于选择分辨率专用模板目录。"""
    try:
        from PIL import Image

        with Image.open(BytesIO(png_bytes)) as src:
            w, h = src.size
        if w <= 0 or h <= 0:
            return None
        return f"{w}x{h}"
    except Exception:
        return None


def _thumb_pixels(png_bytes: bytes) -> list[int] | None:
    try:
        from PIL import Image

        with Image.open(BytesIO(png_bytes)) as src:
            thumb = src.convert("L").resize((_TEMPLATE_W, _TEMPLATE_H))
        return list(thumb.getdata())
    except Exception:
        return None


def _template_similarity(
    a: list[int],
    b: list[int],
    dh_a: str | None,
    dh_b: str | None,
    *,
    skip_if_distance: int = 14,
) -> float:
    n = min(len(a), len(b))
    if n <= 0:
        return 0.0
    # dHash 预筛：结构差异过大直接判 0，省掉全图 MAE（模板多时是主要开销）
    if dh_a and dh_b:
        dist = hamming_distance(dh_a, dh_b)
        if dist is not None:
            if dist > skip_if_distance:
                return 0.0
            mae = sum(abs(a[i] - b[i]) for i in range(n)) / n
            s_mae = 1.0 - mae / 255.0
            s_dh = 1.0 - dist / max(1, len(dh_a) * 4)
            return 0.6 * s_dh + 0.4 * s_mae
    mae = sum(abs(a[i] - b[i]) for i in range(n)) / n
    return 1.0 - mae / 255.0


class SceneClassifier:
    """固定场景分类器：静态异常 → 模板匹配 → 布局启发式。"""

    def __init__(self, config: SceneRulesConfig | None = None, ocr: Callable[[bytes], list[str]] | None = None):
        self.config = config or SceneRulesConfig()
        self._ocr = ocr  # 预留：MVP1 不启用，接入 OCR 后可做关键词加权
        # 按分辨率分组的模板缓存：key = "WxH"，"" 表示通用模板
        self._tpl_cache: dict[str, dict[str, list[tuple[str, list[int], str | None]]]] = {}
        self._thumb_cache: dict[int, tuple[str, list[int], str | None]] = {}
        self.last_template_res: str = ""

    def reset(self) -> None:
        self._tpl_cache.clear()
        self._thumb_cache.clear()
        self.last_template_res = ""

    # ── 模板 ────────────────────────────────────────────────
    @staticmethod
    def _scan_scene_dir(root: str) -> dict[str, list[tuple[str, list[int], str | None]]]:
        """扫描 <root>/<scene>/*.png；root 下的其他子目录（如 _by_res）自然被跳过。"""
        loaded: dict[str, list[tuple[str, list[int], str | None]]] = {}
        if not os.path.isdir(root):
            return loaded
        for scene in SCENES:
            scene_dir = os.path.join(root, scene)
            if not os.path.isdir(scene_dir):
                continue
            for name in sorted(os.listdir(scene_dir)):
                if not name.lower().endswith(".png"):
                    continue
                try:
                    with open(os.path.join(scene_dir, name), "rb") as fh:
                        raw = fh.read()
                except OSError:
                    continue
                pixels = _thumb_pixels(raw)
                if pixels is None:
                    continue
                loaded.setdefault(scene, []).append((name, pixels, dhash(raw)))
        return loaded

    def _load_templates(self, size_key: str | None = None) -> dict[str, list[tuple[str, list[int], str | None]]]:
        """加载模板。

        目录约定（按优先级）：
          <template_dir>/_by_res/<WxH>/<scene>/*.png   ← 该分辨率的专用模板
          <template_dir>/<scene>/*.png                 ← 与分辨率无关的通用模板
        专用模板优先；某场景在专用目录里缺失时，用通用模板补齐。
        """
        cache_key = size_key or ""
        cached = self._tpl_cache.get(cache_key)
        if cached is not None:
            self.last_template_res = cached[1]
            return cached[0]

        root = self.config.resolved_template_dir()
        loaded: dict[str, list[tuple[str, list[int], str | None]]] = {}
        used_res = ""
        if size_key:
            res_root = os.path.join(root, "_by_res", size_key)
            if os.path.isdir(res_root):
                loaded = self._scan_scene_dir(res_root)
                if loaded:
                    used_res = size_key
        base = self._scan_scene_dir(root)
        for scene, items in base.items():
            if scene not in loaded:  # 只补缺，不覆盖专用模板
                loaded[scene] = items
        self._tpl_cache[cache_key] = (loaded, used_res)
        self.last_template_res = used_res
        return loaded

    def _template_scores(self, png_bytes: bytes) -> tuple[dict[str, float], dict[str, str]]:
        size_key = _png_size_key(png_bytes)
        templates = self._load_templates(size_key)
        if not templates:
            return {}, {}
        try:
            pixels = _thumb_pixels(png_bytes)
            dh = dhash(png_bytes)
        except Exception:
            return {}, {}
        if pixels is None:
            return {}, {}
        best: dict[str, float] = {}
        best_name: dict[str, str] = {}
        for scene, items in templates.items():
            for name, tpl_pixels, tpl_dh in items:
                score = _template_similarity(pixels, tpl_pixels, dh, tpl_dh)
                if score > best.get(scene, 0.0):
                    best[scene] = score
                    best_name[scene] = name
        return best, best_name

    # ── 启发式 ──────────────────────────────────────────────
    def _heuristic_scores(self, stats: FrameStats) -> dict[str, float]:
        c = self.config
        scores: dict[str, float] = {}
        # 对话框：底部是"局部密集文字区"——底部边缘密度显著高于全帧，
        # 且自身绝对密度够。棋盘/地图是满屏均匀纹理，该比值约 1.0，据此排除。
        focus = stats.bottom_edge_ratio / max(1e-4, stats.edge_ratio)
        text = min(1.0, stats.bottom_edge_ratio / 0.06)
        scores["dialogue"] = min(1.0, focus / max(0.1, c.dialogue_focus_ratio)) * text
        # 战斗：顶部存在横向连续红/绿条带（血条本质特征，零散色块不会成条）
        run = min(1.0, stats.top_bar_run_ratio / max(1e-4, c.combat_bar_run))
        scores["combat"] = 0.75 * run + 0.25 * min(1.0, (stats.top_red_ratio + stats.top_green_ratio) / 0.04)
        # 加载：画面"极其平坦"才算——阈值必须够严，否则深色静态菜单会被误判。
        # 注意：loading 与 menu 在单帧统计上高度重叠，稳定识别需模板或时序判断。
        uniform = 1.0 - min(1.0, stats.edge_ratio / max(1e-4, c.loading_max_edge_ratio))
        flat = 1.0 - min(1.0, stats.std_luma / max(0.1, c.loading_max_std))
        mid = 1.0 if 25.0 <= stats.mean_luma <= 235.0 else 0.0
        scores["loading"] = 0.55 * uniform + 0.25 * flat + 0.20 * mid
        return scores

    def _static_anomaly(self, stats: FrameStats) -> AnomalyResult | None:
        c = self.config
        if (stats.mean_luma <= c.black_mean_luma and stats.dark_ratio >= c.black_dark_ratio
                and stats.std_luma <= c.black_std):
            return AnomalyResult(
                type="black_screen",
                severity=ANOMALY_SEVERITY["black_screen"],
                detail=f"帧几乎全黑：mean_luma={stats.mean_luma:.1f}, dark_ratio={stats.dark_ratio:.3f}",
                evidence={"mean_luma": stats.mean_luma, "dark_ratio": stats.dark_ratio, "std": stats.std_luma},
            )
        if (stats.mean_luma >= c.white_mean_luma and stats.bright_ratio >= c.white_bright_ratio
                and stats.std_luma <= c.white_std):
            return AnomalyResult(
                type="white_screen",
                severity=ANOMALY_SEVERITY["white_screen"],
                detail=f"帧几乎全白：mean_luma={stats.mean_luma:.1f}, bright_ratio={stats.bright_ratio:.3f}",
                evidence={"mean_luma": stats.mean_luma, "bright_ratio": stats.bright_ratio, "std": stats.std_luma},
            )
        return None

    # ── 主入口 ──────────────────────────────────────────────
    def classify(self, png_bytes: bytes, stats: FrameStats | None = None) -> SceneResult:
        try:
            stats = stats or frame_stats(png_bytes)
            anomaly = self._static_anomaly(stats)
            tpl_scores, tpl_names = self._template_scores(png_bytes)
            heur = self._heuristic_scores(stats)
            scores = {**heur, **{k: max(v, heur.get(k, 0.0)) for k, v in tpl_scores.items()}}
            evidence: dict[str, Any] = {"stats": stats.to_dict(), "heuristic": heur, "template": tpl_scores}
            if self.last_template_res:
                evidence["template_res"] = self.last_template_res
            if tpl_names:
                evidence["template_name"] = tpl_names

            if anomaly is not None:
                return SceneResult(
                    scene="error",
                    confidence=round(max(0.9, scores.get("loading", 0.0)), 3),
                    source="anomaly",
                    scores=scores,
                    evidence={**evidence, "anomaly": anomaly.to_dict()},
                )

            c = self.config
            thresholds = {
                "dialogue": c.dialogue_min_score,
                "combat": c.combat_min_score,
                "loading": c.loading_min_score,
            }
            # 模板命中优先，其次启发式
            best_scene, best_score = "", 0.0
            for scene, score in tpl_scores.items():
                if score >= c.template_min_score and score > best_score:
                    best_scene, best_score = scene, score
            source = "template"
            if not best_scene:
                # 注意：这里必须用 heur 而不是合并后的 scores。
                # 模板分未达 template_min_score 时若泄漏到这里，会被更低的
                # 规则阈值（如 combat 0.75）误判为规则命中。
                for scene, th in thresholds.items():
                    score = heur.get(scene, 0.0)
                    if score >= th and score > best_score:
                        best_scene, best_score = scene, score
                source = "rule"

            if not best_scene:
                return SceneResult(scene="unknown", confidence=0.0, source="rule", scores=scores, evidence=evidence)

            reasons = {
                "dialogue": "底部信息带边缘率/对比度超过阈值",
                "combat": "顶部彩色血条占比超过阈值",
                "loading": "整帧低边缘、低方差且中亮度",
            }.get(best_scene, "模板相似度超过阈值")
            evidence["reason"] = reasons
            return SceneResult(
                scene=best_scene,
                confidence=round(min(0.99, best_score), 3),
                source=source,
                scores={k: round(v, 3) for k, v in scores.items()},
                evidence=evidence,
            )
        except Exception as exc:  # 解码/统计失败时显式降级，不伪造场景
            return SceneResult(
                scene="unknown",
                confidence=0.0,
                source="fallback",
                evidence={"error": f"{type(exc).__name__}: {exc}"},
            )


@dataclass
class StuckResult:
    """单帧时序判定结论。"""

    loop_score: float = 0.0
    level: str = "ok"  # ok / retry / report / abort
    anomaly: AnomalyResult | None = None
    frame_repeat: int = 0
    action_repeat: int = 0
    state_stagnant_s: float = 0.0
    whitelisted: bool = False
    reasons: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "loop_score": round(self.loop_score, 3),
            "level": self.level,
            "anomaly": self.anomaly.to_dict() if self.anomaly else None,
            "frame_repeat": self.frame_repeat,
            "action_repeat": self.action_repeat,
            "state_stagnant_s": round(self.state_stagnant_s, 2),
            "whitelisted": self.whitelisted,
            "reasons": list(self.reasons),
        }


class StuckDetector:
    """卡死/循环检测器：画面重复 + 动作指纹 + 状态停滞。

    使用方式（每帧调用一次）：:

        det = StuckDetector()
        r = det.update(png, scene="combat", action_key="tap:0.5,0.5",
                       action_seq=3, state_key=("combat", "任务A", 100), now=time.time())

    ``action_seq`` 由执行层在每次动作后自增；只有发生过动作且画面仍重复时
    才可能判冻结，避免玩家/智能体空闲等待被误报。``wait`` 动作调用方应传
    ``expect_change=False``。
    """

    def __init__(self, config: SceneRulesConfig | None = None):
        self.config = config or SceneRulesConfig()
        self.reset()

    def reset(self) -> None:
        self._prev_dhash: str | None = None
        self._frame_repeat = 0
        self._last_action_key = ""
        self._action_repeat = 0
        self._state_key: Any = None
        self._state_since: float | None = None
        self._last_change_action_seq = 0
        self._loading_since: float | None = None
        self._high_streak = 0

    def snapshot(self) -> dict[str, Any]:
        """内部计数器快照，用于异常上报/随任务存档。"""
        return {
            "frame_repeat": self._frame_repeat,
            "action_repeat": self._action_repeat,
            "state_key": repr(self._state_key),
            "state_since": self._state_since,
            "last_change_action_seq": self._last_change_action_seq,
            "loading_since": self._loading_since,
            "high_streak": self._high_streak,
            "config": self.config.to_dict(),
        }

    def update(
        self,
        png_bytes: bytes | None = None,
        *,
        scene: str = "unknown",
        action_key: str = "",
        action_seq: int = 0,
        state_key: Any = None,
        expect_change: bool = True,
        now: float | None = None,
    ) -> StuckResult:
        c = self.config
        now = time.time() if now is None else now
        reasons: list[str] = []

        # 1) 画面重复计数（感知哈希；不可用时退化为不计数并写明原因）
        if png_bytes:
            dh = dhash(png_bytes)
            if dh and self._prev_dhash:
                dist = hamming_distance(dh, self._prev_dhash)
                if dist is not None and dist <= c.freeze_hamming:
                    self._frame_repeat += 1
                else:
                    self._frame_repeat = 0
                    self._last_change_action_seq = action_seq
            elif dh:
                self._frame_repeat = 0
            else:
                reasons.append("dhash 不可用（Pillow 缺失或图像解码失败），画面重复不参与判定")
            self._prev_dhash = dh
        if self._frame_repeat:
            reasons.append(f"frame_repeat={self._frame_repeat}/{c.freeze_frames}（hamming≤{c.freeze_hamming}）")

        # 2) 动作指纹
        if action_key:
            if action_key == self._last_action_key:
                self._action_repeat += 1
            else:
                self._action_repeat = 1
        else:
            self._action_repeat = 0
        self._last_action_key = action_key
        if self._action_repeat > 1:
            reasons.append(f"action_repeat={self._action_repeat}/{c.action_repeat_m}: {action_key}")

        # 3) 状态停滞
        if state_key is None:
            self._state_since = None
            stagnant = 0.0
        else:
            if state_key != self._state_key or self._state_since is None:
                self._state_key = state_key
                self._state_since = now
            stagnant = max(0.0, now - self._state_since)
        if stagnant >= c.state_stagnant_s:
            reasons.append(f"state_stagnant={stagnant:.1f}s/{c.state_stagnant_s:.0f}s")

        # 4) 合法等待：loading/cutscene 不报冻结，但超时升级为加载超时
        whitelisted = scene in c.wait_scenes
        anomaly: AnomalyResult | None = None
        if scene == "loading":
            if self._loading_since is None:
                self._loading_since = now
            elif now - self._loading_since >= c.loading_timeout_s:
                anomaly = AnomalyResult(
                    type="loading_timeout",
                    severity=ANOMALY_SEVERITY["loading_timeout"],
                    detail=f"加载场景持续 {now - self._loading_since:.1f}s 超过阈值 {c.loading_timeout_s:.0f}s",
                    evidence={"scene": scene, "loading_duration_s": round(now - self._loading_since, 2),
                              "frame_repeat": self._frame_repeat},
                )
        else:
            self._loading_since = None

        pending_action = expect_change and action_seq > self._last_change_action_seq
        if (not whitelisted and pending_action and self._frame_repeat >= c.freeze_frames):
            anomaly = AnomalyResult(
                type="frozen_screen",
                severity=ANOMALY_SEVERITY["frozen_screen"],
                detail=(f"执行动作后连续 {self._frame_repeat} 帧画面重复（hamming≤{c.freeze_hamming}），"
                        f"疑似冻结；scene={scene}"),
                evidence={"scene": scene, "frame_repeat": self._frame_repeat,
                          "action_seq": action_seq, "change_seq": self._last_change_action_seq},
            )

        # 5) 融合分
        wf, wa, ws = c.weight_frame, c.weight_action, c.weight_state
        frame_score = 0.0 if whitelisted else min(1.0, self._frame_repeat / max(1, c.freeze_frames))
        action_score = min(1.0, self._action_repeat / max(1, c.action_repeat_m))
        state_score = min(1.0, stagnant / max(1e-6, c.state_stagnant_s))
        total_w = wf + wa + ws
        loop_score = (wf * frame_score + wa * action_score + ws * state_score) / total_w

        if loop_score >= c.abort_score:
            self._high_streak += 1
        else:
            self._high_streak = 0
        if loop_score >= c.abort_score and self._high_streak >= 3:
            level = "abort"
        elif loop_score >= c.report_score and self._high_streak >= 2:
            level = "report"
        elif loop_score >= c.retry_score:
            level = "retry"
        else:
            level = "ok"
        reasons.append(f"loop_score={loop_score:.3f} → {level}")

        return StuckResult(
            loop_score=loop_score,
            level=level,
            anomaly=anomaly,
            frame_repeat=self._frame_repeat,
            action_repeat=self._action_repeat,
            state_stagnant_s=stagnant,
            whitelisted=whitelisted,
            reasons=reasons,
        )
