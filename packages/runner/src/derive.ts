import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TimelineEvent } from "./ingest.ts";
import { runsRoot } from "./paths.ts";

/**
 * 信号 → 候选断言 / 候选动作（T2.1 / D9，2026-11-10）。
 *
 * 三条纪律：
 * 1) error 事件 → **blocking** 断言；warn 事件 → **advisory** 提示（不误判成阻断）。
 * 2) 断言必须机器可消费（`expression`），不是一句"有个 404"。
 * 3) 未知事件一律落到 `custom` + advisory，**不猜规则、不猜根因**。
 */

export interface AssertionCandidate {
  ruleId: string;
  severity: "blocking" | "advisory";
  title: string;
  /** 让 Guard 直接消费的表达式：某类事件在运行中的出现次数上限。 */
  expression: { kind: "count_lte"; eventId: string; max: number };
  evidence: { seq: number; id: string; repeat: number }[];
  action: { kind: string; note: string };
}

interface RuleSpec {
  ruleId: string;
  title: string;
  kind: string;
  note: string;
  blocking: boolean;
}

const RULES: Record<string, RuleSpec> = {
  "resource.http-error": {
    ruleId: "webgl.no_http_errors",
    title: "本次运行不得出现 4xx/5xx 资源响应",
    kind: "add-or-remove-resource",
    note: "按证据里的路径补齐该资源，或从发布清单移除；路径已脱敏，需回到原始构建核对。",
    blocking: true,
  },
  "audio.not-loaded": {
    ruleId: "audio.no_unloaded_clips",
    title: "不得在 clip 未加载完成时取长度/播放",
    kind: "await-clip-load",
    note: "播放前先确认 clip 已加载；若该 clip 根本不存在，应先在导入清单里注册而不是静默跳过。",
    blocking: true,
  },
  "shader.unsupported": {
    ruleId: "render.no_unsupported_shaders",
    title: "不得出现当前 GPU 不支持的 shader",
    kind: "add-fallback-subshader",
    note: "为该 GPU 提供 fallback subshader，或在构建期剔除该调试 shader（Hidden/Universal 调试类）。",
    blocking: true,
  },
  "shader.error": {
    ruleId: "render.no_shader_errors",
    title: "不得出现 shader 编译错误",
    kind: "fix-shader-compile",
    note: "先看编译错误本身；不要用「能跑就不算错」放过，错误渲染与黑屏同源。",
    blocking: true,
  },
  "webgl.invalid-enum": {
    ruleId: "webgl.no_invalid_enums",
    title: "不得出现 WebGL INVALID_ENUM 调用",
    kind: "fix-webgl-call",
    note: "核对 internalformat / getParameter 参数是否属于 WebGL2 支持集；重复次数只代表调用频次。",
    blocking: false,
  },
  "console.error": {
    ruleId: "runtime.no_console_errors",
    title: "运行期不得产生未归类的 console.error",
    kind: "review-console-error",
    note: "该事件未被结构化标记表识别，需要人工读摘要后归类；不自动推断根因。",
    blocking: true,
  },
  "console.warning": {
    ruleId: "runtime.review_warnings",
    title: "复核未归类的 console 警告",
    kind: "review-warning",
    note: "先确认是否为已知良性噪声；只有能解释时才允许放行。",
    blocking: false,
  },
  "regex.fail": {
    ruleId: "regex.no_unexpected_fail",
    title: "不得在非诱饵路径上触发校验失败",
    kind: "inspect-regex-path",
    note: "若该步是刻意验证诱饵则属于预期；否则检查 token 顺序与判定条件。",
    blocking: false,
  },
};

const FALLBACK: RuleSpec = {
  ruleId: "custom.review_event",
  title: "复核该异常事件",
  kind: "review-event",
  note: "规则表未收录该事件 id；只生成提示，不推断原因。",
  blocking: false,
};

export function candidatesFromTimeline(timeline: readonly TimelineEvent[]): AssertionCandidate[] {
  const byId = new Map<string, TimelineEvent[]>();
  for (const event of timeline) {
    const list = byId.get(event.id) ?? [];
    list.push(event);
    byId.set(event.id, list);
  }
  const candidates: AssertionCandidate[] = [];
  for (const [id, events] of byId) {
    const severity = events.some(item => item.severity === "error") ? "error"
      : events.some(item => item.severity === "warn") ? "warn" : "info";
    if (severity === "info") continue;
    const spec = RULES[id] ?? FALLBACK;
    candidates.push({
      ruleId: spec.ruleId,
      severity: spec.blocking && severity === "error" ? "blocking" : "advisory",
      title: spec.title,
      expression: { kind: "count_lte", eventId: id, max: spec.blocking && severity === "error" ? 0 : Number.MAX_SAFE_INTEGER },
      evidence: events.map(event => ({ seq: event.seq, id: event.id, repeat: event.repeat })),
      action: { kind: spec.kind, note: spec.note },
    });
  }
  return candidates;
}

export interface DeriveResult {
  directory: string;
  total: number;
  blocking: number;
  advisory: number;
  ruleIds: string[];
}

export async function runDerive(signalPath: string, root: string, runsDir?: string): Promise<DeriveResult> {
  const parsed = JSON.parse(await readFile(signalPath, "utf8")) as { timeline?: TimelineEvent[] };
  if (!Array.isArray(parsed.timeline)) throw new Error("SIGNAL_TIMELINE_MISSING");
  const candidates = candidatesFromTimeline(parsed.timeline);
  const blocking = candidates.filter(item => item.severity === "blocking");
  const advisory = candidates.filter(item => item.severity === "advisory");

  const directory = join(runsRoot(root, runsDir), `derive-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "candidates.json"), JSON.stringify(candidates, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Derive",
    "",
    `- 候选断言: **${candidates.length}**（blocking ${blocking.length} / advisory ${advisory.length}）`,
    "",
    "| 事件 | 规则 | 级别 | 上限 | 建议动作 |",
    "|---|---|---|---|---|",
    ...candidates.map(item => `| ${item.expression.eventId} | ${item.ruleId} | ${item.severity} | ${item.expression.max} | ${item.action.kind} |`),
    "",
    "## 口径",
    "",
    "- error 事件 → blocking（max=0）；warn 事件 → advisory（不阻断）。",
    "- 未收录的事件 id 落到 `custom.review_event` + advisory，**不猜原因**。",
    "- 动作是**提示**，不会修改游戏；每个候选都带证据序号，可回查 `signal.json`。",
  ].join("\n"));

  return {
    directory,
    total: candidates.length,
    blocking: blocking.length,
    advisory: advisory.length,
    ruleIds: candidates.map(item => item.ruleId),
  };
}
