import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = join(projectRoot, "packages", "runner", "src", "cli.ts");

interface Run { status: number; stdout: string; stderr: string }

function runCli(args: string[], env: Record<string, string> = {}): Run {
  const result = spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, PLAYRANGER_NO_UTF8: "1", ...env },
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** 堆栈里才会出现的形态；错误提示本身不应该带它。 */
const hasStack = (text: string): boolean => /\n\s+at\s/.test(text);

/** 写进仓库内的 runs/（已在 .gitignore），保证 withinRoot 放行。 */
async function writeRepoRunFile(name: string, content: string): Promise<string> {
  await mkdir(join(projectRoot, "runs"), { recursive: true });
  const rel = join("runs", name);
  await writeFile(join(projectRoot, rel), content);
  return rel;
}

describe("CLI 负例与模糊输入（11-22）", () => {
  test("未知命令 → UNKNOWN_COMMAND，退出码 1，无堆栈", () => {
    const run = runCli(["nonsense"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("错误：UNKNOWN_COMMAND");
    expect(run.stderr).toContain("下一步：");
    expect(hasStack(run.stderr)).toBe(false);
  });

  test("未知选项 → UNKNOWN_OPTION，退出码 1，不崩栈", () => {
    const run = runCli(["doctor", "--nope", "x"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("UNKNOWN_OPTION");
    expect(hasStack(run.stderr)).toBe(false);
  });

  test("缺 --case → CASE_REQUIRED", () => {
    expect(runCli(["replay"]).stderr).toContain("错误：CASE_REQUIRED");
  });

  test("非法 provider / scenario / game / limit", () => {
    expect(runCli(["doctor", "--provider", "gpt"]).stderr).toContain("INVALID_PROVIDER");
    expect(runCli(["explore", "--scenario", "wat"]).stderr).toContain("INVALID_SCENARIO");
    expect(runCli(["explore", "--game", "nope"]).stderr).toContain("UNKNOWN_GAME");
    expect(runCli(["list", "--limit", "0"]).stderr).toContain("INVALID_LIMIT");
  });

  test("clean 的非法数字与重复参数被拒", () => {
    // 空格形式的负数在参数解析层就被拒（Node parseArgs）。
    expect(runCli(["clean", "--days", "-1"]).stderr).toContain("INVALID_ARGUMENT_VALUE");
    // 等号形式能进入业务层，由 clean 自己判范围。
    expect(runCli(["clean", "--days=-1"]).stderr).toContain("INVALID_DAYS");
    expect(runCli(["clean", "--keep=-2"]).stderr).toContain("INVALID_KEEP");
    const dup = runCli(["list", "--limit", "3", "--limit", "5"]);
    expect(dup.status).toBe(1);
    expect(dup.stderr).toContain("INVALID_DUPLICATE_FLAG");
    expect(hasStack(dup.stderr)).toBe(false);
  });

  test("路径越界被判 PATH_OUTSIDE_RUNS", () => {
    const run = runCli(["replay", "--case", "../../Windows/System32"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("PATH_OUTSIDE_RUNS");
  });

  test("缺失证据目录走 INPUT_NOT_FOUND", () => {
    const run = runCli(["report", "--case", "runs/definitely-missing-case"]);
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/INPUT_NOT_FOUND|BUILD_MISMATCH/);
  });

  test("空文件与非法 JSON 输入走 INVALID_JSON_INPUT", async () => {
    const empty = await writeRepoRunFile("_neg_empty.json", "");
    const broken = await writeRepoRunFile("_neg_broken.json", "{ not json");
    try {
      const run = runCli(["check-change", "--contract", empty, "--proposal", broken]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("INVALID_JSON_INPUT");
      expect(hasStack(run.stderr)).toBe(false);
    } finally {
      await rm(join(projectRoot, empty), { force: true });
      await rm(join(projectRoot, broken), { force: true });
    }
  });

  test("超限输入走 JSON_INPUT_TOO_LARGE（默认 256KB）", async () => {
    const big = await writeRepoRunFile("_neg_big.json", "[" + "0,".repeat(200_000) + "0]");
    try {
      const run = runCli(["capture-visual", "--url", "http://127.0.0.1:8170/", "--actions", big]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("JSON_INPUT_TOO_LARGE");
    } finally {
      await rm(join(projectRoot, big), { force: true });
    }
  });

  test("坏配置经 PLAYRANGER_CONFIG 注入 → INVALID_CONFIG*", async () => {
    const broken = await writeRepoRunFile("_neg_cfg_broken.json", "{ oops");
    const wrong = await writeRepoRunFile("_neg_cfg_wrong.json", JSON.stringify({ scenario: "nope" }));
    try {
      const run = runCli(["config"], { PLAYRANGER_CONFIG: join(projectRoot, broken) });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("INVALID_CONFIG_JSON");

      const run2 = runCli(["config"], { PLAYRANGER_CONFIG: join(projectRoot, wrong) });
      expect(run2.status).toBe(1);
      expect(run2.stderr).toContain("INVALID_CONFIG");
    } finally {
      await rm(join(projectRoot, broken), { force: true });
      await rm(join(projectRoot, wrong), { force: true });
    }
  });

  test("visual-review 的 --asset-ledger 在调模型之前就校验哈希", async () => {
    const dir = join(projectRoot, "runs", "_neg_x3_ledger");
    const caseDir = join(projectRoot, "runs", "_neg_x3_case");
    await mkdir(dir, { recursive: true });
    await mkdir(caseDir, { recursive: true });
    await writeFile(join(dir, "ledger.json"), JSON.stringify({ version: "0.1" }));
    await writeFile(join(dir, "ledger.sha256"), `${"0".repeat(64)}\n`);
    try {
      const run = runCli(["visual-review", "--case", "runs/_neg_x3_case",
        "--contract", "examples/design-contract.json", "--asset-ledger", "runs/_neg_x3_ledger"]);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("ASSET_LEDGER_HASH_MISMATCH");
      expect(hasStack(run.stderr)).toBe(false);
      // 台账先于截图与模型：被改过的证据不许拿去给视觉结论背书，也不该白烧一次模型调用。
      expect(run.stderr).not.toContain("visual-evidence.json");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("asset-truth 的草稿出得来，但喂回去会被拒 —— 工具不出批准", async () => {
    const contract = "examples/asset-contract-grid-game.json";
    const draft = runCli(["asset-truth", "--contract", contract, "--approvals-draft", "--json"]);
    expect(draft.status).toBe(1);
    const output = JSON.parse(draft.stdout) as { directory: string; approvalsDraft: string | null };
    expect(output.approvalsDraft).toBeTruthy();
    try {
      const parsed = JSON.parse(await readFile(output.approvalsDraft!, "utf8")) as
        { status: string; approvals: unknown[] };
      expect(parsed.status).toBe("draft");
      expect(parsed.approvals.length).toBeGreaterThan(0);

      const rejected = runCli(["asset-truth", "--contract", contract,
        "--approvals", relative(projectRoot, output.approvalsDraft!)]);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain("APPROVALS_DRAFT_NOT_ACCEPTED");
      expect(hasStack(rejected.stderr)).toBe(false);
    } finally {
      await rm(output.directory, { recursive: true, force: true });
    }
  }, 180_000);

  test("coverage：缺范围、非轨迹文件都拒绝；真实轨迹能出数", async () => {
    expect(runCli(["coverage", "--inputs", "runs"]).stderr).toContain("COVERAGE_SCOPE_REQUIRED");
    const bogus = await writeRepoRunFile("coverage-not-trace.json", "{}");
    try {
      const notTrace = runCli(["coverage", "--scope", "examples/coverage-scope-grid.json", "--inputs", bogus]);
      expect(notTrace.status).toBe(1);
      expect(notTrace.stderr).toContain("COVERAGE_INPUT_NOT_TRACE");

      const dir = join(projectRoot, "runs", "coverage-cli-fixture");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "manifest.json"), JSON.stringify({ buildInfo: { gameId: "grid-fixture" } }));
      await writeFile(join(dir, "result.json"), JSON.stringify({
        status: "DEFECT_CONFIRMED",
        initial: { state: { scenario: "duplicate-reward", player: { x: 1, y: 3 } } },
        steps: [{
          action: { command: "move_east", targetId: null },
          before: { scenario: "duplicate-reward", player: { x: 1, y: 3 } },
          after: { scenario: "duplicate-reward", player: { x: 2, y: 3 } },
        }],
      }));
      try {
        const run = runCli(["coverage", "--scope", "examples/coverage-scope-grid.json",
          "--inputs", "runs/coverage-cli-fixture", "--json"]);
        expect(run.status).toBe(0);
        const output = JSON.parse(run.stdout) as {
          status: string; directory: string; space: { declared: number; visited: number };
        };
        expect(output.status).toBe("covered");
        expect(output.space).toMatchObject({ declared: 59, visited: 2 });
        await rm(output.directory, { recursive: true, force: true });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } finally {
      await rm(join(projectRoot, bogus), { force: true });
    }
  }, 180_000);

  test("impact：缺改动、图外文件都拒绝；真实改动能报出爆破范围", async () => {
    expect(runCli(["impact", "--scope", "examples/impact-scope-playranger.json"]).stderr)
      .toContain("IMPACT_FILES_REQUIRED");
    const ghost = runCli(["impact", "--scope", "examples/impact-scope-playranger.json", "--files", "src/ghost.ts"]);
    expect(ghost.status).toBe(1);
    expect(ghost.stderr).toContain("IMPACT_UNKNOWN_FILE");
    expect(hasStack(ghost.stderr)).toBe(false);

    const run = runCli(["impact", "--scope", "examples/impact-scope-playranger.json",
      "--files", "apps/grid-game/src/scene.ts", "--json"]);
    expect(run.status).toBe(0);
    const output = JSON.parse(run.stdout) as {
      status: string; directory: string; runtime: { ratio: number };
      contracts: { path: string; impacted: boolean }[];
    };
    expect(output.status).toBe("resolved");
    expect(output.runtime.ratio).toBeLessThan(20);
    expect(output.contracts.find(item => item.path.includes("asset-contract-grid-game"))?.impacted).toBe(true);
    await rm(output.directory, { recursive: true, force: true });
  }, 180_000);

  test("帮助与版本不受参数错误影响", () => {
    expect(runCli(["--help"]).status).toBe(0);
    expect(runCli(["--version"]).stdout).toMatch(/\d+\.\d+\.\d+/);
  });
});
