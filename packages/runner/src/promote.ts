import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRepro, reproDigest, reproIdFor, type Repro } from "./repro.ts";

/**
 * 复现固化（T2.1 / D7，2026-11-10）。
 *
 * 存放 `.playraanger-local/`，**故意不放 `runs/`**：`clean` 会清理旧产物，
 * 永久回归用例必须不被它删掉（与本地保护库同一约定）。
 *
 * 幂等来自 D1 的契约：`id` 由场景内容派生，同一份复现再固化一百次也只有一份。
 */

export interface PromotedEntry {
  id: string;
  game: string;
  platform: string;
  steps: number;
  outcome: string;
  ruleIds: string[];
  promotedAt: string;
}

interface Registry {
  version: "1";
  cases: PromotedEntry[];
}

const STORE_DIR = ".playraanger-local";

function registryPath(root: string): string {
  return join(root, STORE_DIR, "repro-registry.json");
}

function casePath(root: string, id: string): string {
  return join(root, STORE_DIR, "repro-cases", id, "repro.json");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readRegistry(root: string): Promise<Registry> {
  if (!await exists(registryPath(root))) return { version: "1", cases: [] };
  const parsed = JSON.parse(await readFile(registryPath(root), "utf8")) as Registry;
  if (!Array.isArray(parsed.cases)) throw new Error("PROMOTED_REGISTRY_INVALID");
  return { version: "1", cases: parsed.cases };
}

async function writeRegistry(root: string, registry: Registry): Promise<void> {
  await mkdir(join(root, STORE_DIR), { recursive: true });
  await writeFile(registryPath(root), JSON.stringify(registry, null, 2));
}

export interface PromoteResult {
  id: string;
  created: boolean;
  directory: string;
  registryCount: number;
  outcome: string;
  steps: number;
}

/** 固化一份记录：内容相同的重复调用返回 `created=false`，不新增、不覆盖。 */
export async function promoteRepro(reproPath: string, root: string): Promise<PromoteResult> {
  const repro = parseRepro(JSON.parse(await readFile(reproPath, "utf8")));
  const registry = await readRegistry(root);
  const existing = registry.cases.find(item => item.id === repro.id);
  if (existing) {
    return {
      id: repro.id, created: false, directory: casePath(root, repro.id),
      registryCount: registry.cases.length, outcome: existing.outcome, steps: existing.steps,
    };
  }
  await mkdir(join(root, STORE_DIR, "repro-cases", repro.id), { recursive: true });
  await writeFile(casePath(root, repro.id), JSON.stringify(repro, null, 2), { flag: "wx" });
  registry.cases.push({
    id: repro.id,
    game: repro.target.game,
    platform: repro.target.platform,
    steps: repro.steps.length,
    outcome: repro.expected.outcome,
    ruleIds: repro.expected.ruleIds,
    promotedAt: new Date().toISOString(),
  });
  await writeRegistry(root, registry);
  return {
    id: repro.id, created: true, directory: casePath(root, repro.id),
    registryCount: registry.cases.length, outcome: repro.expected.outcome, steps: repro.steps.length,
  };
}

export interface PromotedVerification {
  cases: number;
  failures: { id: string; reason: string }[];
  ok: boolean;
}

/**
 * 只读校验（每次 `check` 都跑，不开浏览器）：
 * 文件是否存在、能否解析、id 是否仍与内容摘要一致。
 */
export async function verifyPromoted(root: string): Promise<PromotedVerification> {
  const registry = await readRegistry(root);
  const failures: { id: string; reason: string }[] = [];
  for (const entry of registry.cases) {
    const path = casePath(root, entry.id);
    if (!await exists(path)) {
      failures.push({ id: entry.id, reason: "PROMOTED_FILE_MISSING" });
      continue;
    }
    try {
      const repro = parseRepro(JSON.parse(await readFile(path, "utf8")));
      if (reproIdFor(reproDigest(repro)) !== entry.id) {
        failures.push({ id: entry.id, reason: "PROMOTED_ID_MISMATCH" });
      }
    } catch (error) {
      failures.push({ id: entry.id, reason: String((error as Error).message).split(" ")[0] ?? "PROMOTED_READ_FAILED" });
    }
  }
  return { cases: registry.cases.length, failures, ok: failures.length === 0 };
}

export async function listPromoted(root: string): Promise<PromotedEntry[]> {
  return (await readRegistry(root)).cases;
}
