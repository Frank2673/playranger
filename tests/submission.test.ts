import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { sha256 } from "../packages/runner/src/artifact.ts";
import { inventoryDigest, sourceInventory, submissionEnvironment, submissionGateNames, submissionReady,
  verifySubmissionBundle } from "../packages/runner/src/submission.ts";
import * as submission from "../packages/runner/src/submission.ts";

const temp = () => mkdtemp(join(tmpdir(), "playraanger-submission-"));
const gates = () => submissionGateNames.map(name => ({ name, exitCode: 0, ms: 1, error: null }));
async function bundle() {
  const root = await temp();
  await writeFile(join(root, "REPORT.md"), "fixture only");
  await writeFile(join(root, "FILES.json"), JSON.stringify({ schema: "sha256-file-index-0.1", files: [
    { path: "REPORT.md", sha256: sha256("fixture only"), bytes: 12 },
  ] }));
  return root;
}

describe("submission archive", () => {
  test("creates a readable archive and checksum using Windows-safe relative tar paths", async () => {
    const root = await temp();
    await mkdir(join(root, "bundle"));
    await writeFile(join(root, "bundle", "REPORT.md"), "fixture only");
    const archiveSubmission = (submission as unknown as {
      archiveSubmission: (directory: string) => Promise<{ archive: string; sha256: string }>;
    }).archiveSubmission;
    const result = await archiveSubmission(root);
    expect(result.archive).toBe(join(root, "PlayRaanger-submission.tar.gz"));
    expect((await readFile(result.archive)).length).toBeGreaterThan(0);
    expect(await readFile(`${result.archive}.sha256`, "utf8")).toContain(result.sha256);
  });
});

describe("submission gates", () => {
  test("all required gates and a stable source snapshot are mandatory", () => {
    expect(submissionReady(gates(), true)).toBe(true);
    expect(submissionReady([], true)).toBe(false);
    expect(submissionReady(gates().slice(1), true)).toBe(false);
    expect(submissionReady(gates(), false)).toBe(false);
    expect(submissionReady([...gates(), gates()[0]!], true)).toBe(false);
    const failed = gates(); failed[2]!.exitCode = 1;
    expect(submissionReady(failed, true)).toBe(false);
  });
  test("configured endpoints, external servers and process hooks are not inherited by tests", () => {
    const env = submissionEnvironment("project", {
      PATH: "tools", PLAYRANGER_MODEL_URL: "not-used", PLAYRANGER_MODEL: "not-used",
      PLAYRANGER_TEST_URL: "not-used", PLAYWRIGHT_JSON_OUTPUT_NAME: "old-result", NODE_OPTIONS: "not-used",
    });
    expect(env.PATH).toBe("tools"); expect(env.PLAYRANGER_HOME).toBe("project");
    expect(env.PLAYRANGER_MODEL_URL).toBeUndefined(); expect(env.PLAYRANGER_MODEL).toBeUndefined();
    expect(env.PLAYRANGER_TEST_URL).toBeUndefined(); expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.PLAYWRIGHT_JSON_OUTPUT_NAME).toBeUndefined();
  });
  test("real inventory contains source, lockfile and deployment config, not runs or dependencies", async () => {
    const rows = await sourceInventory(process.cwd());
    expect(rows.some(row => row.path === "package-lock.json")).toBe(true);
    expect(rows.some(row => row.path === "packages/runner/src/submission.ts")).toBe(true);
    expect(rows.some(row => row.path === "Dockerfile")).toBe(true);
    expect(rows.some(row => row.path === "nginx.conf")).toBe(true);
    expect(rows.some(row => row.path === "docker-entrypoint.sh")).toBe(true);
    expect(rows.some(row => row.path === "ms_deploy.json")).toBe(true);
    expect(rows.some(row => row.path === ".dockerignore")).toBe(true);
    expect(rows.some(row => row.path === "public/evidence/normal/actions.jsonl")).toBe(true);
    expect(rows.some(row => /(?:node_modules|^runs\/|\.env|^production\/|\.playrangerrc)/.test(row.path))).toBe(false);
    expect(new Set(rows.map(row => row.path)).size).toBe(rows.length);
    expect(inventoryDigest(rows)).toMatch(/^[a-f0-9]{64}$/);
    expect(inventoryDigest(rows.slice(1))).not.toBe(inventoryDigest(rows));
  });
  test("deployment proxy authorizes writes from same-origin browser requests", async () => {
    const nginx = await readFile(join(process.cwd(), "nginx.conf"), "utf8");
    expect(nginx).toContain("proxy_set_header Origin http://127.0.0.1:4331;");
    expect(nginx).toContain("map $http_sec_fetch_site $playranger_write_site_allowed");
    expect(nginx).toContain("same-origin 1;");
    expect(nginx).toContain("set $playranger_write_allowed $playranger_write_site_allowed;");
    expect(nginx).not.toContain("$http_x_forwarded_proto");
    expect(nginx).not.toContain("$http_origin");
  });
  test("deployment serves local three.js modules with a JavaScript MIME type", async () => {
    const server = await readFile(join(process.cwd(), "packages/runner/src/control-server.ts"), "utf8");
    expect(server).toContain('mjs: "text/javascript; charset=utf-8"');
    expect(server).toContain('mp4: "video/mp4"');
  });
  test("demo player links to the public recording and companion experience", async () => {
    const demo = await readFile(join(process.cwd(), "public/demo.html"), "utf8");
    const consolePage = await readFile(join(process.cwd(), "apps/grid-game/src/console.ts"), "utf8");
    expect(demo).toContain('src="playranger-demo.mp4"');
    expect(demo).toContain('href="companion.html"');
    expect(demo).toContain('href="/"');
    expect(consolePage).toContain('href="/demo.html"');
    expect(consolePage).toContain('href="/companion.html"');
  });
  test("companion removes its fallback overlay after WebGL initializes", async () => {
    const companion = await readFile(join(process.cwd(), "public/companion.html"), "utf8");
    expect(companion).toMatch(/window\.__three_ok=true;\s*document\.getElementById\('fallback'\)\.style\.display='none';/);
  });
  test("source directory links are rejected before traversal", async () => {
    const root = await temp(); const outside = await temp();
    await symlink(outside, join(root, "apps"), process.platform === "win32" ? "junction" : "dir");
    await expect(sourceInventory(root)).rejects.toThrow("SUBMISSION_SYMLINK_REJECTED");
  });
});

describe("independent delivery verification", () => {
  test("valid indexed bundle verifies", async () => {
    expect(await verifySubmissionBundle(await bundle())).toEqual({ verified: true, files: 1 });
  });
  test("bundled source dockerignore verifies without allowing other hidden files", async () => {
    const root = await bundle();
    const content = "node_modules\nruns\n";
    await mkdir(join(root, "source"));
    await writeFile(join(root, "source", ".dockerignore"), content);
    const index = JSON.parse(await readFile(join(root, "FILES.json"), "utf8"));
    index.files.push({ path: "source/.dockerignore", sha256: sha256(content), bytes: Buffer.byteLength(content) });
    await writeFile(join(root, "FILES.json"), JSON.stringify(index));
    expect(await verifySubmissionBundle(root)).toEqual({ verified: true, files: 2 });
    index.files[1].path = "source/.env";
    await writeFile(join(root, "FILES.json"), JSON.stringify(index));
    await expect(verifySubmissionBundle(root)).rejects.toThrow("SUBMISSION_INDEX_INVALID");
  });
  test("tampered content is rejected", async () => {
    const root = await bundle(); await writeFile(join(root, "REPORT.md"), "changed data");
    await expect(verifySubmissionBundle(root)).rejects.toThrow("SUBMISSION_FILE_MISMATCH");
  });
  test("unindexed files cannot be smuggled into a verified bundle", async () => {
    const root = await bundle(); await writeFile(join(root, "extra.txt"), "extra");
    await expect(verifySubmissionBundle(root)).rejects.toThrow("SUBMISSION_UNINDEXED_FILE");
  });
  test("traversal and private-file entries are rejected before access", async () => {
    for (const path of ["../outside.txt", "source/.env", "source/credentials.json", "C:/outside.txt", "source//file.ts"]) {
      const root = await bundle();
      await writeFile(join(root, "FILES.json"), JSON.stringify({ schema: "sha256-file-index-0.1", files: [
        { path, sha256: "0".repeat(64), bytes: 0 },
      ] }));
      await expect(verifySubmissionBundle(root)).rejects.toThrow();
    }
  });
  test("duplicate entries cannot hide a missing file", async () => {
    const root = await bundle();
    const index = JSON.parse(await readFile(join(root, "FILES.json"), "utf8"));
    index.files.push(index.files[0]);
    await writeFile(join(root, "FILES.json"), JSON.stringify(index));
    await expect(verifySubmissionBundle(root)).rejects.toThrow("SUBMISSION_INDEX_INVALID");
  });
  test("linked parent directory is rejected", async () => {
    const root = await temp(); const outside = await temp();
    await writeFile(join(outside, "file.txt"), "a");
    await symlink(outside, join(root, "source"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(root, "FILES.json"), JSON.stringify({ schema: "sha256-file-index-0.1", files: [
      { path: "source/file.txt", sha256: sha256("a"), bytes: 1 },
    ] }));
    await expect(verifySubmissionBundle(root)).rejects.toThrow("SUBMISSION_SYMLINK_REJECTED");
  });
});
