"""MVP1 场景分类与卡死检测的回归测试（纯 Pillow 合成帧，不依赖真实游戏）。

覆盖：
- 黑屏/白屏 → error；
- dialogue/combat 启发式命中；
- menu 模板命中，且无关图不得误判为 menu（反向测试）；
- 执行动作后连续同帧 → frozen_screen；空闲同帧 → 不误报；
- loading 白名单不报冻结，超时改报 loading_timeout；
- 配置可 JSON 序列化。
"""

from __future__ import annotations

import json
from io import BytesIO

import pytest

pytest.importorskip("PIL")

from PIL import Image, ImageDraw  # noqa: E402

from playranger.core.engines.scene_rules import (  # noqa: E402
    SceneClassifier,
    SceneRulesConfig,
    StuckDetector,
    frame_stats,
)


def _png(img: Image.Image) -> bytes:
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def black_frame() -> Image.Image:
    """近黑帧：带轻微压缩噪声（luma 0..14），贴近真实游戏的“黑屏”而非纯 0。

    用纯 0 会让阈值变异变成等价变异（<= 0.0 仍成立），测不出敏感度。
    """
    w, h = 320, 180
    data = bytes(((x * 7 + y * 13) % 15) for y in range(h) for x in range(w))
    return Image.frombytes("L", (w, h), data).convert("RGB")


def dark_scene_frame() -> Image.Image:
    """很暗但合法的游戏夜景（luma 15..25）：不得被判为黑屏。"""
    w, h = 320, 180
    data = bytes(15 + ((x * 3 + y * 5) % 11) for y in range(h) for x in range(w))
    return Image.frombytes("L", (w, h), data).convert("RGB")


def white_frame() -> Image.Image:
    """近白帧：带轻微噪声（luma 250..255），避免阈值变异成为等价变异。"""
    w, h = 320, 180
    data = bytes(250 + ((x * 5 + y * 11) % 6) for y in range(h) for x in range(w))
    return Image.frombytes("L", (w, h), data).convert("RGB")


def dialogue_frame() -> Image.Image:
    """真实对话框形态：底部有一块近乎纯色的对话框底板 + 少量文字行。

    判据靠 bottom_row_std_median（纯色底板 → 低）与 bottom_edge_ratio（文字 → 高）。
    """
    img = Image.new("RGB", (320, 180), (20, 24, 36))
    draw = ImageDraw.Draw(img)
    # 对话框底板：几乎占满底部信息带
    draw.rectangle([16, 118, 304, 168], fill=(232, 232, 226))
    # 三行文字（稀疏小块），制造边缘但不会拉高整带的行内方差
    for row in range(3):
        y = 128 + row * 12
        for i in range(10):
            x = 26 + i * 27
            draw.rectangle([x, y, x + 14, y + 7], fill=(40, 40, 46))
    return img


def combat_frame() -> Image.Image:
    img = Image.new("RGB", (320, 180), (25, 25, 35))
    draw = ImageDraw.Draw(img)
    draw.rectangle([20, 0, 120, 25], fill=(200, 30, 30))
    draw.rectangle([200, 0, 260, 25], fill=(30, 180, 60))
    return img


def menu_frame() -> Image.Image:
    """菜单：中央一块高亮面板，底部信息带保持空白（真实菜单按钮不会落到 62% 以下）。"""
    img = Image.new("RGB", (320, 180), (60, 60, 60))
    draw = ImageDraw.Draw(img)
    draw.rectangle([70, 34, 250, 92], fill=(235, 235, 235))
    return img


def noise_frame() -> Image.Image:
    return Image.effect_noise((320, 180), 90).convert("RGB")


@pytest.fixture()
def empty_clf(tmp_path) -> SceneClassifier:
    """不加载任何模板的分类器：单元测试不应受仓库 assets/ 中真实素材影响。"""
    return SceneClassifier(SceneRulesConfig(template_dir=str(tmp_path / "no_templates")))


def test_black_screen_is_error(empty_clf) -> None:
    png = _png(black_frame())
    stats = frame_stats(png)
    assert stats.mean_luma <= 16.0 and stats.dark_ratio >= 0.99 and stats.std_luma <= 10.0
    result = empty_clf.classify(png, stats=stats)
    assert result.scene == "error"
    assert result.source == "anomaly"
    assert result.evidence["anomaly"]["type"] == "black_screen"


def test_dark_scene_not_black_screen(empty_clf) -> None:
    """反向测试：合法暗场景不得被判为黑屏（防止阈值过松导致误报）。"""
    png = _png(dark_scene_frame())
    stats = frame_stats(png)
    assert stats.mean_luma > 16.0
    result = empty_clf.classify(png, stats=stats)
    assert result.evidence.get("anomaly") is None or result.evidence["anomaly"]["type"] != "black_screen"
    assert result.scene != "error" or result.evidence["anomaly"]["type"] != "black_screen"


def test_white_screen_is_error(empty_clf) -> None:
    result = empty_clf.classify(_png(white_frame()))
    assert result.scene == "error"
    assert result.evidence["anomaly"]["type"] == "white_screen"


def test_dialogue_heuristic(empty_clf) -> None:
    result = empty_clf.classify(_png(dialogue_frame()))
    assert result.scene == "dialogue"
    assert result.source == "rule"
    assert result.confidence >= 0.75


def test_combat_heuristic(empty_clf) -> None:
    result = empty_clf.classify(_png(combat_frame()))
    assert result.scene == "combat"
    assert result.source == "rule"
    assert result.confidence >= 0.75


def test_menu_template_hit_and_no_false_positive(tmp_path) -> None:
    tpl_root = tmp_path / "scene_templates"
    (tpl_root / "menu").mkdir(parents=True)
    (tpl_root / "menu" / "menu.png").write_bytes(_png(menu_frame()))

    cfg = SceneRulesConfig(template_dir=str(tpl_root))
    clf = SceneClassifier(cfg)

    hit = clf.classify(_png(menu_frame()))
    assert hit.scene == "menu"
    assert hit.source == "template"
    assert hit.confidence >= cfg.template_min_score

    # 反向测试：完全无关的画面不得被模板误判为 menu
    other = SceneClassifier(SceneRulesConfig(template_dir=str(tpl_root))).classify(_png(noise_frame()))
    assert other.scene != "menu"


def test_frozen_after_action() -> None:
    det = StuckDetector()
    png = _png(dialogue_frame())
    last = None
    for seq in range(1, 8):  # 首次建立哈希，其余 6 次累计重复
        last = det.update(
            png, scene="combat", action_key="tap:x=10,y=10", action_seq=seq, expect_change=True
        )
    assert last is not None
    assert last.frame_repeat >= det.config.freeze_frames
    assert last.anomaly is not None and last.anomaly.type == "frozen_screen"
    assert last.loop_score >= det.config.retry_score
    assert last.level in ("retry", "report", "abort")


def test_idle_same_frame_not_frozen() -> None:
    det = StuckDetector()
    png = _png(dialogue_frame())
    last = None
    for _ in range(10):
        last = det.update(png, scene="combat", action_key="", action_seq=0, expect_change=True)
    assert last is not None
    assert last.frame_repeat >= det.config.freeze_frames  # 画面确实没变
    assert last.anomaly is None  # 但没执行动作，不报冻结
    assert last.level == "ok"


def test_loading_whitelist_then_timeout() -> None:
    det = StuckDetector()
    png = _png(Image.new("RGB", (320, 180), (40, 50, 90)))
    frozen_seen = False
    last = None
    for i in range(10):
        last = det.update(
            png, scene="loading", action_key="wait", action_seq=i + 1,
            expect_change=False, now=1000.0 + i,
        )
        frozen_seen = frozen_seen or bool(last.anomaly and last.anomaly.type == "frozen_screen")
    assert not frozen_seen
    assert last is not None and last.anomaly is None

    last = det.update(
        png, scene="loading", action_key="wait", action_seq=11, expect_change=False, now=1030.0
    )
    assert last.anomaly is not None and last.anomaly.type == "loading_timeout"
    assert last.whitelisted is True


def test_template_score_below_threshold_not_leaked_to_rule(tmp_path) -> None:
    """反向测试：模板分未达 template_min_score 时，不得以规则阈值误判。

    真实窗口暴露过的缺陷：模板分 0.77 → 未过模板阈值 0.80，却被合并分数
    以 combat 规则阈值 0.75 命中，导致 menu 画面被判 combat。
    """
    tpl_root = tmp_path / "scene_templates"
    (tpl_root / "combat").mkdir(parents=True)
    # 与待测帧相近但非同一画面的模板（同底色 + 不同色块位置）
    tpl = Image.new("RGB", (320, 180), (18, 20, 28))
    td = ImageDraw.Draw(tpl)
    td.rectangle([10, 10, 90, 40], fill=(200, 30, 30))
    (tpl_root / "combat" / "far.png").write_bytes(_png(tpl))

    cfg = SceneRulesConfig(template_dir=str(tpl_root), template_min_score=0.99)
    # 用无特征的噪声帧：所有启发式都不过阈值，模板分也达不到 0.99
    result = SceneClassifier(cfg).classify(_png(noise_frame()))
    assert result.scene == "unknown", f"模板分泄漏到规则分支：{result.scores}"
    assert result.source == "rule"


def _layout_frame(size: tuple[int, int], corner: str) -> Image.Image:
    """两种布局差异明显的帧，用于验证"按分辨率选模板"。"""
    img = Image.new("RGB", size, (40, 44, 52))
    d = ImageDraw.Draw(img)
    w, h = size
    if corner == "tl":
        d.rectangle([0, 0, int(w * 0.45), int(h * 0.35)], fill=(240, 240, 240))
    else:
        d.rectangle([int(w * 0.55), int(h * 0.65), w, h], fill=(200, 90, 60))
    return img


def test_templates_selected_by_resolution(tmp_path) -> None:
    """分辨率专用模板优先：同一场景不同分辨率各用各的模板。"""
    root = tmp_path / "tpl"
    a = _layout_frame((1280, 720), "tl")
    b = _layout_frame((640, 360), "br")
    for res, img in (("1280x720", a), ("640x360", b)):
        d = root / "_by_res" / res / "menu"
        d.mkdir(parents=True)
        (d / "m.png").write_bytes(_png(img))

    clf = SceneClassifier(SceneRulesConfig(template_dir=str(root)))

    r1 = clf.classify(_png(a))
    assert r1.scene == "menu" and r1.source == "template"
    assert r1.evidence.get("template_res") == "1280x720"

    r2 = clf.classify(_png(b))
    assert r2.scene == "menu" and r2.source == "template"
    assert r2.evidence.get("template_res") == "640x360"


def test_templates_fall_back_to_common_dir(tmp_path) -> None:
    """没有分辨率专用目录时，回退到通用 <scene>/ 模板。"""
    root = tmp_path / "tpl"
    (root / "menu").mkdir(parents=True)
    img = _layout_frame((1280, 720), "tl")
    (root / "menu" / "m.png").write_bytes(_png(img))

    clf = SceneClassifier(SceneRulesConfig(template_dir=str(root)))
    r = clf.classify(_png(img))
    assert r.scene == "menu" and r.source == "template"
    assert r.evidence.get("template_res") in (None, "")


def test_resolution_dir_fills_missing_scene_from_common(tmp_path) -> None:
    """专用目录只覆盖部分场景时，其余场景用通用模板补齐。"""
    root = tmp_path / "tpl"
    menu_img = _layout_frame((640, 360), "tl")
    combat_img = _layout_frame((640, 360), "br")

    res_menu = root / "_by_res" / "640x360" / "menu"
    res_menu.mkdir(parents=True)
    (res_menu / "m.png").write_bytes(_png(menu_img))

    (root / "combat").mkdir(parents=True)
    (root / "combat" / "c.png").write_bytes(_png(combat_img))

    clf = SceneClassifier(SceneRulesConfig(template_dir=str(root)))

    r_menu = clf.classify(_png(menu_img))
    assert r_menu.scene == "menu"
    assert r_menu.evidence.get("template_res") == "640x360"

    # combat 在 640x360 专用目录缺失 → 用通用目录补齐
    r_combat = clf.classify(_png(combat_img))
    assert r_combat.scores.get("combat", 0) >= 0.80


def test_missing_template_dir_is_safe(tmp_path) -> None:
    """模板目录不存在时不得崩溃，且仍能靠规则给出场景。"""
    cfg = SceneRulesConfig(template_dir=str(tmp_path / "not_exist"))
    result = SceneClassifier(cfg).classify(_png(combat_frame()))
    assert result.scene == "combat"
    assert result.source == "rule"


def test_config_serializable() -> None:
    cfg = SceneRulesConfig()
    data = cfg.to_dict()
    text = json.dumps(data)
    assert "freeze_frames" in text and "loading_timeout_s" in text
    assert cfg.resolved_template_dir()
