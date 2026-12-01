import { parseArgs } from "node:util";
import { lstat, mkdir, open, realpath, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { importBatchLinks, BatchPlanSchema, batchDigest } from "../../protocol/src/authorized-batch.ts";
import { PilotPlanSchema } from "../../protocol/src/pilot.ts";
import { canonical } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";
import { modelOptionsFromEnv, safeModelError } from "./model-client.ts";
import { runPilotEvaluation } from "./pilot-evaluation.ts";
import { runAuthorizedBatch } from "./authorized-batch.ts";
import { resolveRoot } from "./root.ts";
import { runsRoot } from "./paths.ts";

async function readInput(path: string, text = false): Promise<string> {
  const root = await realpath(resolveRoot());
  const absolute = await realpath(path);
  const name = relative(root, absolute);
  if (isAbsolute(name) || name.startsWith(`..${sep}`) || name === ".."
    || name.split(/[\\/]/).some(part => part.startsWith("."))
    || extname(path) !== (text ? ".txt" : ".json")
    || /(?:secret|credential|password|token|workbuddy)/i.test(name)) throw new Error("BATCH_INPUT_REJECTED");
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > (text ? 16000 : 262144)) throw new Error("BATCH_INPUT_REJECTED");
  const file = await open(absolute, "r");
  try {
    const buffer = Buffer.alloc((text ? 16000 : 262144) + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead === buffer.length) throw new Error("BATCH_INPUT_REJECTED");
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally { await file.close(); }
}
const signal = new AbortController();
const cancel = () => signal.abort();
process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
try {
  const [mode, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, strict: true, options: {
    plan: { type: "string" }, authorization: { type: "string" }, approve: { type: "string" },
    import: { type: "string" }, "dry-run": { type: "boolean" },
  } });
  const output = runsRoot(resolveRoot());
  if (!["batch", "pilot"].includes(mode ?? "")) throw new Error("BATCH_ARGUMENTS_INVALID");
  if (values.import) {
    if (mode !== "batch" || values.plan || values.authorization || values.approve) throw new Error("BATCH_ARGUMENTS_INVALID");
    const plan = importBatchLinks(await readInput(values.import, true));
    const authorization = { version: "authorized-batch-0.1", batchId: plan.batchId, planSha256: batchDigest(plan),
      grants: plan.targets.map(target => ({ targetId: target.id, targetSha256: batchDigest(target),
        status: "pending", authorityId: "replace-with-rights-holder-id", reference: "replace-with-authorization-record-id", approvedAt: null, expiresAt: null,
        rightsConfirmed: false, testEnvironment: false, syntheticDataOnly: false,
        safeGetOnly: false, browserExecution: false, metricsStorage: false })),
    };
    const directory = join(output, `batch-import-${randomUUID()}`);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "plan.json"), JSON.stringify(plan, null, 2), { flag: "wx" });
    await writeFile(join(directory, "authorization.pending.json"), JSON.stringify(authorization, null, 2), { flag: "wx" });
    console.log(JSON.stringify({ status: "imported-not-authorized", directory, targets: plan.targets.length, networkExecuted: false }));
  } else {
    if (!values.plan || (mode === "batch" && !values.authorization) || (mode === "pilot" && values.authorization)) throw new Error("BATCH_ARGUMENTS_INVALID");
    const raw = JSON.parse(await readInput(values.plan));
    if (mode === "pilot") {
      const plan = PilotPlanSchema.parse(raw);
      if (values["dry-run"]) console.log(JSON.stringify({ status: "dry-run", planSha256: sha256(canonical(plan)), paths: plan.paths.length, networkExecuted: false }));
      else {
        let model;
        try { model = modelOptionsFromEnv(); } catch (error) { if (safeModelError(error) !== "MODEL_NOT_CONFIGURED") throw error; }
        const result = await runPilotEvaluation(output, plan, model, { signal: signal.signal, approvalDigest: values.approve });
        console.log(JSON.stringify({ status: result.status, directory: result.directory, blocks: result.blocks }));
        if (result.status !== "completed") process.exitCode = 2;
      }
    } else {
      const plan = BatchPlanSchema.parse(raw);
      const result = await runAuthorizedBatch(output, plan, JSON.parse(await readInput(values.authorization!)), values.approve,
        { signal: signal.signal, dryRun: values["dry-run"] });
      console.log(JSON.stringify({ status: result.status, directory: result.directory, approval: result.approval, gate: result.gate, expectedScope: result.expectedScope }));
      if (!["completed", "dry-run"].includes(result.status)) process.exitCode = 2;
    }
  }
} catch (error) { console.error(safeModelError(error)); process.exitCode = 1; }
finally { process.removeListener("SIGINT", cancel); process.removeListener("SIGTERM", cancel); }
