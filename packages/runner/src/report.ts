import type { EpisodeResult } from "../../protocol/src/index.ts";

const baseLimitations = [
  "duplicate-reward 为公开披露的预置缺陷，不是在生产游戏中自然发现。",
  "规则基线不是 AI；本地/远程模型调用以 provider 字段为准。",
  "当前为离散回合模型，未验证物理、网络或原生游戏。",
  "修复演示使用受限安全模板；不支持执行任意模型生成代码。",
  "本报告由证据包自身生成；哈希证明文件未被改动，不证明日志内容真实。",
];

const unknowns = [
  "物理、网络、原生输入与帧时序未验证。",
  "视觉、美术风格与手感未验证。",
  "未使用真实模型 / VLM：本报告不含其效果结论。",
  "未做跨机器复跑：确定性结论仅在同一构建、同一 Node 版本下成立。",
];

export function summarize(result: EpisodeResult) {
  const checks = result.steps.flatMap(step => step.assertions);
  const failed = checks.filter(check => !check.passed);
  return {
    status: result.status,
    provider: result.provider,
    actions: result.steps.length,
    accepted: result.steps.filter(step => step.transition.accepted).length,
    checks: checks.length,
    violations: failed.length,
    violatedRules: [...new Set(failed.map(check => check.ruleId))],
    modelCalls: result.modelCalls,
    rng: result.initial.rng,
    limitations: baseLimitations,
    unknowns: result.provider.mode === "local-model" || result.provider.mode === "remote-model"
      ? unknowns.map(item => item.startsWith("未使用真实模型")
        ? "本次尝试了配置模型，成功与否以状态及调用记录为准；未做 VLM 或模型增益对照。" : item)
      : unknowns,
  };
}

/**
 * 报告分节（2026-11-14）：结论 / 证据 / 限制 / 未知。
 * 只写能从 episode 里读出来的事实；文件清单用相对名，避免把本机绝对路径写进证据。
 */
export function reportMarkdown(result: EpisodeResult): string {
  const summary = summarize(result);
  const rules = summary.violatedRules.length > 0
    ? summary.violatedRules.map(rule => `\`${rule}\``).join("、") : "无";
  return [
    "# PlayRanger 测试报告", "",
    "## 结论", "",
    `- 状态：**${summary.status}**`,
    `- 违规规则：${rules}`,
    `- 执行源：${summary.provider.mode} / ${summary.provider.model}`,
    "",
    "## 证据", "",
    "| 项 | 值 |",
    "|---|---|",
    `| 动作 | ${summary.actions}（接受 ${summary.accepted}） |`,
    `| 断言 | ${summary.checks} |`,
    `| 违规 | ${summary.violations} |`,
    `| 模型调用 | ${summary.modelCalls} |`,
    `| 随机性 | ${summary.rng.kind}；种子 ${summary.rng.seed === null ? "null（不适用）" : summary.rng.seed} |`,
    "",
    "文件：`initial_state.json`、`rng.json`、`actions.jsonl`、`result.json`、`manifest.json`；",
    "0.2 起另含 `build_info.json`。",
    "", "## 实际测试过程（结构化状态，不是视觉观察）", "",
    `初始位置：(${result.initial.state.player.x}, ${result.initial.state.player.y})；初始金币：${result.initial.state.coins}；宝箱数量：${result.initial.state.chests.length}。`,
    ...result.steps.map((step, index) =>
      `${index + 1}. ${step.action.command}${step.action.targetId ? ` / ${step.action.targetId}` : ""}：`
      + `位置 (${step.before.player.x},${step.before.player.y}) → (${step.after.player.x},${step.after.player.y})；`
      + `金币 ${step.before.coins} → ${step.after.coins}；接受 ${step.transition.accepted}；`
      + `事件 ${step.transition.events.map(event => event.type).join("、") || "无"}。`),
    ...(result.steps.length ? [] : ["本次没有已提交步骤，不代表测试通过。"]),
    "", "## 问题定位与修复边界", "",
    ...result.steps.flatMap((step, index) => step.assertions.filter(check => !check.passed).map(check =>
      `- 第 ${index + 1} 步 / ${step.action.actionId} / ${check.ruleId}：预期 ${check.expected}，实际 ${check.actual}。${check.message}`)),
    ...(summary.violatedRules.includes("chest.reward.once") ? [
      "候选改法 A：检查重复领取的幂等守卫，仅调整奖励结算组件；不改角色、地图和关卡。",
      "候选改法 B：检查交互入口是否重复派发，并验证下游结算仍有幂等保护；范围可能涉及入口与结算两个组件。",
      "对公开夹具优先验证 A；真实项目仍需源码定位，不能仅凭轨迹认定根因。本报告未执行修改，实际文件和行数未知。",
      "验收至少包括首次领取、重复领取、不同宝箱和原完整路径；隔离补丁通过后仍需人工审批。",
    ] : ["未生成自动修复：没有已验证的适用配方，或未发现上述规则违例；不能据此认定项目无缺陷。"]),
    "",
    "## 限制", "",
    ...summary.limitations.map(item => `- ${item}`),
    "",
    "## 未知（未验证）", "",
    ...summary.unknowns.map(item => `- ${item}`),
    "",
    "## 完整动作", "",
    "```json",
    JSON.stringify(result.steps.map(step => step.action), null, 2),
    "```",
    "",
  ].join("\n");
}
