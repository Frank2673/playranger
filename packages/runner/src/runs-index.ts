import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { runsRoot as resolveRunsRoot } from "./paths.ts";

export type RunKind =
  | "case" | "campaign" | "repair" | "tuning" | "determinism" | "l6" | "journal" | "eval" | "reflect" | "other";

export interface RunEntry {
  /** 目录名，例如 `case-3b9d...`。 */
  name: string;
  /** 绝对路径（只用于终端输出，不写进证据）。 */
  path: string;
  kind: RunKind;
  mtimeMs: number;
  status: string | null;
  actions: number | null;
  /** 一行补充信息（不同 kind 含义不同）。 */
  detail: string | null;
}

const kinds: RunKind[] = ["case", "campaign", "repair", "tuning", "determinism", "l6", "journal", "eval", "reflect"];

function kindOf(name: string): RunKind {
  const prefix = name.split("-")[0] ?? "";
  return (kinds as string[]).includes(prefix) ? prefix as RunKind : "other";
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function describe(directory: string, kind: RunKind): Promise<Pick<RunEntry, "status" | "actions" | "detail">> {
  if (kind === "case" || kind === "campaign" || kind === "eval") {
    const resultPath = kind === "campaign"
      ? join(directory, "episode-1", "result.json") : join(directory, "result.json");
    const result = await readJson<{ status?: string; steps?: unknown[] }>(resultPath);
    if (!result) return { status: null, actions: null, detail: null };
    return {
      status: result.status ?? null,
      actions: Array.isArray(result.steps) ? result.steps.length : null,
      detail: null,
    };
  }
  if (kind === "repair") {
    const verification = await readJson<{
      status?: string; acceptancePassed?: boolean; patchedReplayVerified?: boolean;
    }>(join(directory, "verification.json"));
    if (!verification) return { status: null, actions: null, detail: null };
    return {
      status: verification.status ?? null, actions: null,
      detail: `acceptance=${verification.acceptancePassed ?? false} replay=${verification.patchedReplayVerified ?? false}`,
    };
  }
  if (kind === "tuning") {
    const matrix = await readJson<{ rows?: { discovered?: boolean }[] }>(join(directory, "matrix.json"));
    if (!matrix?.rows) return { status: null, actions: null, detail: null };
    return {
      status: "TUNING_MATRIX", actions: matrix.rows.length,
      detail: `discovered=${matrix.rows.filter(row => row.discovered).length}`,
    };
  }
  if (kind === "determinism") {
    const report = await readJson<{ deterministic?: boolean; artifactIdentical?: boolean; leaks?: unknown[] }>(
      join(directory, "report.json"));
    if (!report) return { status: null, actions: null, detail: null };
    return {
      status: report.deterministic ? "DETERMINISTIC" : "NON_DETERMINISTIC", actions: null,
      detail: `bytes=${report.artifactIdentical ?? false} leaks=${report.leaks?.length ?? 0}`,
    };
  }
  if (kind === "l6") {
    const artifact = await readJson<{ success?: boolean; trap?: boolean }>(join(directory, "artifact.json"));
    if (!artifact) return { status: null, actions: null, detail: null };
    return {
      status: artifact.success ? "L6_PASS" : "L6_FAIL", actions: null,
      detail: `trap=${artifact.trap ?? false}`,
    };
  }
  if (kind === "reflect") {
    const reflection = await readJson<{
      verdict?: string; actions?: number; violations?: number; clusters?: unknown[];
      regression?: { new?: unknown[]; resolved?: unknown[]; persistent?: unknown[] } | null;
    }>(join(directory, "reflect.json"));
    if (!reflection) return { status: null, actions: null, detail: null };
    const reg = reflection.regression;
    const regPart = reg
      ? ` reg=new${reg.new?.length ?? 0}/fix${reg.resolved?.length ?? 0}/stay${reg.persistent?.length ?? 0}` : "";
    return {
      status: reflection.verdict ?? null,
      actions: typeof reflection.actions === "number" ? reflection.actions : null,
      detail: `clusters=${reflection.clusters?.length ?? 0} violations=${reflection.violations ?? 0}${regPart}`,
    };
  }
  return { status: null, actions: null, detail: null };
}

/** 列出 runs/ 下的产物目录（按修改时间倒序）。读不到 JSON 时降级为 null 字段，不抛错。 */
export async function listRuns(root: string, limit = 20, runsDir?: string): Promise<RunEntry[]> {
  const runsRoot = resolveRunsRoot(root, runsDir);
  let names: string[];
  try {
    names = await readdir(runsRoot);
  } catch {
    return [];
  }
  const entries: RunEntry[] = [];
  for (const name of names) {
    const path = join(runsRoot, name);
    let info;
    try {
      info = await stat(path);
    } catch {
      continue;
    }
    if (!info.isDirectory()) continue;
    const kind = kindOf(name);
    entries.push({ name, path, kind, mtimeMs: info.mtimeMs, ...(await describe(path, kind)) });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return entries.slice(0, Math.max(1, limit));
}
