import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { analyzeImpact, buildImpactGraph, runImpact } from "../packages/runner/src/impact.ts";
import { sha256 } from "../packages/runner/src/artifact.ts";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** 造一个最小仓库：文件内容是写死的，断言只依赖这里的结构。 */
function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "playranger-impact-"));
  tempDirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
  }
  return root;
}

const syntheticScope = {
  version: "0.1",
  targetId: "synthetic",
  provenance: "测试用最小仓库：三个模块、两个测试、一份契约。",
  sources: ["src"],
  tests: ["tests"],
  contracts: ["contract.json"],
};

const syntheticFiles = {
  "src/a.ts": "export type T = { n: number };\nexport const v = 1;\n",
  "src/b.ts": "import type { T } from \"./a.ts\";\nexport const b: T = { n: 1 };\n",
  "src/c.ts": "import { v } from \"./a.ts\";\nexport const c = v + 1;\n",
  "tests/b.test.ts": "import { b } from \"../src/b.ts\";\nconsole.log(b);\n",
  "tests/c.test.ts": "import { c } from \"../src/c.ts\";\nconsole.log(c);\n",
  "contract.json": "{ \"targetId\": \"synthetic\", \"sources\": [\"src/c.ts\"] }\n",
};

describe("影响图 / TIA（C9）", () => {
  test("type-only 边只算进类型检查，不算进运行期测试选择", async () => {
    const root = makeRepo(syntheticFiles);
    const report = await analyzeImpact(root, syntheticScope, ["src/a.ts"]);
    expect(report.status).toBe("resolved");
    expect(report.runtime.tests).toEqual(["tests/c.test.ts"]);
    // b.ts 只在类型层依赖 a.ts：它受影响（tsc 会挂），但不该被算成「运行期必须重跑」。
    expect(report.compile.modules).toBeGreaterThanOrEqual(3);
    expect(report.runtime.totalTests).toBe(2);
    expect(report.runtime.ratio).toBe(50);
  });

  test("契约 source 被直接改动时报重跑，间接触及如实说「不重跑」", async () => {
    const root = makeRepo(syntheticFiles);
    const direct = await analyzeImpact(root, syntheticScope, ["src/c.ts"]);
    expect(direct.contracts[0]).toMatchObject({ impacted: true });
    const indirect = await analyzeImpact(root, syntheticScope, ["src/a.ts"]);
    expect(indirect.contracts[0]).toMatchObject({ impacted: false });
    expect(indirect.contracts[0]!.reason).toContain("依赖间接触及");
  });

  test("非字面量 dynamic import 不许猜：记 UNRESOLVED 并要求跑全量", async () => {
    const root = makeRepo({
      ...syntheticFiles,
      "src/d.ts": "export async function load(name: string) {\n  return await import(name);\n}\n",
    });
    const report = await analyzeImpact(root, syntheticScope, ["src/d.ts"]);
    expect(report.status).toBe("unresolved");
    expect(report.fullSuiteRequired).toBe(true);
    expect(report.unresolved[0]).toMatchObject({ kind: "DYNAMIC_IMPORT", line: 2 });
    expect(report.runtime.tests).toEqual([]);
  });

  test("相对导入解析不到 = UNRESOLVED，不是静默丢掉这条边", async () => {
    const root = makeRepo({ ...syntheticFiles, "src/e.ts": "import \"./nope.ts\";\n" });
    const report = await analyzeImpact(root, syntheticScope, ["src/e.ts"]);
    expect(report.unresolved.map(item => item.kind)).toContain("MISSING_MODULE");
    expect(report.fullSuiteRequired).toBe(true);
  });

  test("动态边可以由人补，但补边不压制 UNRESOLVED", async () => {
    const root = makeRepo({
      ...syntheticFiles,
      "src/f.ts": "const name = process.env.MODULE;\nexport const load = () => import(name!);\n",
      "tests/f.test.ts": "import { load } from \"../src/f.ts\";\nconsole.log(load);\n",
    });
    const scope = {
      ...syntheticScope,
      dynamicEdges: [{ from: "src/f.ts", to: "src/c.ts", reason: "运行时按环境变量装配" }],
    };
    const report = await analyzeImpact(root, scope, ["src/c.ts"]);
    // 补的边生效：f.test.ts 因为 f.ts 依赖 c.ts 而被选中。
    expect(report.runtime.tests).toContain("tests/f.test.ts");
    // 但 f.ts 里那句非字面量 import 仍然算静态看不到。
    expect(report.unresolved.some(item => item.file.endsWith("f.ts"))).toBe(true);
  });

  test("图外的文件直接拒绝，不给出「没影响」的假结论", async () => {
    const root = makeRepo(syntheticFiles);
    await expect(analyzeImpact(root, syntheticScope, ["src/ghost.ts"])).rejects.toThrow("IMPACT_UNKNOWN_FILE");
    await expect(analyzeImpact(root, syntheticScope, [])).rejects.toThrow("IMPACT_FILES_REQUIRED");
    const broken = { ...syntheticScope, alwaysRun: ["tests/none.test.ts"] };
    await expect(analyzeImpact(root, broken, ["src/a.ts"])).rejects.toThrow("IMPACT_ALWAYS_RUN_MISSING");
  });

  test("契约文件本身被改动也算影响：检查项必须重跑", async () => {
    const root = makeRepo(syntheticFiles);
    const report = await analyzeImpact(root, syntheticScope, ["contract.json"]);
    expect(report.contracts[0]).toMatchObject({ impacted: true, reason: "契约文件本身被改动" });
  });

  test("产物可核对：report.sha256 与 report.json 一致", async () => {
    const root = makeRepo(syntheticFiles);
    const runsRoot = join(root, "runs");
    mkdirSync(runsRoot, { recursive: true });
    const outcome = await runImpact(runsRoot, root, syntheticScope, ["src/a.ts"]);
    const body = readFileSync(join(outcome.directory, "report.json"), "utf8");
    expect(readFileSync(join(outcome.directory, "report.sha256"), "utf8").trim()).toBe(sha256(body));
    expect(readFileSync(join(outcome.directory, "report.md"), "utf8")).toContain("这份结论覆盖不到什么");
  });

  test("真实仓库：示例范围能建图，且当前闭包是完整的", async () => {
    const raw = JSON.parse(readFileSync(join(projectRoot, "examples/impact-scope-playranger.json"), "utf8")) as unknown;
    const { graph } = await buildImpactGraph(projectRoot, raw);
    expect(graph.files.size).toBeGreaterThanOrEqual(60);
    expect(graph.tests.size).toBeGreaterThanOrEqual(35);
    // 出现非字面量 dynamic import 时这条会红：那时候「漏选 = 0」就不再成立，
    // 必须先把它变成显式边或写进报告，而不是让测试悄悄放过。
    expect(graph.unresolved).toEqual([]);
  });

  test("真实仓库：改协议层的爆破范围远大于改一个场景文件", async () => {
    const raw = JSON.parse(readFileSync(join(projectRoot, "examples/impact-scope-playranger.json"), "utf8")) as unknown;
    const protocol = await analyzeImpact(projectRoot, raw, ["packages/protocol/src/index.ts"]);
    const scene = await analyzeImpact(projectRoot, raw, ["apps/grid-game/src/scene.ts"]);
    expect(protocol.runtime.ratio).toBeGreaterThan(50);
    expect(scene.runtime.ratio).toBeLessThan(20);
    // 改 scene.ts 不重跑任何单元测试也不代表没事：资产契约必须重检。
    expect(scene.contracts.find(item => item.path.endsWith("asset-contract-grid-game.json"))?.impacted).toBe(true);
    expect(protocol.compile.modules).toBeGreaterThan(protocol.runtime.modules);
  });
});
