import type { AssetLedgerRow, AssetTruthLedger, AssetVerdict } from "./asset-truth.ts";
import { UNVERIFIED_VERDICTS } from "./asset-truth.ts";

/**
 * C8 资产真值报告（2026-11-10）。
 *
 * 报告只陈述可核实的事实与「查不了」，不给审美结论。
 * 每条修法都带 `rootCauseConfirmed: false`——工具不宣称自己确认了根因。
 */

/** §4.7：单次资产体检 ≤ 60s。 */
export const ASSET_CHECK_BUDGET_MS = 60_000;

interface Remedy { rootCause: string; methods: string[] }

const REMEDIES: Readonly<Record<string, Remedy>> = {
  PRIMITIVE_INSTEAD_OF_ART: {
    rootCause: "代码直接画图元，压根没打算用美术（C8 根因 #1，也是市面上没人负责查的那一种）。",
    methods: ["在 preload 注册资产，把图元调用换成 add.image/add.sprite",
      "若这里本就该是图元，由人把 requires 改成 primitive-by-design",
      "把该对象接进失败即响的加载器，让静默回退变成抛错"],
  },
  UNRESOLVED_TEXTURE_KEY: {
    rootCause: "引用了一个从未注册的纹理 key，运行时会静默回退成方块（C8 根因 #4）。",
    methods: ["在 preload 里注册这个 key", "核对 key 的拼写与大小写", "把静默回退改成抛错并记录 objectId"],
  },
  DUPLICATE_TEXTURE_KEY: {
    rootCause: "同一个纹理 key 被注册了多次且路径不同，后注册的静默覆盖先注册的 —— 接到哪张图取决于注册顺序。",
    methods: ["删掉多余的那次注册，只保留生效的那一条",
      "或给不同资产用不同 key，避免相互覆盖",
      "确认最终生效的确实是你要的那张图（覆盖是静默的，不会报错）"],
  },
  MISSING_ASSET_FILE: {
    rootCause: "注册路径指向的文件在磁盘上不存在；运行时 404 后静默回退。",
    methods: ["确认文件是否随资产移动/提交而丢失", "核对大小写与扩展名", "把 404 回退改成抛错"],
  },
  MISSING_FROM_BUILD: {
    rootCause: "源目录里有、构建产物里没有 —— 「编辑器正常、发布方块」的精确位置（C8 根因 #3 的 Web 形态）。",
    methods: ["确认该目录是否在打包白名单内", "核对是否被字符串路径/软引用绕过而没进包", "重跑构建后复测"],
  },
  ASSET_HASH_MISMATCH: {
    rootCause: "资产内容与契约钉死的哈希不符，可能被换成了占位图。",
    methods: ["比对当前文件与契约记录时的版本", "确认是不是被占位图覆盖", "若换图是有意的，由人更新契约 sha256"],
  },
  ASSET_PATH_MISMATCH: {
    rootCause: "实际解析到的资产不是契约钉死的那一个。",
    methods: ["核对 preload 里的路径写法", "确认是不是有同名 key 被后注册的覆盖", "或由人更新契约 assetPath"],
  },
  ANCHOR_NOT_FOUND: {
    rootCause: "契约给的锚点在源码里一次都没命中，工具无法定位这个对象的绘制代码。",
    methods: ["核对 anchors 是否为源码里的字面文本（区分大小写）", "确认 sources 覆盖了真正画这个对象的文件"],
  },
  NO_RENDER_CALL_IN_WINDOW: {
    rootCause: "锚点命中了，但往后若干行内没有任何绘制调用。",
    methods: ["调大 anchorWindowLines", "把 anchor 挪到更靠近绘制调用的那一行"],
  },
  ANCHOR_WINDOW_AMBIGUOUS: {
    rootCause: "锚点窗口里同时有资产引用与图元绘制，可能圈到了隔壁对象。",
    methods: ["把 anchor 换成更贴近绘制的字面文本", "调小 anchorWindowLines"],
  },
  TEXTURE_KEY_NOT_LITERAL: {
    rootCause: "纹理 key 是变量，静态解析不到它指向哪个资产。",
    methods: ["把 key 写成字面量字符串", "或在契约里用 assetPath 钉死预期文件"],
  },
  ASSET_PATH_NOT_LITERAL: {
    rootCause: "注册路径是变量，静态解析不到磁盘文件。",
    methods: ["把路径写成字面量", "或在契约里用 assetPath 钉死"],
  },
  PUBLIC_DIR_UNSET: {
    rootCause: "契约没给 publicDir，无法把服务端路径映射到磁盘文件。",
    methods: ["在契约里加 publicDir（如 public）", "确认服务端路径以 / 开头且不含 .."],
  },
  SOURCE_NOT_FOUND: {
    rootCause: "契约列出的渲染源码文件不存在。",
    methods: ["核对路径是否随重构移动过", "用仓库内相对路径"],
  },
  SOURCE_TOO_LARGE: {
    rootCause: "被扫描的文件超过单文件上限，很可能是打包产物而不是手写源码。",
    methods: ["改指到 src/ 下的源文件", "确认不是 dist/ 里的 bundle"],
  },
  ASSET_DEGRADED: {
    rootCause: "同一契约下，这个对象从基线的已接线退化成占位。",
    methods: ["对比基线台账里该对象的 nearestCall 与 resolvedAsset",
      "检查最近改动是否把 add.image 换成了图元绘制", "把这条退化直接作为回归阻断"],
  },
  ASSET_DECLARED_UNUSED: {
    rootCause: "契约钉了 assetPath，但该对象最终没有解析到这个文件。",
    methods: ["核对 preload/load 里的路径写法", "若该对象本就无美术，把 requires 改成 primitive-by-design"],
  },
  PRIMITIVE_DECLARATION_MISMATCH: {
    rootCause: "契约声明这里就是要图元，实际却接到了真美术；声明与实际不一致。",
    methods: ["若确实要用美术，把 requires 改成 asset", "确认是不是锚点圈错了对象"],
  },
  GROUNDING_UNAVAILABLE: {
    rootCause: "没有把屏幕坐标/引擎对象接地的适配器，「指哪打哪」这条道不可用。",
    methods: ["要按名字验收美术，先让 observe() 为每个可渲染体返回稳定 objectId",
      "要按截图坐标锁定对象，需要接入 T2/T3 引擎适配器",
      "在接地可用前，用 anchors 显式声明绘制区，不要让工具猜"],
  },
  GROUNDING_DECLARED_UNVERIFIABLE: {
    rootCause: "契约声明了工具侧并不具备的接地能力；不能被核实的声明不允许静默通过。",
    methods: ["把对应 grounding 字段改成 false", "或先接入适配器再声明"],
  },
};

/** 每个错误码的修法；表外的码给一句兜底，不假装知道根因。 */
export function assetRemediation(code: string): Remedy {
  const hit = REMEDIES[code];
  if (hit) return { rootCause: hit.rootCause, methods: hit.methods.slice(0, 3) };
  return { rootCause: "未收录的判定码；按台账里的 observed/expected 人工核对。", methods: ["核对台账该行的 sourceRefs"] };
}

const VERDICT_LABEL: Readonly<Record<AssetVerdict, string>> = {
  WIRED: "接线正常",
  WIRED_WITH_PRIMITIVES: "接线正常（窗口内另有图元）",
  PRIMITIVE_INSTEAD_OF_ART: "代码画的方块，不是美术",
  UNRESOLVED_TEXTURE_KEY: "纹理 key 未注册 → 静默回退",
  MISSING_ASSET_FILE: "资产文件不存在",
  MISSING_FROM_BUILD: "源里有、构建产物里没有",
  ASSET_HASH_MISMATCH: "内容与契约哈希不符",
  ASSET_PATH_MISMATCH: "解析到的不是契约钉死的那个",
  ANCHOR_NOT_FOUND: "锚点没命中，无法验证",
  RENDER_CALL_NOT_FOUND: "窗口内没有绘制调用，无法验证",
  EXISTENCE_UNVERIFIED: "代码级接线成立，文件存在性未验证",
  PRIMITIVE_BY_DESIGN: "已声明：这里就是要图元",
  TEXT_ONLY_OK: "只出文字，符合契约",
  OPTIONAL_ABSENT: "可选资产，实际没有",
  OPTIONAL_PRESENT: "可选资产，实际有",
};

export function verdictLabel(verdict: AssetVerdict): string {
  return VERDICT_LABEL[verdict];
}

function rowMark(row: AssetLedgerRow): string {
  if (row.contractViolated) return "FAIL";
  if (UNVERIFIED_VERDICTS.includes(row.verdict)) return "UNVERIFIED";
  return "PASS";
}

export function assetMarkdown(ledger: AssetTruthLedger): string {
  const lines: string[] = [];
  const { summary } = ledger;
  lines.push(`# 资产真值台账 · ${ledger.targetId}`);
  lines.push("");
  lines.push(`- 目标类型：${ledger.targetKind}　引擎道：${ledger.engine}　生成：${ledger.createdAt}`);
  lines.push(`- 契约哈希：${ledger.contractSha256}`);
  lines.push(`- 结论：**${summary.contractViolations} 个契约违反（一律 FAIL，不降级为 WARN）**，` +
    `接线正常 ${summary.wired}，判定不了 ${summary.unverified}，已声明图元 ${summary.declaredPrimitive}；共 ${summary.objects} 个对象。`);
  lines.push(`- 台账状态：${ledger.status}`);
  const withinBudget = ledger.elapsedMs <= ASSET_CHECK_BUDGET_MS;
  lines.push(`- 耗时：${ledger.elapsedMs}ms（判据 ≤ ${ASSET_CHECK_BUDGET_MS}ms：${withinBudget ? "符合" : "超预算"}）`);
  lines.push("- 判定口径：契约由人写、工具只执行。工具不裁决美术风格；写了 primitive-by-design，门就是绿的。");
  lines.push("");

  lines.push("## 台账");
  lines.push("");
  lines.push("| 判定 | objectId | 契约要求 | 实际 | 解析到的资产 | sha256 | 进包 | 绘制位置 |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const row of ledger.rows) {
    const asset = row.resolvedAsset;
    lines.push(`| ${rowMark(row)} | \`${row.objectId}\` | ${row.requires}${row.kind ? `/${row.kind}` : ""} | ` +
      `${verdictLabel(row.verdict)} | ${asset ? `\`${asset.diskPath}\`（${asset.bytes}B）` : "无"} | ` +
      `${asset ? `\`${asset.sha256.slice(0, 12)}…\`` : "—"} | ` +
      `${asset?.inBuild === true ? "有" : asset?.inBuild === false ? "**没有**" : "未核对"} | ` +
      `${row.nearestCall ? `\`${row.nearestCall.file}:${row.nearestCall.line}\` ${row.nearestCall.call}()` : "—"} |`);
  }
  lines.push("");
  lines.push(`> 读法：FAIL 是「声明与实际接线不一致」，UNVERIFIED 是「工具查不了、也没证据说它坏」，两者不能混读。`);
  lines.push("");

  const failures = ledger.rows.filter(row => row.contractViolated || UNVERIFIED_VERDICTS.includes(row.verdict));
  if (failures.length > 0) {
    lines.push("## 逐对象结论");
    lines.push("");
    for (const row of failures) {
      lines.push(`### ${row.objectId} — ${row.verdict}（${rowMark(row)}）`);
      lines.push("");
      lines.push(`- 契约：requires=${row.requires}${row.kind ? `，kind=${row.kind}` : ""}`);
      if (row.anchorHits.length > 0) {
        lines.push(`- 锚点命中：${row.anchorHits.slice(0, 6).map(hit => `\`${hit.file}:${hit.line}\` ← "${hit.anchor}"`).join("；")}`);
      }
      if (row.nearestCall) {
        lines.push(`- 最近一次绘制：\`${row.nearestCall.file}:${row.nearestCall.line}\` → ${row.nearestCall.lane} \`${row.nearestCall.call}()\`` +
          (row.nearestCall.textureKey ? `，key="${row.nearestCall.textureKey}"` : ""));
      }
      lines.push(`- 窗口内调用：资产引用 ${row.windowAssetCalls} 次，图元绘制 ${row.windowPrimitiveCalls} 次`);
      if (row.resolvedAsset) {
        lines.push(`- 解析到的资产：\`${row.resolvedAsset.diskPath}\`（${row.resolvedAsset.bytes} 字节，sha256 \`${row.resolvedAsset.sha256}\`，注册于 \`${row.resolvedAsset.registeredBy ?? "?"}\`，进包：${row.resolvedAsset.inBuild === null ? "未核对" : row.resolvedAsset.inBuild ? "有" : "没有"}）`);
      } else {
        lines.push("- 解析到的资产：无");
      }
      lines.push(`- 结论：${row.conclusion}`);
      if (row.methods.length > 0) {
        lines.push("- 最小修法：");
        for (const method of row.methods) lines.push(`  - ${method}`);
      }
      lines.push("");
    }
  }

  lines.push("## 接地（指哪打哪）");
  lines.push("");
  const grounded = ledger.grounding.nameLevel.filter(item => item.grounded);
  lines.push(`- T1 名字接地：${grounded.length}/${ledger.grounding.nameLevel.length}` +
    `（覆盖率 ${(ledger.grounding.nameLevelCoverage * 100).toFixed(0)}%）` +
    (grounded.length > 0 ? ` — ${grounded.slice(0, 10).map(item => `\`${item.objectId}\``).join(", ")}` : ""));
  const ungrounded = ledger.grounding.nameLevel.filter(item => !item.grounded);
  if (ungrounded.length > 0) {
    lines.push(`- 未接地对象：${ungrounded.slice(0, 15).map(item => `\`${item.objectId}\``).join(", ")}${ungrounded.length > 15 ? " …" : ""}`);
  }
  lines.push(`- T2 屏幕接地：不可用（契约声明 ${ledger.grounding.screenLevel.declared}）— ${ledger.grounding.screenLevel.reason}`);
  lines.push(`- T3 引擎接地：不可用（契约声明 ${ledger.grounding.engineLevel.declared}）— ${ledger.grounding.engineLevel.reason}`);
  lines.push(`- **GROUNDING_UNAVAILABLE**：接地道已停止（halted=${ledger.grounding.halted}）。工具不会从截图像素猜对象。`);
  lines.push("- 判据：精确指向 ≥95% 只在有 T3 引擎接地的项目上要求；没有 T3 就没有真正的「指哪打哪」。");
  lines.push("");

  if (ledger.findings.length > 0) {
    lines.push("## 异常条目");
    lines.push("");
    lines.push(`共 ${ledger.findings.length} 条，其中 high ${ledger.summary.high} 条。`);
    lines.push("");
    for (const finding of ledger.findings) {
      lines.push(`### ${finding.code} · ${finding.severity} · ${finding.objectId}`);
      lines.push("");
      lines.push(`- 位置：\`${finding.location}\``);
      lines.push(`- 观测：${finding.observed}`);
      lines.push(`- 预期：${finding.expected}`);
      lines.push(`- 根因（未确认，rootCauseConfirmed=false）：${assetRemediation(finding.code).rootCause}`);
      lines.push("- 修法：");
      for (const method of finding.methods) lines.push(`  - ${method}`);
      lines.push(`- 指纹：\`${finding.fingerprint.slice(0, 16)}…\``);
      lines.push("");
    }
  }

  if (ledger.comparison) {
    lines.push("## 与基线对照");
    lines.push("");
    if (!ledger.comparison.comparable) {
      lines.push(`- 不可对照：${ledger.comparison.reason}`);
    } else {
      lines.push(`- 退化（已接线 → 占位）：${ledger.comparison.degraded.length} 个` +
        (ledger.comparison.degraded.length > 0
          ? ` — ${ledger.comparison.degraded.map(item => `\`${item.objectId}\` ${item.from}→${item.to}`).join("；")}` : ""));
      lines.push(`- 改善：${ledger.comparison.improved.length} 个` +
        (ledger.comparison.improved.length > 0
          ? ` — ${ledger.comparison.improved.map(item => `\`${item.objectId}\` ${item.from}→${item.to}`).join("；")}` : ""));
      lines.push(`- 新增对象：${ledger.comparison.added.length}；移除对象：${ledger.comparison.removed.length}`);
    }
    lines.push("");
  }

  lines.push("## 边界");
  lines.push("");
  lines.push("- 只扫描契约里显式列出的 sources；不递归扫全项目，不读取 `.env`、凭据或二进制资产内容（只算哈希与字节数）。");
  lines.push("- 全部判定为静态确定性检查，未调用任何模型；「这里是方块」是代码事实，不是审美意见。");
  lines.push("- 引擎道当前实现 phaser / pixi / dom / generic；Unity `.meta`-GUID、Unreal Redirector/cook、Godot `.import`-`uid://` 尚未实现，不假装覆盖。");
  lines.push("- 台账跨构建可 diff，但契约哈希不同即判为不可对照：判定标准变了，两次不是同一个验收。");
  lines.push("");
  return lines.join("\n");
}

/** 给人看的一行摘要，CLI 非 --json 时先打这句。 */
export function assetSummaryLine(ledger: AssetTruthLedger): string {
  const { summary } = ledger;
  return `${ledger.targetId}：${summary.objects} 个对象，契约违反 ${summary.contractViolations}（FAIL），` +
    `接线正常 ${summary.wired}，判定不了 ${summary.unverified}，已声明图元 ${summary.declaredPrimitive}；` +
    `异常 ${summary.findings} 条（high ${summary.high}）；接地不可用（GROUNDING_UNAVAILABLE）；耗时 ${ledger.elapsedMs}ms。`;
}
