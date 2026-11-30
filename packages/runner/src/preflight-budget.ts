import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod";
import { runsRoot } from "./paths.ts";

/**
 * 包体增量预测（T2.2 / D13，2026-11-10）。
 *
 * 只做一件事：**在导入前**估算一批资产会把包撑大多少，并按预算判红。
 * 不做：读真实导入设置、替代构建后的 PKG_BUDGET 实测。
 *
 * 校准依据（历史实测，RegexRealm 2026-10-28）：4 张 2048² PBR 未压贴图
 * 让 WebGL data 从 12.6MB 涨到 21.1MB（+8.5MB）；本模型对同类输入预测 8.0MiB，
 * 误差 +5.9%（偏保守），偏差来源是导入器附加数据与平台覆盖。
 */

export const BYTES_PER_PIXEL: Readonly<Record<string, number>> = {
  rgba32: 4,
  rgb24: 3,
  rg16: 4,
  r8: 1,
  rgb565: 2,
  rgba4444: 2,
  bc1: 0.5,
  bc3: 1,
  bc4: 0.5,
  bc5: 1,
  bc6h: 1,
  bc7: 1,
  astc_4x4: 1,
  astc_6x6: 0.44,
  astc_8x8: 0.25,
};

export const MIP_FACTOR = 4 / 3;

export const TextureItemSchema = z.object({
  kind: z.literal("texture"),
  name: z.string().min(1).max(80),
  width: z.number().int().min(1).max(16384),
  height: z.number().int().min(1).max(16384),
  format: z.string().min(1).max(20),
  mipmaps: z.boolean().default(false),
}).strict();

export const MeshItemSchema = z.object({
  kind: z.literal("mesh"),
  name: z.string().min(1).max(80),
  vertices: z.number().int().min(0).max(5_000_000),
  attributesBytes: z.number().int().min(1).max(256).default(32),
  indices: z.number().int().min(0).max(20_000_000).default(0),
  indexBytes: z.number().int().min(1).max(8).default(4),
}).strict();

export const BudgetPlanSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().min(1).max(80),
  /** 预算上限（MiB）。给 null 表示只报告不判红。 */
  budgetMb: z.number().positive().max(4096).nullable().default(null),
  items: z.array(z.union([TextureItemSchema, MeshItemSchema])).max(2000),
}).strict();

export type BudgetPlan = z.infer<typeof BudgetPlanSchema>;
export type BudgetItem = z.infer<typeof BudgetPlanSchema>["items"][number];

export interface ItemPrediction {
  name: string;
  kind: "texture" | "mesh";
  bytes: number;
  mib: number;
  detail: string;
}

export interface BudgetReport {
  targetId: string;
  budgetMb: number | null;
  totalBytes: number;
  totalMib: number;
  overBudget: boolean;
  items: ItemPrediction[];
}

export function predictItem(item: BudgetItem): ItemPrediction {
  if (item.kind === "texture") {
    const bpp = BYTES_PER_PIXEL[item.format.toLowerCase()];
    if (bpp === undefined) throw new Error(`BUDGET_FORMAT_UNKNOWN ${item.format}`);
    const base = item.width * item.height * bpp;
    const bytes = Math.ceil(base * (item.mipmaps ? MIP_FACTOR : 1));
    return {
      name: item.name, kind: "texture", bytes, mib: Math.round((bytes / 1048576) * 100) / 100,
      detail: `${item.width}×${item.height} ${item.format}${item.mipmaps ? " +mips" : ""}`,
    };
  }
  const bytes = item.vertices * item.attributesBytes + item.indices * item.indexBytes;
  return {
    name: item.name, kind: "mesh", bytes, mib: Math.round((bytes / 1048576) * 100) / 100,
    detail: `${item.vertices} verts × ${item.attributesBytes}B + ${item.indices} idx × ${item.indexBytes}B`,
  };
}

export function evaluateBudget(plan: BudgetPlan): BudgetReport {
  const items = plan.items.map(predictItem);
  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  const totalMib = Math.round((totalBytes / 1048576) * 100) / 100;
  return {
    targetId: plan.targetId,
    budgetMb: plan.budgetMb,
    totalBytes,
    totalMib,
    overBudget: plan.budgetMb === null ? false : totalMib > plan.budgetMb,
    items,
  };
}

export interface BudgetRunResult {
  directory: string;
  report: BudgetReport;
  overBudget: boolean;
}

export async function runPreflightBudget(
  planPath: string, root: string, runsDir?: string,
): Promise<BudgetRunResult> {
  const raw = JSON.parse(await readFile(planPath, "utf8"));
  const plan = BudgetPlanSchema.parse(raw);
  if (plan.items.length === 0) throw new Error("BUDGET_PLAN_EMPTY");
  const report = evaluateBudget(plan);

  const directory = join(runsRoot(root, runsDir), `preflight-budget-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "budget.json"), JSON.stringify(report, null, 2));
  await writeFile(join(directory, "report.md"), [
    "# Preflight budget（包体增量预测）",
    "",
    `- 目标：${report.targetId}`,
    `- 预算：${report.budgetMb === null ? "未设（只报告）" : `${report.budgetMb} MiB`}`,
    `- 预测总量：**${report.totalMib} MiB**（${report.totalBytes} 字节）`,
    `- 结论：**${report.overBudget ? "FAIL 超预算" : "PASS"}**`,
    "",
    "| 资产 | 类型 | 明细 | MiB | 占比 |",
    "|---|---|---|---|---|",
    ...report.items.map(item => `| ${item.name} | ${item.kind} | ${item.detail} | ${item.mib} | ${report.totalMib === 0 ? "-" : `${Math.round((item.mib / report.totalMib) * 100)}%`} |`),
    "",
    "## 口径与校准",
    "",
    "- 贴图字节 = 宽 × 高 × 每像素字节 × （开 mip 时 ×4/3）；压缩格式按 GPU 块大小估算。",
    "- 模型字节 = 顶点数 × 每顶点字节 + 索引数 × 索引字节（默认 32B / 4B）。",
    "- **这是导入前预测，不是构建实测**；最终以构建日志的 `PKG_BUDGET_RESULT` 为准。",
    "- 历史校准：4 张 2048² BC1（无 mip）= 预测 8.0 MiB，当时实测 data 增量 +8.5MB（误差 +5.9%，偏保守）。",
  ].join("\n"));

  return { directory, report, overBudget: report.overBudget };
}
