import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as z from "zod";
import { replay } from "./replay.ts";
import { ReproIdSchema } from "./repro.ts";
import { modelBuildHash, sha256 } from "./artifact.ts";
import { runsRoot } from "./paths.ts";
import { BuildInfoSchema, canonical, type BuildInfo, type EpisodeResult } from "../../protocol/src/index.ts";
import type { LocalModelClient } from "./model-client.ts";

export const PatchProposalSchema = z.object({
  baseSha256: z.string().regex(/^[a-f0-9]{64}$/),
  recipe: z.literal("guard-opened-before-reward"),
  summary: z.string().min(1).max(600),
}).strict();
export type PatchProposal = z.infer<typeof PatchProposalSchema>;
export const fixedChestSource = `export function awardChest(chest: { opened: boolean; reward: number }): number {
  if (chest.opened) return 0;
  return chest.reward;
}
`;
export interface RepairResult {
  status: "PATCH_VALIDATED_PENDING_REVIEW" | "VALIDATION_FAILED";
  provenance: "deterministic-recipe (not AI)" | "model-selected-recipe";
  sandbox: "isolated-directory; allowlisted-source-only; not arbitrary-code sandbox";
  patchFile: string;
  acceptancePassed: boolean;
  originalReproduced: boolean;
  patchedReplayVerified: boolean;
  protectedFilesUnchanged: boolean;
  changeScope: { originalProjectWritten: false; replacementFiles: 1; artOrMapChanged: false };
  output: string;
  buildInfo: BuildInfo | null;
  ruleVersion: "chest-v1";
  sourceEpisodeSha256: string;
  /** 源包 repro.json 的 id；源包没有合法 repro 时为 null（不猜，旧产物不回写）。 */
  reproId: string | null;
}
function acceptanceScript(root: string): string {
  const sdkUrl = pathToFileURL(join(root, "packages/sdk-web/src/index.ts")).href;
  const oracleUrl = pathToFileURL(join(root, "packages/runner/src/oracle.ts")).href;
  const modelUrl = pathToFileURL(join(root, "apps/grid-game/src/game/model.ts")).href;
  return `import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { awardChest } from "./chest.ts";
import { GameSession } from ${JSON.stringify(sdkUrl)};
import { verifyTransition } from ${JSON.stringify(oracleUrl)};
import { createInitialState } from ${JSON.stringify(modelUrl)};
const recorded = JSON.parse(await readFile(new URL("../case.json", import.meta.url), "utf8"));
const game = new GameSession(recorded.initial.state, awardChest);
game.restore(recorded.initial);
for (const step of recorded.steps) {
  const before = game.inspect();
  const transition = game.act(step.action);
  assert.equal(transition.accepted, step.transition.accepted, "same action acceptance");
  const checks = verifyTransition(before, transition, game.inspect());
  assert.equal(checks.every(check => check.passed), true, "frozen original-path reward rule");
}
assert.equal(awardChest({ opened: false, reward: 10 }), 10, "first reward");
assert.equal(awardChest({ opened: true, reward: 10 }), 0, "duplicate reward");
assert.equal(awardChest({ opened: false, reward: 15 }), 15, "independent chest");
const stable = new GameSession(createInitialState("normal"), awardChest);
const act = (game, command, n) => game.act({ command, targetId: null, durationTicks: 1,
  actionId: "preserve-" + n, expectedStateId: game.observe().stateId });
act(stable, "move_east", 1);
assert.equal(stable.observe().player.x, 2, "preserve movement");
const snapshot = stable.checkpoint();
act(stable, "move_west", 2);
stable.restore(snapshot);
assert.deepEqual(stable.inspect(), snapshot.state, "preserve snapshot restore");
const obstacleState = createInitialState("normal"); obstacleState.player = { x: 3, y: 2 };
const obstacle = new GameSession(obstacleState, awardChest);
assert.equal(act(obstacle, "move_east", 1).events[0].type, "blocked", "preserve collision");
assert.deepEqual(obstacle.observe().player, obstacleState.player, "preserve collision position");
const exitState = createInitialState("normal"); exitState.hasKey = true; exitState.player = { x: 6, y: 3 };
const exit = new GameSession(exitState, awardChest); act(exit, "move_east", 1);
assert.equal(exit.inspect().terminated, true, "preserve exit");
console.log("Original-path replay, reward checks and movement/collision/snapshot/exit preservation passed");
`;
}
async function executeAcceptance(directory: string): Promise<{ passed: boolean; output: string }> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "acceptance.mjs"], {
      cwd: directory, shell: false, windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: directory, TMP: directory },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const timer = setTimeout(() => child.kill(), 5000);
    child.stdout.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(0, 10000); });
    child.stderr.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(0, 10000); });
    child.on("error", () => { clearTimeout(timer); resolve({ passed: false, output: "CHILD_PROCESS_FAILED" }); });
    child.on("close", code => { clearTimeout(timer); resolve({ passed: code === 0, output }); });
  });
}
export async function proposeRepair(root: string, client?: LocalModelClient): Promise<PatchProposal> {
  const original = await readFile(join(root, "fixtures/duplicate-reward/chest.ts"), "utf8");
  const baseSha256 = sha256(original);
  if (!client) return { baseSha256, recipe: "guard-opened-before-reward",
    summary: "确定性修复配方：先检查 opened，再发奖。不是 AI 生成补丁。" };
  return client.structured(PatchProposalSchema, z.toJSONSchema(PatchProposalSchema, { target: "draft-07" }), [
    { role: "system", content: "Select only the allowed repair recipe for the confirmed once-per-chest violation. "
      + "Return JSON. Do not generate executable code. Preserve first reward and independent chest rewards." },
    { role: "user", content: JSON.stringify({ source: original, baseSha256, allowedRecipe: "guard-opened-before-reward" }) },
  ]);
}
export async function validateRepair(
  root: string, result: EpisodeResult, raw: unknown, modelSelected = false, runsDir?: string,
  sourceBuildInfo?: BuildInfo | null, sourceReproId?: string | null,
): Promise<RepairResult> {
  const proposal = PatchProposalSchema.parse(raw);
  let reproId: string | null = null;
  if (sourceReproId !== null && sourceReproId !== undefined) {
    const parsedId = ReproIdSchema.safeParse(sourceReproId);
    if (!parsedId.success) throw new Error("INVALID_REPRO_ID");
    reproId = parsedId.data;
  }
  if (result.status !== "DEFECT_CONFIRMED" || !replay(result).reproduced) throw new Error("REPRODUCIBLE_DEFECT_REQUIRED");
  if (result.initial.state.scenario !== "duplicate-reward") throw new Error("UNSUPPORTED_REPAIR_CASE");
  const original = await readFile(join(root, "fixtures/duplicate-reward/chest.ts"), "utf8");
  if (proposal.baseSha256 !== sha256(original)) throw new Error("PATCH_BASE_MISMATCH");
  const buildInfo = sourceBuildInfo ? BuildInfoSchema.parse(sourceBuildInfo) : null;
  if (buildInfo && buildInfo.buildHash !== await modelBuildHash(root)) throw new Error("BUILD_MISMATCH");
  const sourceEpisodeSha256 = sha256(canonical(result));
  const protectedPaths = [
    "apps/grid-game/src/game/model.ts", "apps/grid-game/src/game/chest.ts", "apps/grid-game/src/scene.ts",
    "apps/grid-game/src/style.css", "public/assets/ranger.svg", "public/assets/chest.svg",
    "packages/runner/src/oracle.ts", "fixtures/duplicate-reward/chest.ts",
  ];
  const protectedBefore = await Promise.all(protectedPaths.map(path => readFile(join(root, path)).then(sha256)));
  const directory = join(runsRoot(root, runsDir), `repair-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  if (buildInfo) await writeFile(join(directory, "build_info.json"), JSON.stringify(buildInfo, null, 2), { flag: "wx" });
  // 只执行可信配方编译出的固定实现，不执行模型返回的任意源码。
  await writeFile(join(directory, "case.json"), JSON.stringify(result), { flag: "wx" });
  const script = acceptanceScript(root);
  for (const stage of ["before", "after"]) {
    const path = join(directory, stage);
    await mkdir(path);
    await writeFile(join(path, "chest.ts"), stage === "before" ? original : fixedChestSource, { flag: "wx" });
    await writeFile(join(path, "acceptance.mjs"), script, { flag: "wx" });
  }
  const oldLines = original.trimEnd().split(/\r?\n/);
  const newLines = fixedChestSource.trimEnd().split("\n");
  const patchPath = "fixtures/duplicate-reward/chest.ts";
  const diff = `--- a/${patchPath}\n+++ b/${patchPath}\n@@ -1,${oldLines.length} +1,${newLines.length} @@\n`
    + oldLines.map(line => `-${line}\n`).join("")
    + newLines.map(line => `+${line}\n`).join("");
  const patchFile = join(directory, "patch.diff");
  await writeFile(patchFile, diff, { flag: "wx" });
  const beforeValidation = await executeAcceptance(join(directory, "before"));
  const validation = await executeAcceptance(join(directory, "after"));
  const protectedAfter = await Promise.all(protectedPaths.map(path => readFile(join(root, path)).then(sha256)));
  const protectedFilesUnchanged = protectedBefore.every((hash, index) => hash === protectedAfter[index]);
  const failedOnFrozenRule = !beforeValidation.passed
    && beforeValidation.output.includes("AssertionError [ERR_ASSERTION]: frozen original-path reward rule");
  const verified = failedOnFrozenRule && validation.passed && protectedFilesUnchanged;
  const report: RepairResult = {
    status: verified ? "PATCH_VALIDATED_PENDING_REVIEW" : "VALIDATION_FAILED",
    provenance: modelSelected ? "model-selected-recipe" : "deterministic-recipe (not AI)",
    sandbox: "isolated-directory; allowlisted-source-only; not arbitrary-code sandbox",
    patchFile, acceptancePassed: verified, originalReproduced: true,
    patchedReplayVerified: verified, output: validation.output,
    protectedFilesUnchanged,
    changeScope: { originalProjectWritten: false, replacementFiles: 1, artOrMapChanged: false },
    buildInfo, ruleVersion: "chest-v1", sourceEpisodeSha256, reproId,
  };
  await writeFile(join(directory, "before-output.txt"), beforeValidation.output, { flag: "wx" });
  await writeFile(join(directory, "verification.json"), JSON.stringify(report, null, 2), { flag: "wx" });
  return report;
}

/**
 * 从源包目录读 repro.json 的 id，用于把修复运行归到缺陷链。
 * 只认盘上真实存在且合法的 id；文件缺失、JSON 损坏、id 不合法一律 null——不猜，也不从 episode 反推。
 */
export async function readSourceReproId(directory: string): Promise<string | null> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(join(directory, "repro.json"), "utf8"));
  } catch {
    return null;
  }
  const id = data !== null && typeof data === "object" ? (data as Record<string, unknown>).id : undefined;
  const parsed = ReproIdSchema.safeParse(id);
  return parsed.success ? parsed.data : null;
}
