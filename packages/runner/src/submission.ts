import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { isCheckEntry } from "./check.ts";
import { sha256 } from "./artifact.ts";
import { verifyFixtureCycle } from "./cycle-verification.ts";
import { assertInside } from "./paths.ts";
import { formatError } from "./errors.ts";

const sourceTrees = ["apps", "packages", "fixtures", "public", "tests", "docs", "examples", "bin"];
const sourceFiles = ["package.json", "package-lock.json", "tsconfig.json", "vite.config.ts", "vitest.config.ts",
  "vitest.browser.config.ts", "playwright.config.ts", "playwright.submission.config.ts", "index.html", "console.html",
  "README.md", "LICENSE", "CHANGELOG.md", "Submit-PlayRaanger.cmd", "scripts/verify-cycle.ts",
  "Dockerfile", ".dockerignore", "nginx.conf", "docker-entrypoint.sh", "ms_deploy.json"];
const extensions = new Set([".ts", ".mjs", ".json", ".jsonl", ".css", ".html", ".md", ".txt", ".svg", ".png", ".webp", ".woff2", ".mp4"]);
const excluded = /(?:^|[/\\])(?:\.[^/\\]*|node_modules|dist|runs|test-results|playwright-report)(?:[/\\]|$)|(?:secret|credential|password|\.env|\.npmrc)/i;
export interface SourceEntry { path: string; sha256: string; bytes: number }
export interface SubmissionGate { name: string; exitCode: number; ms: number; error: string | null }
export const submissionGateNames = ["typecheck", "unit", "build", "promoted", "docs", "browser", "e2e", "fixture"] as const;

export async function sourceInventory(root: string): Promise<SourceEntry[]> {
  const base = await realpath(root);
  const rows: SourceEntry[] = [];
  let total = 0;
  const visit = async (name: string): Promise<void> => {
    if (excluded.test(name) && !sourceFiles.includes(name)) return;
    const file = join(base, name);
    const info = await lstat(file);
    if (info.isSymbolicLink()) throw new Error("SUBMISSION_SYMLINK_REJECTED");
    if (info.isDirectory()) {
      for (const child of (await readdir(file)).sort()) await visit(`${name}/${child}`);
      return;
    }
    if (!info.isFile() || (!extensions.has(extname(name)) && !sourceFiles.includes(name))) throw new Error("SUBMISSION_FILE_TYPE_REJECTED");
    total += info.size;
    if (info.size > 16_000_000 || total > 64_000_000 || rows.length >= 3000) throw new Error("SUBMISSION_SOURCE_TOO_LARGE");
    const actual = relative(base, await realpath(file));
    if (actual === ".." || actual.startsWith(`..${sep}`)) throw new Error("SUBMISSION_SOURCE_OUTSIDE_ROOT");
    const content = await readFile(file);
    rows.push({ path: name, sha256: sha256(content), bytes: content.length });
  };
  for (const tree of sourceTrees) await visit(tree);
  for (const file of sourceFiles) await visit(file);
  return rows.sort((a, b) => a.path.localeCompare(b.path, "en"));
}
export function inventoryDigest(rows: SourceEntry[]): string { return sha256(JSON.stringify(rows)); }
export async function verifySubmissionBundle(bundle: string): Promise<{ verified: true; files: number }> {
  const base = await realpath(bundle);
  const indexPath = join(base, "FILES.json");
  const info = await lstat(indexPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 2_000_000) throw new Error("SUBMISSION_INDEX_INVALID");
  const index = JSON.parse(await readFile(indexPath, "utf8")) as { schema: string; files: SourceEntry[] };
  if (index.schema !== "sha256-file-index-0.1" || !Array.isArray(index.files)
    || !index.files.length || index.files.length > 5000) throw new Error("SUBMISSION_INDEX_INVALID");
  const expected = new Set<string>(["FILES.json"]);
  for (const row of index.files) {
    if (typeof row.path !== "string" || isAbsolute(row.path) || row.path.includes("\\")
      || row.path.split("/").some(part => !part || part === "." || part === "..")
      || (excluded.test(row.path) && row.path !== ".dockerignore" && row.path !== "source/.dockerignore") || expected.has(row.path)
      || !/^[a-f0-9]{64}$/.test(row.sha256) || !Number.isInteger(row.bytes) || row.bytes < 0) throw new Error("SUBMISSION_INDEX_INVALID");
    const file = resolve(base, row.path);
    assertInside(base, file);
    let parent = base;
    for (const part of row.path.split("/")) {
      parent = join(parent, part);
      if ((await lstat(parent)).isSymbolicLink()) throw new Error("SUBMISSION_SYMLINK_REJECTED");
    }
    await copyCheck(file, row);
    expected.add(row.path);
  }
  const inspect = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const file = join(dir, name);
      const stat = await lstat(file);
      if (stat.isSymbolicLink()) throw new Error("SUBMISSION_SYMLINK_REJECTED");
      if (stat.isDirectory()) await inspect(file);
      else if (!stat.isFile() || !expected.delete(relative(base, file).replaceAll("\\", "/"))) throw new Error("SUBMISSION_UNINDEXED_FILE");
    }
  };
  await inspect(base);
  if (expected.size) throw new Error("SUBMISSION_FILE_MISSING");
  return { verified: true, files: index.files.length };
}
async function copyCheck(file: string, row: SourceEntry): Promise<void> {
  const info = await lstat(file);
  if (!info.isFile() || info.size !== row.bytes || info.size > 16_000_000
    || sha256(await readFile(file)) !== row.sha256) throw new Error("SUBMISSION_FILE_MISMATCH");
}
export function submissionReady(gates: SubmissionGate[], stable: boolean): boolean {
  return stable && gates.length === submissionGateNames.length
    && submissionGateNames.every(name => gates.filter(gate => gate.name === name && gate.exitCode === 0).length === 1);
}

/** Tests must not accidentally call configured services or reuse a different local server. */
export function submissionEnvironment(root: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^PLAYRANGER_/i.test(key) && !/^PLAYWRIGHT_/i.test(key)
    && !["NODE_OPTIONS", "NODE_PATH", "VITEST", "CI"].includes(key.toUpperCase())));
  return { ...clean, PLAYRANGER_HOME: root, PLAYRANGER_NO_UTF8: "1", NO_COLOR: "1" };
}
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", accept); });
  const address = server.address();
  await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept()));
  if (!address || typeof address === "string") throw new Error("SUBMISSION_LOCAL_PORT_UNAVAILABLE");
  return address.port;
}
async function save(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { flag: "wx" });
}
export async function archiveSubmission(directory: string): Promise<{ archive: string; sha256: string }> {
  const name = "PlayRaanger-submission.tar.gz";
  const packed = spawnSync("tar", ["-czf", name, "-C", ".", "bundle"], {
    cwd: directory, encoding: "utf8", windowsHide: true, timeout: 60_000,
  });
  if (packed.error || packed.status !== 0) throw new Error("SUBMISSION_ARCHIVE_FAILED");
  const archive = join(directory, name);
  const digest = sha256(await readFile(archive));
  await save(`${archive}.sha256`, `${digest}  ${name}\n`);
  return { archive, sha256: digest };
}
async function copyVerified(source: string, target: string, expected?: string): Promise<void> {
  const info = await lstat(source);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 16_000_000) throw new Error("SUBMISSION_COPY_REJECTED");
  const bytes = await readFile(source);
  if (expected && sha256(bytes) !== expected) throw new Error("SUBMISSION_SOURCE_CHANGED");
  await save(target, bytes);
}

export async function runSubmission(root: string, browserChannel?: string) {
  root = await realpath(root);
  if (browserChannel && !["msedge", "chrome", "chromium"].includes(browserChannel)) throw new Error("SUBMISSION_BROWSER_INVALID");
  const configured = {
    text: Boolean(process.env.PLAYRANGER_MODEL_URL && process.env.PLAYRANGER_MODEL),
    vision: Boolean(process.env.PLAYRANGER_VISION_MODEL_URL && process.env.PLAYRANGER_VISION_MODEL),
  };
  const directory = join(root, "runs", `submission-${randomUUID()}`);
  const bundle = join(directory, "bundle");
  const evidence = join(bundle, "evidence");
  await mkdir(evidence, { recursive: true });
  const before = await sourceInventory(root);
  const env = submissionEnvironment(root);
  if (browserChannel) env.PLAYRANGER_BROWSER_CHANNEL = browserChannel;
  env.PLAYRANGER_SUBMISSION_PORT = String(await freePort());
  env.PLAYRANGER_SCREENSHOT_DIR = join(directory, "screenshots");
  env.PLAYRANGER_E2E_OUTPUT = join(directory, "browser-output");
  env.PLAYWRIGHT_JSON_OUTPUT_NAME = join(directory, "e2e.json");
  const gates: SubmissionGate[] = [];
  const run = async (name: string, args: string[]): Promise<void> => {
    console.log(`[submission] ${name} ...`);
    const start = Date.now();
    const result = spawnSync(process.execPath, args, {
      cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 300_000, maxBuffer: 32 * 1024 * 1024,
    });
    const gate = { name, exitCode: result.status ?? 1, ms: Date.now() - start,
      error: result.error ? "SUBMISSION_STAGE_PROCESS_FAILED" : null };
    gates.push(gate);
    await save(join(directory, `${name}.log`), `${result.stdout ?? ""}${result.stderr ?? ""}`);
    console.log(`[submission] ${name}: ${gate.exitCode === 0 ? "PASS" : "FAIL"} (${gate.ms} ms)`);
  };
  const tsx = ["--import", "tsx"];
  await run("typecheck", ["node_modules/typescript/bin/tsc", "--noEmit"]);
  await run("unit", ["node_modules/vitest/vitest.mjs", "run", "--reporter=json", `--outputFile=${join(directory, "unit.json")}`]);
  await run("build", ["node_modules/vite/bin/vite.js", "build"]);
  await run("promoted", [...tsx, "packages/runner/src/cli.ts", "repro", "verify-promoted"]);
  await run("docs", [...tsx, "packages/runner/src/docs-check.ts", "--exec"]);
  await run("browser", ["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.browser.config.ts",
    "--reporter=json", `--outputFile=${join(directory, "browser.json")}`]);
  await run("e2e", ["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.submission.config.ts", "--reporter=json"]);

  // Exit zero alone is insufficient: an empty/skipped test run is not a pass.
  const counts: Record<string, { passed: number; failed: number; skipped: number }> = {};
  for (const name of ["unit", "browser", "e2e"]) {
    try {
      const raw = JSON.parse(await readFile(join(directory, `${name}.json`), "utf8"));
      const count = name === "e2e"
        ? { passed: raw.stats?.expected, failed: raw.stats?.unexpected + raw.stats?.flaky, skipped: raw.stats?.skipped }
        : { passed: raw.numPassedTests, failed: raw.numFailedTests, skipped: raw.numPendingTests + (raw.numTodoTests ?? 0) };
      counts[name] = count;
      if (!Object.values(count).every(value => Number.isInteger(value) && value >= 0)
        || count.passed === 0 || count.failed !== 0 || count.skipped !== 0) throw new Error("SUBMISSION_TEST_EVIDENCE_INCOMPLETE");
    } catch {
      const gate = gates.find(item => item.name === name)!;
      gate.exitCode = 1; gate.error = "SUBMISSION_TEST_EVIDENCE_INCOMPLETE";
    }
  }
  const started = Date.now();
  let fixture: Awaited<ReturnType<typeof verifyFixtureCycle>>["report"] | null = null;
  try {
    const verified = await verifyFixtureCycle(root, join(directory, "local-evidence"));
    fixture = verified.report;
    await copyVerified(join(verified.directory, "verification.json"), join(evidence, "fixture-verification.json"));
    for (const name of ["initial_state.json", "rng.json", "actions.jsonl", "result.json", "report.md", "manifest.json", "build_info.json"]) {
      await copyVerified(join(verified.caseDirectory, name), join(evidence, "case", name));
    }
    await copyVerified(verified.patchFile, join(evidence, "patch.diff"));
    gates.push({ name: "fixture", exitCode: fixture.passed ? 0 : 1, ms: Date.now() - started, error: null });
  } catch {
    gates.push({ name: "fixture", exitCode: 1, ms: Date.now() - started, error: "SUBMISSION_FIXTURE_VERIFICATION_FAILED" });
  }
  console.log(`[submission] fixture: ${fixture?.passed ? "PASS" : "FAIL"}`);
  const stable = inventoryDigest(before) === inventoryDigest(await sourceInventory(root));
  const engineeringReady = submissionReady(gates, stable);
  const summary = {
    schema: "playraanger-submission-0.1", at: new Date().toISOString(), tool: "PlayRaanger",
    engineeringReady, sourceStable: stable, sourceSha256: inventoryDigest(before), sourceFiles: before.length,
    scope: "local fixture engineering verification; not real-model or customer-game acceptance",
    modelConfigured: configured, modelCalled: false, realModelMilestone: "not-verified",
    externalGameTested: false, modelScopeSubmitted: false, competitionEligibility: "not-assessed",
    gates, counts, fixture,
    remaining: ["Authorized game and real SGLang three-path comparison", "Real VLM accuracy evaluation",
      "Native engine / networking / cross-machine replay", "Production-game repair generalization", "Measured customer value"],
  };
  await save(join(bundle, "summary.json"), JSON.stringify(summary, null, 2));
  await save(join(bundle, "REPORT.md"), [
    "# PlayRaanger Submission Evidence", "",
    `Engineering gates: ${engineeringReady ? "PASS" : "FAIL"}; source stable: ${stable}.`,
    "Real model / authorized customer game: NOT VERIFIED. ModelScope upload: NOT PERFORMED.", "",
    "This package demonstrates one disclosed preset defect using a deterministic baseline and a trusted repair recipe, not AI discovery.", "",
    "| Gate | Exit | Milliseconds |", "|---|---:|---:|",
    ...gates.map(gate => `| ${gate.name} | ${gate.exitCode} | ${gate.ms} |`), "",
    "See summary.json for machine-readable counts and limitations. Repeated replays are not additional unique defects.", "",
    "## Start", "", "From source/: npm ci, npm run build, npm run control. Open http://127.0.0.1:4331/.",
    "npm run submit repeats verification; it does not upload or test third-party sites.",
    "See source/docs/SUBMISSION-2026-11-19.md for the Chinese work description and demonstration script.", "",
    "Historical docs are development records, not current acceptance evidence. This run's summary is authoritative.",
  ].join("\n"));
  if (engineeringReady) {
    for (const row of before) await copyVerified(join(root, row.path), join(bundle, "source", row.path), row.sha256);
    for (const name of ["console-1440.png", "console-390.png", "workbench-1440.png", "workbench-390.png"]) {
      await copyVerified(join(directory, "screenshots", name), join(evidence, "screenshots", name));
    }
  }
  const entries: SourceEntry[] = [];
  const indexFiles = async (dir: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const file = join(dir, name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error("SUBMISSION_SYMLINK_REJECTED");
      if (info.isDirectory()) await indexFiles(file);
      else entries.push({ path: relative(bundle, file).replaceAll("\\", "/"), sha256: sha256(await readFile(file)), bytes: info.size });
    }
  };
  await indexFiles(bundle);
  await save(join(bundle, "FILES.json"), JSON.stringify({ schema: "sha256-file-index-0.1", files: entries }, null, 2));
  await verifySubmissionBundle(bundle);
  let archive: string | null = null;
  if (engineeringReady) {
    try { archive = (await archiveSubmission(directory)).archive; }
    catch { archive = null; }
  }
  const result = { engineeringReady, archiveReady: archive !== null, directory, archive, counts,
    realModelMilestone: "not-verified", modelScopeSubmitted: false };
  await save(join(directory, "delivery.json"), JSON.stringify(result, null, 2));
  return result;
}

if (isCheckEntry(import.meta.url, process.argv[1])) {
  try {
    const { values } = parseArgs({ options: { "browser-channel": { type: "string" }, verify: { type: "string" } }, strict: true });
    if (values.verify) {
      if (values["browser-channel"]) throw new Error("SUBMISSION_ARGUMENTS_INVALID");
      const bundle = await realpath(values.verify);
      assertInside(await realpath(join(process.cwd(), "runs")), bundle);
      console.log(JSON.stringify(await verifySubmissionBundle(bundle)));
    } else {
      const result = await runSubmission(process.cwd(), values["browser-channel"] ?? (process.platform === "win32" ? "msedge" : undefined));
      console.log(JSON.stringify(result, null, 2));
      if (!result.engineeringReady || !result.archiveReady) process.exitCode = 1;
    }
  } catch (error) { console.error(formatError(error, false).join("\n")); process.exitCode = 1; }
}
