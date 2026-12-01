/**
 * 运行身份提取（2026-11-11，第二周期 P0-2）。
 *
 * 要解决的问题：`runs/` 里混着多个项目、多个构建、多条缺陷链，看板却把它们聚成一份总数。
 * 结果是「406 个运行」既不是 406 个客户，也不是 406 个缺陷，更不能跨项目相加。
 *
 * 这个模块只做一件事：**从已经落盘的产物里读出身份**，读不到就写 null。
 * 三条纪律：
 * - 不猜：没有 `build_info.json` / `repro.json` 就不编项目名，也不拿目录名当项目；
 * - 不混：`buildHash` 只认 64 位十六进制，`commit` 只认 7–40 位十六进制，别的值丢弃；
 * - 可追：每个非空字段都记 `sources`（`文件:字段`），看板里能一路点回原始产物。
 *
 * 字段清单来自 2026-11-11 对 `runs/` 的真实普查（哪些文件真的带 gameId/targetId/reproId），
 * 不是按 schema 想象出来的。
 */

export interface RunIdentity {
  /** 项目/被测目标：build_info.gameId、manifest.buildInfo.gameId、report.targetId、repro.target.game。 */
  projectId: string | null;
  /** 构建指纹（64 位十六进制）：与被测源码/模型哈希同源，用于判断「是不是同一个构建」。 */
  buildHash: string | null;
  /** Git 提交（7–40 位十六进制）；工作树脏时为 null，由 collectBuildInfo 决定，这里不补。 */
  commit: string | null;
  platform: string | null;
  /** 规则/配置版本：manifest.ruleVersion 或规则包 packId。变了就说明判定标准变了。 */
  ruleVersion: string | null;
  /** 资产契约哈希：asset-truth 的分母身份。 */
  contractSha256: string | null;
  /** 覆盖率范围哈希：coverage 的分母身份。 */
  scopeSha256: string | null;
  /** 缺陷身份：同一份复现记录在录制/重放/最小化/固化之间贯通的键。 */
  reproId: string | null;
  /** 最小化产物自己的 repro id（`minimized.json` 的 id / result.minimizedId）。 */
  minimizedReproId: string | null;
  ruleIds: string[];
  /** 每个非空字段的来源：`build_info.json:gameId` 这种形式。 */
  sources: string[];
}

export const emptyIdentity = (): RunIdentity => ({
  projectId: null,
  buildHash: null,
  commit: null,
  platform: null,
  ruleVersion: null,
  contractSha256: null,
  scopeSha256: null,
  reproId: null,
  minimizedReproId: null,
  ruleIds: [],
  sources: [],
});

/** 身份里至少有一个字段非空才算「认得出这个运行属于谁」。 */
export function isIdentified(identity: RunIdentity): boolean {
  return identity.projectId !== null
    || identity.buildHash !== null
    || identity.commit !== null
    || identity.reproId !== null
    || identity.ruleVersion !== null
    || identity.contractSha256 !== null
    || identity.scopeSha256 !== null;
}

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const COMMIT_PATTERN = /^[a-f0-9]{7,40}$/i;
const REPRO_PATTERN = /^repro-[a-f0-9]{6,32}$/i;

/**
 * 只认「被测构建的平台」，不认「跑测试的机器」。
 *
 * 2026-11-11 对 runs/ 的普查发现：`check/meta.json` 与 `freeze/manifest.json` 里的
 * `platform` 是 `win32-x64` 这种**宿主机**标识（和 node/cwd 并列），当成构建平台会让
 * 14 个 check 运行聚成一个假构建组。词表来自 packages/protocol 的 BuildInfoSchema.platform
 * 加上 repro matrix 真实写过的 `desktop`；tests/identity.test.ts 守着协议词表不漂移。
 */
const BUILD_PLATFORMS: ReadonlySet<string> = new Set(["webgl", "windows", "weixin", "editor", "desktop"]);

const cleanId = (value: unknown): string | null =>
  typeof value === "string" && ID_PATTERN.test(value) ? value : null;

const cleanPlatform = (value: unknown): string | null =>
  typeof value === "string" && BUILD_PLATFORMS.has(value.toLowerCase()) ? value.toLowerCase() : null;

const cleanHash = (value: unknown): string | null =>
  typeof value === "string" && HASH_PATTERN.test(value) ? value.toLowerCase() : null;

const cleanCommit = (value: unknown): string | null =>
  typeof value === "string" && COMMIT_PATTERN.test(value) ? value.toLowerCase() : null;

const cleanReproId = (value: unknown): string | null =>
  typeof value === "string" && REPRO_PATTERN.test(value) ? value.toLowerCase() : null;

const cleanIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const ids = value.map(cleanId).filter((item): item is string => item !== null);
  return [...new Set(ids)].slice(0, 64);
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/**
 * 每种运行类型只读它**真实会写**的身份文件。
 * 不做全量扫描：400 个目录 × 8 个文件 = 3200 次读，大部分是必然失败的 ENOENT。
 *
 * 普查结论（2026-11-11，420 个真实运行目录）里**故意没有**的几类：
 * - `check`：meta.json 只有 node/platform(宿主机)/cwd/at，没有任何被测对象身份；
 * - `journal`：只写 initial_state.json（protocolVersion/rng/state/receipts），没有项目字段；
 * - 历史 `repair` 没有身份。2026-11-12 起新产物可携带原包 build_info；
 *   缺字段的旧产物继续保持未知，不推断也不回写。
 */
const IDENTITY_FILES: Readonly<Record<string, readonly string[]>> = {
  case: ["build_info.json", "manifest.json"],
  repair: ["build_info.json", "verification.json"],
  l6: ["repro.json"],
  repro: ["repro.json", "minimized.json"],
  "repro-replay": ["verdict.json"],
  "repro-minimize": ["result.json", "minimized.json"],
  matrix: ["matrix.json"],
  structure: ["structure.json"],
  dossier: ["dossier.json"],
  freeze: ["manifest.json"],
  determinism: ["report.json"],
  tuning: ["matrix.json"],
  watch: ["watch.json"],
  "asset-truth": ["ledger.json"],
  "asset-closure": ["closure.json"],
  coverage: ["report.json"],
  impact: ["report.json"],
  patrol: ["result.json", "plan.json"],
  "preflight-rules": ["report.json"],
  "preflight-budget": ["budget.json"],
  "preflight-diff": ["diff.json"],
  "preflight-suite": ["suite.json"],
};

export function identityFiles(kind: string): readonly string[] {
  return IDENTITY_FILES[kind] ?? [];
}

export type IdentityReader = (file: string) => Promise<unknown | null>;

interface Setter {
  set<K extends keyof RunIdentity>(field: K, value: RunIdentity[K], source: string): void;
}

function makeSetter(identity: RunIdentity, sources: Set<string>): Setter {
  return {
    set(field, value, source) {
      const current = identity[field];
      const filled = Array.isArray(current) ? current.length > 0 : current !== null;
      if (filled) return;
      if (Array.isArray(value) ? value.length === 0 : value === null) return;
      // 数组字段（ruleIds / sources）写入会撞上 TS 的联合类型限制：用 Object.assign 整体替换，不做不安全断言。
      Object.assign(identity, { [field]: value });
      sources.add(source);
    },
  };
}

/** `targetId` 可能落在顶层，也可能在 initial / target / scope 里；只挖一层，不递归猜。 */
function nestedTargetId(data: Record<string, unknown>): { value: string | null; where: string } {
  const direct = cleanId(data.targetId);
  if (direct !== null) return { value: direct, where: "targetId" };
  for (const key of ["initial", "target", "scope", "buildInfo"] as const) {
    const nested = asRecord(data[key]);
    const value = cleanId(nested?.targetId ?? nested?.gameId);
    if (value !== null) return { value, where: `${key}.targetId` };
  }
  return { value: null, where: "" };
}

/**
 * 读一个运行目录的身份。`read` 由调用方提供（看板里是带 sha256 的缓存 Reader），
 * 这里不自己碰文件系统，因此可以纯逻辑单测。
 */
export async function readIdentity(kind: string, read: IdentityReader): Promise<RunIdentity> {
  const identity = emptyIdentity();
  const sources = new Set<string>();
  const setter = makeSetter(identity, sources);

  for (const file of identityFiles(kind)) {
    const data = asRecord(await read(file));
    if (!data) continue;

    const buildInfo = asRecord(data.buildInfo) ?? (file === "build_info.json" ? data : null);
    if (buildInfo) {
      const gameId = cleanId(buildInfo.gameId);
      if (gameId !== null) setter.set("projectId", gameId, `${file}:gameId`);
      const buildHash = cleanHash(buildInfo.buildHash);
      if (buildHash !== null) setter.set("buildHash", buildHash, `${file}:buildHash`);
      const commit = cleanCommit(buildInfo.commit);
      if (commit !== null) setter.set("commit", commit, `${file}:commit`);
      const platform = cleanPlatform(buildInfo.platform);
      if (platform !== null) setter.set("platform", platform, `${file}:platform`);
    }

    // repro.json / minimized.json：target 段 + 记录自己的 id + 期望规则。
    const target = asRecord(data.target);
    if (target) {
      const game = cleanId(target.game);
      if (game !== null) setter.set("projectId", game, `${file}:target.game`);
      const platform = cleanPlatform(target.platform);
      if (platform !== null) setter.set("platform", platform, `${file}:target.platform`);
      const buildHash = cleanHash(target.buildHash);
      if (buildHash !== null) setter.set("buildHash", buildHash, `${file}:target.buildHash`);
    }
    const expected = asRecord(data.expected);
    const ruleIds = cleanIds(expected?.ruleIds ?? data.ruleIds);
    if (ruleIds.length > 0) setter.set("ruleIds", ruleIds, `${file}:expected.ruleIds`);

    // minimized.json 的 id 是**最小化产物**的 id，不是源缺陷 id，别混。
    if (file === "minimized.json") {
      const minimized = cleanReproId(data.id);
      if (minimized !== null) setter.set("minimizedReproId", minimized, `${file}:id`);
    } else if (file === "repro.json") {
      const reproId = cleanReproId(data.id);
      if (reproId !== null) setter.set("reproId", reproId, `${file}:id`);
    }

    const reproId = cleanReproId(data.reproId);
    if (reproId !== null) setter.set("reproId", reproId, `${file}:reproId`);
    const sourceId = cleanReproId(data.sourceId);
    if (sourceId !== null) setter.set("reproId", sourceId, `${file}:sourceId`);
    const minimizedId = cleanReproId(data.minimizedId);
    if (minimizedId !== null) setter.set("minimizedReproId", minimizedId, `${file}:minimizedId`);

    const ruleVersion = cleanId(data.ruleVersion);
    if (ruleVersion !== null) setter.set("ruleVersion", ruleVersion, `${file}:ruleVersion`);
    const packId = cleanId(data.packId);
    if (packId !== null) setter.set("ruleVersion", packId, `${file}:packId`);

    const contractSha256 = cleanHash(data.contractSha256);
    if (contractSha256 !== null) setter.set("contractSha256", contractSha256, `${file}:contractSha256`);
    const scopeSha256 = cleanHash(data.scopeSha256);
    if (scopeSha256 !== null) setter.set("scopeSha256", scopeSha256, `${file}:scopeSha256`);

    // freeze/manifest.json 用 gitRev 记提交；宿主机 platform（win32-x64）会被 cleanPlatform 挡掉。
    const gitRev = cleanCommit(data.gitRev);
    if (gitRev !== null) setter.set("commit", gitRev, `${file}:gitRev`);

    const platform = cleanPlatform(data.platform);
    if (platform !== null) setter.set("platform", platform, `${file}:platform`);

    // determinism/report.json 与 tuning/matrix.json 把项目写在顶层 gameId；watch.json 写 projectId。
    const gameId = cleanId(data.gameId);
    if (gameId !== null) setter.set("projectId", gameId, `${file}:gameId`);
    const projectId = cleanId(data.projectId);
    if (projectId !== null) setter.set("projectId", projectId, `${file}:projectId`);

    const targetId = nestedTargetId(data);
    if (targetId.value !== null) setter.set("projectId", targetId.value, `${file}:${targetId.where}`);
  }

  identity.sources = [...sources].sort();
  return identity;
}

export interface RunFilters {
  project?: string | null;
  build?: string | null;
}

export type FilterVerdict = "match" | "mismatch" | "unidentified";

/**
 * 过滤三态，不是布尔：
 * - `mismatch`：身份认出来了，但不是要找的那个；
 * - `unidentified`：**认不出身份**，所以无法判断属不属于——不能默认算命中，也不能默认算排除后不吭声；
 * - `match`：命中。
 * 两个过滤同时给时，只要有一个 mismatch 就判 mismatch。
 */
export function matchFilters(identity: RunIdentity, filters: RunFilters): FilterVerdict {
  const active = [filters.project, filters.build].filter(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );
  if (active.length === 0) return "match";

  let verdict: FilterVerdict = "match";
  if (filters.project && filters.project.trim() !== "") {
    const wanted = filters.project.trim();
    if (identity.projectId === null) verdict = "unidentified";
    else if (identity.projectId !== wanted) return "mismatch";
  }
  if (filters.build && filters.build.trim() !== "") {
    const wanted = filters.build.trim().toLowerCase();
    const hash = identity.buildHash?.toLowerCase() ?? null;
    const commit = identity.commit?.toLowerCase() ?? null;
    if (hash === null && commit === null) {
      if (verdict === "match") verdict = "unidentified";
    } else if (!(hash?.startsWith(wanted) || commit?.startsWith(wanted))) {
      return "mismatch";
    }
  }
  return verdict;
}

/** 看板明细表里显示的一行身份摘要；全空时返回 null（视图写「未提供」）。 */
export function identityLabel(identity: RunIdentity): string | null {
  const parts = [
    identity.projectId,
    identity.buildHash ? `build ${identity.buildHash.slice(0, 12)}` : null,
    identity.commit ? `commit ${identity.commit.slice(0, 12)}` : null,
    identity.ruleVersion ? `rules ${identity.ruleVersion}` : null,
  ].filter((value): value is string => value !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}
