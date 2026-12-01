import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionService } from "./session-service.ts";
import { modelBuildHash, readArtifact } from "./artifact.ts";
import { replay } from "./replay.ts";
import { collectBuildInfo } from "./build-info.ts";
import { proposeRepair, validateRepair } from "./repair.ts";

/** Deterministic fixture evidence only; never calls a model or writes game source. */
export async function verifyFixtureCycle(root: string, output: string) {
  await mkdir(output, { recursive: true });
  const service = new SessionService(root, output);
  try {
    const started = await service.start({
      gameId: "grid-fixture", targetKind: "test-fixture", provider: "baseline",
      scenario: "duplicate-reward", maxActions: 30, maxModelCalls: 30, maxMs: 10000,
    });
    const done = await service.wait(started.id);
    if (!done.caseId || done.outcome !== "DEFECT_CONFIRMED") throw new Error("FIXTURE_DISCOVERY_FAILED");
    const caseDirectory = join(output, done.caseId);
    const result = await readArtifact(caseDirectory, await modelBuildHash(root));
    const attempts = Array.from({ length: 10 }, (_, index) => {
      const verification = replay(result);
      return { index: index + 1, completed: verification.completed, reproduced: verification.reproduced,
        divergenceIndex: verification.divergenceIndex, steps: verification.steps.length };
    });
    const repair = await validateRepair(root, result, await proposeRepair(root), false, undefined,
      await collectBuildInfo(root, { gameId: "grid-fixture", input: "scripted" }));
    const passed = attempts.every(item => item.completed && item.reproduced && item.divergenceIndex === null)
      && repair.acceptancePassed && repair.protectedFilesUnchanged
      && repair.status === "PATCH_VALIDATED_PENDING_REVIEW";
    const report = {
      passed, at: new Date().toISOString(), source: "baseline-and-trusted-recipe; not AI", uniqueDefects: 1,
      sessionId: started.id, caseId: done.caseId, actions: result.steps.length, attempts,
      repair: { status: repair.status, acceptancePassed: repair.acceptancePassed,
        protectedFilesUnchanged: repair.protectedFilesUnchanged,
        patch: repair.patchFile.split(/[\\/]/).slice(-2).join("/") },
      externalGameEdited: false, modelCalled: false,
    };
    const directory = join(output, `cycle-proof-${randomUUID()}`);
    await mkdir(directory);
    await writeFile(join(directory, "verification.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    return { report, directory, caseDirectory, patchFile: repair.patchFile };
  } finally { await service.close(); }
}
