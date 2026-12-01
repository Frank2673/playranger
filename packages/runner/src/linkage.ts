import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { readArtifact, sha256 } from "./artifact.ts";
import { readJsonBounded, readRequestRecord } from "./session-persistence.ts";

/**
 * 新多轮会话证据的独立关联视图（保持分区，零侵入）。
 *
 * 只读推导：不修改 session-service.ts / recorder.ts / episode.ts，不改 KINDS / funnelCard，
 * 不产生任何漏斗数字。所有字段从 runs/ 既有产物推导；读不到身份一律 null，不回填伪身份。
 *
 * 两张重放协议严格分开、绝不相加：
 *  - gridReplay：completion.json 的 replay { reproduced, divergenceIndex, completed }
 *  - webglReplay：verdict.json 的 { state, matched, divergenceIndex }
 * 两者来自不同协议，分别记录，不合并成单一「重放一致」。
 */

export const LINKAGE_SCHEMA_VERSION = "1.0" as const;
const SESSION_DIR = /^session-[a-f0-9-]{36}$/;
const CASE_DIR = /^case-[a-f0-9-]{36}$/;
const ATTEMPT_DIR = /^attempt-[1-9][0-9]*$/;
const ROUND_DIR = /^round-[1-9][0-9]*$/;

export interface GridReplayLink {
  reproduced: boolean;
  divergenceIndex: number | null;
  completed: boolean;
}
export interface WebglReplayLink {
  state: string;
  matched: number | null;
  divergenceIndex: number | null;
}
export interface CaseLink {
  caseId: string;
  caseDir: string;
  evidenceSha256: string | null;
  buildHash: string | null;
  verified: boolean;
}
export interface DefectLink {
  ruleIds: string[];
  scenario: string | null;
  buildHash: string | null;
  source: string;
}
export type IdentityStatus = "linked" | "unlinked" | "identity-unknown";

export interface LinkageDoc {
  schemaVersion: typeof LINKAGE_SCHEMA_VERSION;
  sessionId: string;
  sourceRunId: string;
  gameId: string | null;
  buildHash: string | null;
  ruleVersion: string | null;
  provider: { mode: string | null; model: string | null };
  caseLinks: CaseLink[];
  defectLinks: DefectLink[];
  gridReplay: GridReplayLink | null;
  webglReplay: WebglReplayLink | null;
  identityStatus: IdentityStatus;
  derivedFields: string[];
  note: string | null;
}

interface ReadJsonResult<T> { value: T | null; ok: boolean }

async function readJson<T>(path: string, limit = 262_144): Promise<ReadJsonResult<T>> {
  try {
    return { value: await readJsonBounded<T>(path, limit), ok: true };
  } catch {
    return { value: null, ok: false };
  }
}

const strOrNull = (v: unknown): string | null => typeof v === "string" && v ? v : null;
const numOrNull = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;
const boolOrNull = (v: unknown): boolean | null => typeof v === "boolean" ? v : null;

/** 列出 session 目录内需要读取的证据文件所在目录：根 + 各 attempt-N + 各 round-N + attempt-N/round-N。 */
async function evidenceDirectories(sessionDirectory: string): Promise<string[]> {
  const dirs: string[] = [sessionDirectory];
  let entries: string[];
  try {
    entries = await readdir(sessionDirectory);
  } catch {
    return dirs;
  }
  for (const name of entries.sort()) {
    const candidate = join(sessionDirectory, name);
    if (!ATTEMPT_DIR.test(name)) continue;
    let stat;
    try { stat = await lstat(candidate); } catch { continue; }
    if (!stat.isDirectory()) continue;
    dirs.push(candidate);
    let sub: string[];
    try { sub = await readdir(candidate); } catch { continue; }
    for (const subName of sub.sort()) {
      if (!ROUND_DIR.test(subName)) continue;
      const subCandidate = join(candidate, subName);
      try {
        if ((await lstat(subCandidate)).isDirectory()) dirs.push(subCandidate);
      } catch { /* 忽略 */ }
    }
  }
  // 根目录下的 round-N（start 的多轮布局）。
  for (const name of entries.sort()) {
    if (!ROUND_DIR.test(name)) continue;
    const candidate = join(sessionDirectory, name);
    try {
      if ((await lstat(candidate)).isDirectory()) dirs.push(candidate);
    } catch { /* 忽略 */ }
  }
  return [...new Set(dirs)];
}

/** 从 completion.json 抽 grid 重放协议；找不到或不合法返回 null。 */
function gridReplayOf(data: Record<string, unknown> | null): GridReplayLink | null {
  if (!data || typeof data !== "object") return null;
  const replay = data.replay;
  if (!replay || typeof replay !== "object") return null;
  const r = replay as Record<string, unknown>;
  const reproduced = boolOrNull(r.reproduced);
  const completed = boolOrNull(r.completed);
  if (reproduced === null || completed === null) return null;
  return { reproduced, divergenceIndex: numOrNull(r.divergenceIndex), completed };
}

/** 从 verdict.json 抽 webgl 重放协议；state 非法返回 null。 */
function webglReplayOf(data: Record<string, unknown> | null): WebglReplayLink | null {
  if (!data || typeof data !== "object") return null;
  const state = strOrNull(data.state);
  if (state === null) return null;
  return { state, matched: numOrNull(data.matched), divergenceIndex: numOrNull(data.divergenceIndex) };
}

/**
 * 只读推导一个会话的关联视图。不写任何文件（写入由 CLI 的 writeLinkage 负责）。
 */
export async function buildLinkage(
  sessionId: string, root: string, outputRoot: string,
): Promise<LinkageDoc> {
  const sessionDirectory = join(outputRoot, sessionId);
  const dirs = await evidenceDirectories(sessionDirectory);
  const derived = new Set<string>();
  const notes: string[] = [];

  // 会话身份：优先 session.json，其次 request.json（旧数据/中断数据只有后者）。
  const sessionJson = await readJson<Record<string, unknown>>(join(sessionDirectory, "session.json"));
  const session = sessionJson.value;
  const requestRecord = await readRequestRecord(sessionDirectory);
  const gameId = strOrNull(session?.gameId) ?? strOrNull(requestRecord?.request.gameId) ?? null;
  if (gameId === null) derived.add("gameId");
  const scenario = strOrNull(requestRecord?.request.scenario) ?? null;

  // provider：completion.provider 是真实 provider，requestedProvider 是请求值。
  let provider: { mode: string | null; model: string | null } = { mode: null, model: null };

  // buildHash / ruleVersion：session 的 build_info.json 提供 expectedBuildHash。
  const buildInfoJson = await readJson<Record<string, unknown>>(join(sessionDirectory, "build_info.json"));
  const buildHash = strOrNull(buildInfoJson.value?.buildHash) ?? null;
  if (buildHash === null) derived.add("buildHash");

  // caseIds / gridReplay / defect 来源：campaign.json 与 completion.json（跨 attempt/round 目录）。
  const caseIds: string[] = [];
  const seenCases = new Set<string>();
  let gridReplay: GridReplayLink | null = null;
  const defectSources: { ruleIds: string[]; caseId: string | null }[] = [];
  let webglReplay: WebglReplayLink | null = null;

  for (const dir of dirs) {
    const campaign = (await readJson<Record<string, unknown>>(join(dir, "campaign.json"))).value;
    if (campaign && Array.isArray(campaign.caseIds)) {
      for (const raw of campaign.caseIds) {
        if (typeof raw === "string" && CASE_DIR.test(raw) && !seenCases.has(raw)) {
          seenCases.add(raw);
          caseIds.push(raw);
        }
      }
    }
    const completion = (await readJson<Record<string, unknown>>(join(dir, "completion.json"))).value;
    if (completion) {
      const p = completion.provider;
      if (p && typeof p === "object") {
        const pv = p as Record<string, unknown>;
        provider = { mode: strOrNull(pv.mode) ?? provider.mode, model: strOrNull(pv.model) ?? provider.model };
      }
      const grid = gridReplayOf(completion);
      if (grid) gridReplay = grid; // 取最后一个 attempt 的摘要作为当前会话重放结论
      const defect = completion.defect;
      if (defect && typeof defect === "object") {
        const ruleIds = (defect as Record<string, unknown>).ruleIds;
        if (Array.isArray(ruleIds)) {
          const ids = ruleIds.filter((id): id is string => typeof id === "string" && id.length > 0);
          if (ids.length > 0) defectSources.push({ ruleIds: ids, caseId: strOrNull(completion.caseId) });
        }
      }
    }
    // webglReplay：只有当证据目录里显式放置 verdict.json（可验证来源）时才读；
    // 新会话 case 无真实 reproId，默认不会命中，保持 null。
    const verdict = (await readJson<Record<string, unknown>>(join(dir, "verdict.json"))).value;
    const webgl = webglReplayOf(verdict);
    if (webgl) webglReplay = webgl;
  }
  if (provider.mode === null && provider.model === null) {
    const requested = strOrNull(session?.requestedProvider) ?? strOrNull(requestRecord?.request.provider);
    if (requested) provider = { mode: requested, model: null };
    derived.add("provider");
  }
  if (gridReplay === null) {
    notes.push("未找到可解析的 completion.json replay；gridReplay 记 null。");
    derived.add("gridReplay");
  }
  if (webglReplay === null) {
    notes.push("无与会话可验证关联的 verdict.json（WebGL repro 协议）；webglReplay 记 null，不与 gridReplay 相加。");
    derived.add("webglReplay");
  }

  // caseLinks：逐 case 做 readArtifact 完整性校验；失败只标 verified=false + note，不伪造通过。
  const caseLinks: CaseLink[] = [];
  let ruleVersion: string | null = null;
  for (const caseId of caseIds) {
    const caseDir = join(outputRoot, caseId);
    const manifest = (await readJson<Record<string, unknown>>(join(caseDir, "manifest.json"))).value;
    const caseBuildHash = strOrNull(manifest?.gameModelSha256) ?? null;
    if (ruleVersion === null && manifest) ruleVersion = strOrNull(manifest.ruleVersion) ?? null;
    let evidenceSha256: string | null = null;
    let verified = false;
    let statOk = false;
    try {
      if ((await lstat(caseDir)).isDirectory()) {
        statOk = true;
        try {
          const resultRaw = await readFile(join(caseDir, "result.json"), "utf8");
          evidenceSha256 = sha256(resultRaw);
        } catch {
          notes.push(`${caseId}: result.json 不可读，evidenceSha256 记 null。`);
        }
        const expected = buildHash ?? caseBuildHash;
        if (expected !== null) {
          await readArtifact(caseDir, expected);
          verified = true;
        } else {
          notes.push(`${caseId}: 无 expectedBuildHash，无法校验，verified=false。`);
        }
      }
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      notes.push(`${caseId}: 完整性校验失败（${code}），verified=false，不伪造通过。`);
    }
    if (!statOk) notes.push(`${caseId}: case 目录不存在，verified=false。`);
    caseLinks.push({ caseId, caseDir: relative(outputRoot, caseDir).replace(/\\/g, "/"), evidenceSha256, buildHash: caseBuildHash, verified });
  }
  if (ruleVersion === null) derived.add("ruleVersion");

  // defectLinks：按 ruleIds + buildHash + scenario 归并，不把同一缺陷的多轮当新缺陷。
  const merged = new Map<string, DefectLink>();
  for (const source of defectSources) {
    const sortedRuleIds = [...new Set(source.ruleIds)].sort();
    const key = JSON.stringify([sortedRuleIds, buildHash, scenario]);
    const existing = merged.get(key);
    if (existing) continue;
    merged.set(key, {
      ruleIds: sortedRuleIds,
      scenario,
      buildHash,
      source: `completion.json:defect${source.caseId ? `@${source.caseId}` : ""}`,
    });
  }
  const defectLinks = [...merged.values()];
  if (defectLinks.length === 0) derived.add("defectLinks");

  // identityStatus：有 verified 的 caseLink 且身份完整 = linked；否则按可读身份降级。
  const anyVerified = caseLinks.some(link => link.verified);
  const identityComplete = gameId !== null && buildHash !== null;
  const identityStatus: IdentityStatus = identityComplete && anyVerified
    ? "linked"
    : identityComplete || caseLinks.length > 0
      ? "unlinked"
      : "identity-unknown";

  return {
    schemaVersion: LINKAGE_SCHEMA_VERSION,
    sessionId,
    sourceRunId: sessionId,
    gameId,
    buildHash,
    ruleVersion,
    provider,
    caseLinks,
    defectLinks,
    gridReplay,
    webglReplay,
    identityStatus,
    derivedFields: [...derived].sort(),
    note: notes.length > 0 ? notes.join(" ") : null,
  };
}

/** 排序稳定的序列化：同样输入同样输出，保证幂等可复算。 */
export function stringifyLinkage(doc: LinkageDoc): string {
  return JSON.stringify(doc, null, 2);
}

export function linkageSha256(doc: LinkageDoc): string {
  return sha256(stringifyLinkage(doc));
}

/**
 * 写 linkage.json + linkage.sha256。幂等重写同一路径（不同于 evidence 的 wx 防覆盖），
 * 但内容必须可复算：同样输入得到同样字节。
 */
export async function writeLinkage(doc: LinkageDoc, outputRoot: string): Promise<void> {
  const directory = join(outputRoot, doc.sessionId);
  const content = stringifyLinkage(doc);
  await writeFile(join(directory, "linkage.json"), content, "utf8");
  await writeFile(join(directory, "linkage.sha256"), sha256(content), "utf8");
}

/** 列出 outputRoot 中所有 session id（目录名匹配，拒绝符号链接）。 */
export async function listSessionIds(outputRoot: string): Promise<string[]> {
  let names: string[];
  try { names = await readdir(outputRoot); } catch { return []; }
  const ids: string[] = [];
  for (const name of names.sort()) {
    if (!SESSION_DIR.test(name)) continue;
    try {
      if ((await lstat(join(outputRoot, name))).isDirectory()) ids.push(name);
    } catch { /* 忽略 */ }
  }
  return ids;
}
