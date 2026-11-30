/**
 * 人话总结（2026-11-16 可用性修复，11-16b 扩展）。
 *
 * CLI 的 JSON 是给机器和证据用的；终端里再加一段自然语言，用户才知道
 * 该信哪一行、规则被违反成什么样、下一步该打开哪个文件。
 * 这里只做纯函数，方便单测；不要在函数里读文件系统或打印。
 */

/** 已知 ruleId 的中文说明。只做标签，不新增结论；未收录就如实说「未收录」。 */
const ruleGlossary: Record<string, string> = {
  "chest.reward.first": "第一次打开宝箱必须发奖",
  "chest.reward.once": "同一个宝箱第二次打开不应再发奖",
  "chest.opened-marked": "交互后必须把宝箱标记为已开启",
  "chest.target-known": "交互目标必须存在于可见宝箱中",
  "tick.advances": "每个动作必须恰好推进 1 个逻辑步",
  "coins.monotonic": "金币不得减少",
  "move.position-matches-command": "移动事件必须对应一格位移",
  "move.blocked-keeps-position": "受阻时不得移动",
  "move.event-present": "移动命令必须产生 moved 或 blocked 事件",
  "action.position-unchanged": "非移动命令不得改变位置",
  "key.only-at-key-position": "只能在钥匙位置获得钥匙",
  "key.event-present": "获得钥匙必须产生 key 事件",
  "exit.requires-key": "没有钥匙不得通关",
  "exit.only-at-exit": "只能在出口位置通关",
  "exit.event-present": "通关必须产生 exit 事件",
  "transition.rejected.no-mutation": "被拒绝的动作不得改变状态",
};

export function describeRule(ruleId: string): string {
  return ruleGlossary[ruleId] ?? "（未收录的规则，见证据里的 ruleId）";
}

interface EpisodeBase {
  status: string;
  actions: number;
  violations: number;
  /** 断言总数；缺省时只报失败数。 */
  checks?: number;
  violatedRules: string[];
  reproduced: boolean;
}

function headLines(input: EpisodeBase): string[] {
  const lines: string[] = [];
  if (input.status === "DEFECT_CONFIRMED") {
    const rules = input.violatedRules.length > 0 ? input.violatedRules.join("、") : "（规则名缺失）";
    lines.push(`✔ 发现缺陷：${rules}`);
    const total = input.checks === undefined ? "" : `（共 ${input.checks} 条规则检查）`;
    lines.push(`  凭什么算数：${input.violations} 条断言失败${total}；重放同样动作能复现=${input.reproduced}`);
    for (const rule of input.violatedRules) lines.push(`  规则含义：${rule} —— ${describeRule(rule)}`);
  } else {
    lines.push(`✖ 未确认缺陷：status=${input.status}`);
    lines.push("  这不代表游戏没问题——只代表这条规则基线在预算内没有撞到规则违反。");
    lines.push("  先看证据里的「证据 / 未知」两节，别把它读成「通过」。");
  }
  return lines;
}

export interface EpisodeSummaryInput extends EpisodeBase {
  evidencePath: string;
  elapsedMs?: number;
}

export function explainEpisode(input: EpisodeSummaryInput): string[] {
  const lines = headLines(input);
  lines.push(`  证据：${input.evidencePath}`);
  if (input.elapsedMs !== undefined) lines.push(`  耗时：${input.elapsedMs} ms`);
  return lines;
}

export interface DemoSummaryInput extends EpisodeBase {
  repairStatus: string | null;
  casePath: string;
  patchPath: string | null;
  elapsedMs: number;
}

export function explainDemo(input: DemoSummaryInput): string[] {
  const lines = headLines(input);
  lines.push(input.repairStatus
    ? `  修复验证：${input.repairStatus}（隔离目录里跑了同一套验收，没有改你的项目）`
    : "  修复验证：未执行（补丁验证需要可复现的缺陷证据）");
  lines.push(`  证据：${input.casePath}`);
  if (input.patchPath) lines.push(`  补丁：${input.patchPath}`);
  lines.push(`  耗时：${input.elapsedMs} ms`);
  return lines;
}

export interface DeterminismSummaryInput {
  deterministic: boolean;
  artifactIdentical: boolean;
  leakCount: number;
  /** 取内容摘要前 8 位用于展示。 */
  digest: string;
  evidencePath: string;
}

export function explainDeterminism(input: DeterminismSummaryInput): string[] {
  const short = input.digest.slice(0, 8);
  const lines: string[] = [];
  lines.push(input.deterministic
    ? `✔ 可复现：两次运行的内容摘要一致（${short}…）`
    : `✖ 不可复现：两次运行的内容摘要不同（${short}…）——先查时间/随机源/并发`);
  lines.push(input.artifactIdentical
    ? "✔ 证据字节一致：两次写出的证据文件逐字节相同"
    : "✖ 证据字节不一致：带 createdAt 的 0.2 证据包属预期；若是 0.1 包则说明有非确定写入");
  lines.push(input.leakCount === 0
    ? "✔ 无泄漏：证据中没有本机绝对路径、盘符路径或令牌样式字符串"
    : `✖ 疑似泄漏：${input.leakCount} 处，打开报告看 file/pattern 后先清理再分享`);
  lines.push(`  报告：${input.evidencePath}`);
  return lines;
}

export interface TuningSummaryInput {
  gameId: string;
  seed: number;
  rows: number;
  discovered: number;
  /** 每个恢复配置触发的 L1/L2/L3 次数（全部行求和）。 */
  modes: { mode: string; l1: number; l2: number; l3: number }[];
  reportPath: string;
}

export function explainTuning(input: TuningSummaryInput): string[] {
  const lines: string[] = [];
  lines.push(`✔ 矩阵完成：${input.rows} 行（${input.gameId}，seed=${input.seed}）`);
  lines.push(`  发现缺陷：${input.discovered} 行——这是"出现过 DEFECT_CONFIRMED 的行数"，不是缺陷数量`);
  lines.push("  策略是合成策略（synthetic-*），不是 AI；本表不能当作模型效果。");
  for (const mode of input.modes) {
    lines.push(`  ${mode.mode}：L1=${mode.l1} L2=${mode.l2} L3=${mode.l3}`);
  }
  lines.push(`  表：${input.reportPath}`);
  return lines;
}
