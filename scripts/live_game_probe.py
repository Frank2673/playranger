"""只读「公网活体游戏」探针（标准库零依赖）。

用途
----
为 PlayRanger 的兼容性测试找真实可访问的公网游戏靶子，并把每个靶子的
可达性 / 嵌入许可（CSP）/ 渲染技术指纹一次性机判出来，避免凭记忆臆造链接。

诚实边界（重要）
----------------
本脚本只做它在「无浏览器、纯 HTTP」前提下真正能判定的两层：
  1. http       —— 服务器是否可达、最终状态码、是否跳转；
  2. fingerprint—— 抓首包 HTML，做 canvas/webgl/DOM 指纹 + CSP frame-ancestors。
第三层「能否被 Playwright 自动化驱动」无法用纯 HTTP 判定（pointer-lock、
登录墙、反自动化都可能拦截），因此 automatable 恒为 "needs_browser"，
绝不臆造成 true/false；需另用真实浏览器（如 console.py 的浏览器通道）核验。

安全 / 合规
-----------
* 纯只读 GET，不带 cookie、不提交表单、不下载二进制、不 vendoring 第三方资源；
* 每个靶子的 license 仅登记「已知线索」，未核实一律 "unknown"，商用前必须人工核许可；
* 任一靶子失败只把它标灰（status=error），不影响其它靶子，也不影响退出码；
  仅当传 --strict 且有靶子里 http 层失败时才以非零退出。

用法
----
  python scripts/live_game_probe.py                 # 打印 Markdown 摘要
  python scripts/live_game_probe.py --json out.json # 同时落机读报告
  python scripts/live_game_probe.py --strict        # CI：有 http 失败则退出码 1
"""

from __future__ import annotations

import argparse
import json
import re
import socket
import ssl
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from typing import Optional

# 候选靶子清单。last_checked 为人工/浏览器实测日期线索；脚本运行时会重新机判 http 层。
# license 为已知许可线索，"unknown" 表示必须人工核实，禁止据此商用或再分发。
TARGETS = [
    {
        "name": "js13k · 13th-floor (WebGL 3D)",
        "url": "https://play.js13kgames.com/13th-floor/",
        "tech_hint": "canvas-webgl",
        "license": "unknown",  # js13k 参赛作品，逐作许可需查其提交页
        "license_note": "js13kgames 参赛作品；CSP 仅允许 self/js13kgames.com 内嵌",
        "vendor_in_repo": False,
        "last_browser_check": "2026-11-25",
    },
    {
        "name": "js13k · 13attle-tanks (Canvas2D)",
        "url": "https://play.js13kgames.com/13attle-tanks/",
        "tech_hint": "canvas-2d",
        "license": "unknown",
        "license_note": "js13kgames 参赛作品；许可需逐作核实",
        "vendor_in_repo": False,
        "last_browser_check": "2026-11-25",
    },
    {
        "name": "js13k · dimension-13 (Canvas)",
        "url": "https://play.js13kgames.com/dimension-13/",
        "tech_hint": "canvas",
        "license": "unknown",
        "license_note": "js13kgames 参赛作品；许可需逐作核实",
        "vendor_in_repo": False,
        "last_browser_check": "2026-11-25",
    },
    {
        "name": "2048 (DOM/键盘通道)",
        "url": "https://gabrielecirulli.github.io/2048/",
        "tech_hint": "dom-tiles",
        "license": "MIT",  # 上游仓库为 MIT
        "license_note": "gabrielecirulli/2048 为 MIT；与现有 DOM 键盘夹具同源",
        "vendor_in_repo": False,
        "last_browser_check": "2026-11-25",
    },
    {
        "name": "HexGL (WebGL 竞速)",
        "url": "https://hexgl.bkcore.com/play/",
        "tech_hint": "canvas-webgl",
        "license": "unknown",  # 历史许可非标准，需核
        "license_note": "历史许可非标准；上次未观测到 frame-ancestors，仍需人工核许可",
        "vendor_in_repo": False,
        "last_browser_check": "2026-11-25",
    },
]

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36 PlayRangerLiveProbe/1.0"
)
TIMEOUT_SECONDS = 12
MAX_BYTES = 600_000  # 只读首包前 600KB 做指纹，不下载整站资源


@dataclass
class ProbeResult:
    name: str
    url: str
    tech_hint: str
    license: str
    license_note: str
    vendor_in_repo: bool
    last_browser_check: str
    layer_http: str = "pending"         # ok / error / blocked
    http_status: Optional[int] = None
    final_url: Optional[str] = None
    error: Optional[str] = None
    elapsed_ms: Optional[int] = None
    layer_fingerprint: str = "pending"   # ok / error / skipped
    canvas_detected: Optional[bool] = None
    webgl_detected: Optional[bool] = None
    dom_tiles_detected: Optional[bool] = None
    frame_ancestors: Optional[list] = field(default_factory=list)
    iframe_embeddable: Optional[bool] = None  # 仅据 CSP 判定；None=未观测到限制(不代表许可)
    # 纯 HTTP 无法判定，恒为 needs_browser，提醒必须真机/真浏览器核验：
    automatable: str = "needs_browser"
    automatable_note: str = "纯 HTTP 无法判定 pointer-lock/登录墙/反自动化，需真实浏览器闭环"


def _fetch(url: str) -> tuple[Optional[int], Optional[str], Optional[str], Optional[int], list]:
    """返回 (status, final_url, body_text, elapsed_ms, header_items)；网络层错误抛异常。"""
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        },
        method="GET",
    )
    ctx = ssl.create_default_context()
    started = datetime.now(timezone.utc)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS, context=ctx) as resp:
            raw = resp.read(MAX_BYTES + 1)
            body = raw[:MAX_BYTES].decode("utf-8", errors="replace")
            elapsed = int((datetime.now(timezone.utc) - started).total_seconds() * 1000)
            return getattr(resp, "status", None), resp.geturl(), body, elapsed, list(resp.headers.items())
    except urllib.error.HTTPError as exc:
        # 4xx/5xx 同样是有效 HTTP 判定（服务器在，只是拒绝）
        elapsed = int((datetime.now(timezone.utc) - started).total_seconds() * 1000)
        return exc.code, exc.geturl(), None, elapsed, (list(exc.headers.items()) if exc.headers else [])


def _parse_frame_ancestors(headers_items: list[tuple[str, str]], html: str) -> tuple[list[str], Optional[bool]]:
    """从 CSP 头与 <meta http-equiv> 解析 frame-ancestors；返回 (来源列表, 是否可被任意站内嵌)。"""
    csp_blobs: list[str] = []
    for k, v in headers_items:
        if k.lower() == "content-security-policy":
            csp_blobs.append(v)
    # 少数站点用 meta 下发 CSP
    for m in re.finditer(r'(?is)<meta[^>]+http-equiv=["\']?content-security-policy["\']?[^>]*content=["\']([^"\']+)', html or ""):
        csp_blobs.append(m.group(1))

    ancestors: list[str] = []
    saw_directive = False
    for blob in csp_blobs:
        for part in blob.split(";"):
            part = part.strip()
            if part.lower().startswith("frame-ancestors"):
                saw_directive = True
                tokens = part.split()[1:]
                ancestors.extend(t.strip().strip("'\"") for t in tokens if t.strip())
    if not saw_directive:
        return [], None  # 未观测到限制 ≠ 获得许可
    # 'none' 或白名单不含通配，则默认不可被任意第三方内嵌
    if "none" in [a.lower() for a in ancestors]:
        return ancestors, False
    return ancestors, ("*" in ancestors)


def _fingerprint(body: str) -> dict:
    low = (body or "").lower()
    canvas = ("<canvas" in low) or ("getcontext(" in low) or ("createelement('canvas'" in low)
    webgl = ("webgl" in low) or ("getcontext('webgl" in low) or ("getcontext(\"webgl" in low) \
        or ("experimental-webgl" in low)
    # 2048 的 DOM 方块容器类名（多个分叉沿用）
    dom_tiles = ('class="tile' in low) or ("tile-container" in low)
    return {
        "canvas_detected": canvas if canvas else None,
        "webgl_detected": webgl if webgl else None,
        "dom_tiles_detected": dom_tiles if dom_tiles else None,
    }


def probe_one(target: dict) -> ProbeResult:
    r = ProbeResult(
        name=target["name"], url=target["url"], tech_hint=target["tech_hint"],
        license=target["license"], license_note=target["license_note"],
        vendor_in_repo=target["vendor_in_repo"], last_browser_check=target["last_browser_check"],
    )
    try:
        status, final_url, body, elapsed, header_items = _fetch(target["url"])
        r.http_status, r.final_url, r.elapsed_ms = status, final_url, elapsed
        if status is not None and 200 <= status < 400:
            r.layer_http = "ok"
        elif status in (401, 403):
            r.layer_http = "blocked"
            r.error = "HTTP %s（被拒，可能是 UA/地域/鉴权）" % status
        else:
            r.layer_http = "error"
            r.error = "HTTP %s" % status

        if body:
            r.layer_fingerprint = "ok"
            fp = _fingerprint(body)
            r.canvas_detected = fp["canvas_detected"]
            r.webgl_detected = fp["webgl_detected"]
            r.dom_tiles_detected = fp["dom_tiles_detected"]
            ancestors, embeddable = _parse_frame_ancestors(header_items, body)
            r.frame_ancestors = ancestors
            r.iframe_embeddable = embeddable
        else:
            r.layer_fingerprint = "skipped"
    except (urllib.error.URLError, socket.timeout, ssl.SSLError, TimeoutError, OSError) as exc:
        r.layer_http = "error"
        r.error = type(exc).__name__ + ": " + str(exc)[:160]
        r.layer_fingerprint = "skipped"
    return r


def to_markdown(results: list[ProbeResult]) -> str:
    lines = [
        "# 公网活体游戏探针报告",
        "",
        "- 生成时间(UTC)：%s" % datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "- 判定层：http + fingerprint 由脚本机判；**automatable 恒为 needs_browser，需真实浏览器闭环**",
        "- iframe_embeddable 仅据 CSP frame-ancestors 判定；未观测到限制不代表获得内嵌/商用许可",
        "- license=unknown 的靶子禁止商用或再分发，须人工逐作核许可",
        "",
        "| 靶子 | HTTP | 状态 | Canvas | WebGL | DOM方块 | CSP frame-ancestors | 可iframe | 可自动化 | 许可 |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]

    def yn(v):
        if v is True:
            return "是"
        if v is False:
            return "否"
        return "—"

    for r in results:
        http = {"ok": "✅可达", "error": "❌失败", "blocked": "⛔被拒"}.get(r.layer_http, r.layer_http)
        ancestors = "、".join(r.frame_ancestors) if r.frame_ancestors else (
            "未观测" if r.iframe_embeddable is None else "none")
        embed = {True: "是(CSP)", False: "否(CSP)", None: "未观测"}.get(r.iframe_embeddable)
        lines.append(
            "| %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |" % (
                r.name, http, r.http_status if r.http_status is not None else "—",
                yn(r.canvas_detected), yn(r.webgl_detected), yn(r.dom_tiles_detected),
                ancestors, embed, "需浏览器", r.license,
            )
        )
    lines.append("")
    lines.append("## 失败 / 待补")
    trouble = [r for r in results if r.layer_http != "ok"]
    if trouble:
        for r in trouble:
            lines.append("- **%s**（%s）：%s" % (r.name, r.url, r.error or "未知错误"))
    else:
        lines.append("- 无 HTTP 层失败。")
    lines.append("")
    lines.append("## 待真实浏览器核验（脚本不臆造）")
    for r in results:
        lines.append("- **%s**：%s；最近人工浏览器检查 %s" %
                     (r.name, r.automatable_note, r.last_browser_check or "无记录"))
    return "\n".join(lines)


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="只读公网活体游戏探针（标准库零依赖）")
    parser.add_argument("--json", dest="json_out", help="把机读结果写入该 JSON 路径")
    parser.add_argument("--strict", action="store_true", help="有 HTTP 层失败则退出码 1")
    args = parser.parse_args(argv)

    socket.setdefaulttimeout(TIMEOUT_SECONDS)
    results = [probe_one(t) for t in TARGETS]

    report = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "layers_judged_by_script": ["http", "fingerprint"],
        "layers_requiring_real_browser": ["automatable"],
        "results": [asdict(r) for r in results],
    }
    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)

    print(to_markdown(results))
    http_failures = [r for r in results if r.layer_http in ("error", "blocked")]
    if args.strict and http_failures:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
