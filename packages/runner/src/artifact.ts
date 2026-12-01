import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import * as z from "zod";
import {
  ARTIFACT_PROTOCOL_VERSION, ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE,
  ActionSchema, BuildInfoSchema, GameStateSchema, ProviderSchema, RecoverySchema, SnapshotSchema,
  TransitionSchema, canonical, type BuildInfo, type EpisodeResult,
} from "../../protocol/src/index.ts";
import { reportMarkdown } from "./report.ts";

export const EpisodeSchema = z.object({
  status: z.enum(["DEFECT_CONFIRMED", "GAME_TERMINATED", "BUDGET_TRUNCATED", "ENVIRONMENT_FAILURE"]),
  initial: SnapshotSchema,
  steps: z.array(z.object({
    action: ActionSchema, before: GameStateSchema, after: GameStateSchema,
    transition: TransitionSchema,
    assertions: z.array(z.object({
      ruleId: z.string().max(120), passed: z.boolean(), expected: z.number(), actual: z.number(),
      actionId: z.string(), message: z.string().max(1000),
    }).strict()).max(20),
    reason: z.string().max(1000),
  }).strict()).max(1000),
  provider: ProviderSchema, recoveries: z.array(RecoverySchema).max(100),
  modelCalls: z.number().int().min(0).max(10000), error: z.string().max(1000).nullable(),
}).strict();
const requiredFiles = ["initial_state.json", "rng.json", "actions.jsonl", "result.json", "report.md"] as const;
/** 0.2 起追加的构建溯源文件（0.1 的证据包没有它，读取时按版本分支）。 */
const provenanceFile = "build_info.json" as const;
const commonManifest = {
  ruleVersion: z.literal("chest-v1"),
  gameModelSha256: z.string().regex(/^[a-f0-9]{64}$/),
  provider: ProviderSchema,
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
};
const ManifestV1Schema = z.object({
  protocolVersion: z.literal(ARTIFACT_PROTOCOL_VERSION), ...commonManifest,
}).strict();
const ManifestV2Schema = z.object({
  protocolVersion: z.literal(ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE),
  createdAt: z.string().min(10).max(40),
  buildInfo: BuildInfoSchema,
  ...commonManifest,
}).strict();
const ManifestSchema = z.discriminatedUnion("protocolVersion", [ManifestV1Schema, ManifestV2Schema]);
export const sha256 = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");
export async function modelBuildHash(root: string): Promise<string> {
  const paths = [
    "apps/grid-game/src/game/model.ts", "apps/grid-game/src/game/chest.ts", "fixtures/duplicate-reward/chest.ts",
    "packages/protocol/src/index.ts", "packages/sdk-web/src/index.ts", "packages/runner/src/oracle.ts",
    "apps/grid-game/src/game/rules.ts", "apps/grid-game/src/game/rules-maze.ts", "packages/runner/src/games.ts",
  ];
  const contents = await Promise.all(paths.map(path => readFile(join(root, path), "utf8")));
  return sha256(contents.map((content, index) => `${paths[index]}\n${content}`).join("\n"));
}
export async function withinRoot(root: string, requested: string): Promise<string> {
  const base = await realpath(root);
  // 先做词法检查：目标不存在时 realpath 会先抛 ENOENT，把「越界」误报成「文件缺失」。
  const candidate = resolve(root, requested);
  const lexical = relative(base, candidate);
  if (!lexical || lexical === ".." || lexical.startsWith(`..${sep}`) || isAbsolute(lexical)) {
    throw new Error("PATH_OUTSIDE_RUNS");
  }
  const path = await realpath(candidate);
  const rel = relative(base, path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("PATH_OUTSIDE_RUNS");
  return path;
}
export async function writeArtifact(
  directory: string, raw: EpisodeResult, gameModelSha256: string, buildInfo?: BuildInfo,
): Promise<void> {
  const result = EpisodeSchema.parse(raw);
  await mkdir(directory, { recursive: false });
  const contents: Record<string, string> = {
    "initial_state.json": JSON.stringify(result.initial, null, 2),
    "rng.json": JSON.stringify(result.initial.rng, null, 2),
    "actions.jsonl": result.steps.map(step => JSON.stringify(step.action)).join("\n") + "\n",
    "result.json": JSON.stringify(result, null, 2),
    "report.md": reportMarkdown(result),
  };
  if (buildInfo) contents[provenanceFile] = JSON.stringify(BuildInfoSchema.parse(buildInfo), null, 2);
  const files: Record<string, string> = {};
  for (const name of Object.keys(contents)) {
    const text = contents[name]!;
    await writeFile(join(directory, name), text, { flag: "wx" });
    files[name] = sha256(text);
  }
  const manifest = buildInfo
    ? ManifestV2Schema.parse({
      protocolVersion: ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE,
      createdAt: new Date().toISOString(), buildInfo,
      ruleVersion: "chest-v1", gameModelSha256, provider: result.provider, files,
    })
    : ManifestV1Schema.parse({
      protocolVersion: ARTIFACT_PROTOCOL_VERSION,
      ruleVersion: "chest-v1", gameModelSha256, provider: result.provider, files,
    });
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
}
async function readBounded(path: string): Promise<string> {
  const { stat } = await import("node:fs/promises");
  if ((await stat(path)).size > 8_000_000) throw new Error("ARTIFACT_TOO_LARGE");
  return readFile(path, "utf8");
}
export async function readArtifact(directory: string, expectedBuildHash: string): Promise<EpisodeResult> {
  const manifest = ManifestSchema.parse(JSON.parse(await readBounded(join(directory, "manifest.json"))));
  if (manifest.gameModelSha256 !== expectedBuildHash) throw new Error("BUILD_MISMATCH");
  const expected = manifest.protocolVersion === ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE
    ? [...requiredFiles, provenanceFile] : [...requiredFiles];
  if (canonical(Object.keys(manifest.files).sort()) !== canonical(expected.slice().sort())) {
    throw new Error("INVALID_FILE_INDEX");
  }
  const texts: Record<string, string> = {};
  for (const name of expected) {
    const path = await withinRoot(directory, name);
    const text = await readBounded(path);
    if (sha256(text) !== manifest.files[name]) throw new Error("ARTIFACT_HASH_MISMATCH");
    texts[name] = text;
  }
  if (manifest.protocolVersion === ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE) {
    const info = BuildInfoSchema.parse(JSON.parse(texts[provenanceFile]!));
    if (canonical(info) !== canonical(manifest.buildInfo)) throw new Error("ARTIFACT_CONTENT_MISMATCH");
  }
  const result = EpisodeSchema.parse(JSON.parse(texts["result.json"]!));
  if (canonical(result.provider) !== canonical(manifest.provider)
    || canonical(result.initial) !== canonical(JSON.parse(texts["initial_state.json"]!))
    || canonical(result.initial.rng) !== canonical(JSON.parse(texts["rng.json"]!))) {
    throw new Error("ARTIFACT_CONTENT_MISMATCH");
  }
  const actions = texts["actions.jsonl"]!.trim();
  const parsedActions = actions ? actions.split("\n").map(line => ActionSchema.parse(JSON.parse(line))) : [];
  if (canonical(parsedActions) !== canonical(result.steps.map(step => step.action))) throw new Error("ARTIFACT_ACTION_MISMATCH");
  return result;
}

/** 身份来自已通过完整性检查的原包；0.1 旧包没有身份时不从当前环境补造。 */
export async function readArtifactBuildInfo(directory: string, expectedBuildHash: string): Promise<BuildInfo | null> {
  await readArtifact(directory, expectedBuildHash);
  const manifest = ManifestSchema.parse(JSON.parse(await readBounded(join(directory, "manifest.json"))));
  if (manifest.protocolVersion !== ARTIFACT_PROTOCOL_VERSION_WITH_PROVENANCE) return null;
  if (manifest.buildInfo.buildHash !== expectedBuildHash) throw new Error("ARTIFACT_CONTENT_MISMATCH");
  return manifest.buildInfo;
}
