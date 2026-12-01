import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { GameSession } from "../../sdk-web/src/index.ts";
import { defaultGameId, gameRules, games } from "./games.ts";
import { runCampaign, runEpisode } from "./episode.ts";
import { BaselinePlanner } from "./policy.ts";
import { LocalModelClient, modelOptionsFromEnv } from "./model-client.ts";
import { modelBuildHash, readArtifact, readArtifactBuildInfo, withinRoot, writeArtifact } from "./artifact.ts";
import { collectBuildInfo } from "./build-info.ts";
import { replay } from "./replay.ts";
import { proposeRepair, readSourceReproId, validateRepair } from "./repair.ts";
import { runL6 } from "./l6.ts";
import { runReproReplay } from "./repro-replay.ts";
import { runReproMinimize, runReproMinimizeDeep } from "./minimize.ts";
import { promoteRepro, verifyPromoted } from "./promote.ts";
import { runIngest } from "./ingest.ts";
import { runAssetClosure } from "./asset-closure.ts";
import { runPreflightRules } from "./preflight-rules.ts";
import { runPreflightBudget } from "./preflight-budget.ts";
import { runPreflightDiff } from "./preflight-diff.ts";
import { runPreflightSuite } from "./preflight-suite.ts";
import { snapshotIfChanged, undoLast } from "./memory-undo.ts";
import { runWatch } from "./watch.ts";
import { applyGc } from "./vault-gc.ts";
import { runMatrix } from "./matrix.ts";
import { runStructureCheck } from "./structure.ts";
import { runPerfGate } from "./perf-gate.ts";
import { runGlyphAudit } from "./glyph-audit.ts";
import { runContrastAudit } from "./contrast.ts";
import { runPseudoAudit } from "./pseudo-locale.ts";
import { runDashboard } from "./dashboard.ts";
import { runValue } from "./value.ts";
import { listChains, runReview } from "./review.ts";
import { readLedgerFile } from "./dashboard.ts";
import { EXTERNAL_EXECUTION_DISCLAIMER, runImport } from "./import-probe.ts";
import { runExternalSession } from "./external-session.ts";
import { runDerive } from "./derive.ts";
import { buildDossier } from "./dossier.ts";
import { checkSGLang } from "./preflight.ts";
import { evaluateSGLang } from "./evaluation.ts";
import { captureGame, boundedJson, loadReviewImages } from "./visual-evidence.ts";
import { DesignContractSchema } from "./design-contract.ts";
import { reviewImages, visualMarkdown, type VisualReviewResult } from "./visual-review.ts";
import { crossCheckClaims, crossCheckMarkdown, crossCheckSummaryLine } from "./cross-check.ts";
import { assessChange } from "./change-guard.ts";
import { runTuning } from "./tuning.ts";
import { verifyDeterminism } from "./determinism.ts";
import { VERSION, usageText } from "./usage.ts";
import { listRuns } from "./runs-index.ts";
import { reflect, reflectionMarkdown, writeReflection } from "./reflect.ts";
import { explainDemo, explainDeterminism, explainEpisode, explainTuning } from "./explain.ts";
import { encodingHint, ensureUtf8Console } from "./console.ts";
import { PROTOCOL_VERSION } from "../../protocol/src/index.ts";
import { resolveRoot } from "./root.ts";
import { loadConfig } from "./config.ts";
import { runsRoot } from "./paths.ts";
import { cleanRuns } from "./clean.ts";
import { SessionService } from "./session-service.ts";
import { buildLinkage, listSessionIds, writeLinkage, type LinkageDoc } from "./linkage.ts";
import { errorHelp, formatError } from "./errors.ts";
import { runPatrol, readPatrol, checkPatrolPlan, checkPatrolBaseline } from "./patrol.ts";
import { PatrolPlanSchema } from "./patrol-schema.ts";
import { runAssetTruth, readAssetLedger, UNVERIFIED_VERDICTS } from "./asset-truth.ts";
import { runVisualAgentCommand, VisualAgentCommandError } from "./visual-agent/command.ts";
import { runVisualMatrixCommand, visualMatrixExitCode } from "./visual-agent/matrix-command.ts";
import {
  checkRatchet, draftApprovals, localDay, ratchetMarkdown, ratchetSummaryLine, type RatchetReport,
} from "./asset-ratchet.ts";
import { assetMarkdown, assetSummaryLine, ASSET_CHECK_BUDGET_MS } from "./asset-report.ts";
import { collectCoverageInputs, coverageSummaryLine, runCoverage } from "./coverage.ts";
import { impactSummaryLine, runImpact } from "./impact.ts";
import { listDocumentSnapshots, snapshotDocuments, restoreDocumentCopy, readProjectMemory, rememberPatrol } from "./document-vault.ts";
import * as z from "zod";

// 全局安装后也要把 runs/ 落到当前 checkout，而不是 node_modules（PLAYRANGER_HOME 可覆盖）。
const root = resolveRoot();

function argumentError(error: unknown): Error {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") return new Error("INVALID_ARGUMENT_VALUE");
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") return new Error("UNKNOWN_OPTION");
  return new Error("INVALID_ARGUMENT");
}

/**
 * parseArgs 抛的是 Node 内部错误（带原始堆栈，且发生在主 try 之前）。
 * 这里统一转成具名错误码，让参数错误也走「错误 + 下一步」，不崩栈。
 */
function parseCliArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        provider: { type: "string" },
        game: { type: "string" },
        case: { type: "string" },
        scenario: { type: "string" },
        url: { type: "string" },
        task: { type: "string" },
        fixture: { type: "string" },
        target: { type: "string" },
        output: { type: "string" },
        windows: { type: "boolean", default: false },
        "window-title": { type: "string" },
        "region-json": { type: "string" },
        "browser-channel": { type: "string" },
        headed: { type: "boolean", default: false },
        "max-actions": { type: "string" },
        "max-frames": { type: "string" },
        contract: { type: "string" },
        actions: { type: "string" },
        ready: { type: "string" },
        proposal: { type: "string" },
        plan: { type: "string" },
        baseline: { type: "string" },
        current: { type: "string" },
        approvals: { type: "string" },
        "approvals-draft": { type: "boolean", default: false },
        scope: { type: "string" },
        inputs: { type: "string" },
        "asset-ledger": { type: "string" },
        "project-id": { type: "string" },
        "project-root": { type: "string" },
        files: { type: "string" },
        snapshot: { type: "string" },
        repeats: { type: "string", default: "1" },
        "max-evaluations": { type: "string" },
        mode: { type: "string" },
        candidates: { type: "string" },
        minimized: { type: "string" },
        scan: { type: "string" },
        rules: { type: "string" },
        "max-seconds": { type: "string" },
        "index-package-cache": { type: "boolean", default: false },
        seed: { type: "string" },
        arm: { type: "string" },
        games: { type: "string" },
        seeds: { type: "string" },
        providers: { type: "string" },
        resume: { type: "boolean", default: false },
        limit: { type: "string" },
        project: { type: "string" },
        build: { type: "string" },
        chain: { type: "string" },
        record: { type: "string" },
        id: { type: "string" },
        session: { type: "string" },
        all: { type: "boolean", default: false },
        state: { type: "string" },
        "include-sessions": { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        days: { type: "string" },
        keep: { type: "string" },
        yes: { type: "boolean", default: false },
        apply: { type: "boolean", default: false },
        seconds: { type: "string" },
        to: { type: "string" },
        platforms: { type: "string" },
        input: { type: "string" },
        charset: { type: "string" },
        source: { type: "string" },
        out: { type: "string" },
        timeout: { type: "string" },
        steps: { type: "string" },
        "time-ms": { type: "string" },
        "health-only": { type: "boolean", default: false },
        "make-repro": { type: "boolean", default: false },
        once: { type: "boolean", default: false },
        rebuild: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        verbose: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    for (const line of formatError(argumentError(error), false)) console.error(line);
    process.exit(["visual-agent", "visual-matrix"].includes(process.argv[2] ?? "") ? 3 : 1);
  }
}

const { values, positionals } = parseCliArgs();
try {
  // Windows 上先把控制台切到 UTF-8，否则中文会乱码、换行还会被吃掉（可用 PLAYRANGER_NO_UTF8=1 关闭）。
  ensureUtf8Console();
  // 重复标量参数直接拒绝：parseArgs 会静默取最后一个，容易造成「我明明写了」的错觉。
  const scalarFlags = ["provider", "game", "case", "scenario", "url", "contract",
    "actions", "ready", "proposal", "repeats", "seed", "limit", "days", "keep",
    "plan", "baseline", "approvals", "project-id", "project-root", "files", "snapshot",
    "scope", "inputs", "out", "project", "build", "chain", "record", "id", "session", "state",
    "steps", "time-ms"];
  const flagCounts = new Map<string, number>();
  for (const arg of process.argv.slice(2)) {
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2).split("=")[0]!;
    if (scalarFlags.includes(name)) flagCounts.set(name, (flagCounts.get(name) ?? 0) + 1);
  }
  if ([...flagCounts.values()].some(count => count > 1) && positionals[0] !== "visual-agent") throw new Error("INVALID_DUPLICATE_FLAG");
  const command = positionals[0] ?? "doctor";
  const showHelp = values.help || command === "help";
  const showVersion = values.version || command === "version";
  if (showHelp) {
    console.log(usageText);
  } else if (showVersion) {
    console.log(VERSION);
  } else {
  // 配置优先级：CLI 参数 > .playrangerrc.json > 内置默认（非法配置直接报错，不静默回落）。
  const loaded = loadConfig(root);
  const settings = {
    provider: values.provider ?? loaded.config.provider ?? "baseline",
    gameId: values.game ?? loaded.config.game ?? defaultGameId,
    scenario: values.scenario ?? loaded.config.scenario ?? "duplicate-reward",
    budgets: loaded.config.budgets ?? {},
    runsDir: loaded.config.runsDir,
    runsRoot: runsRoot(root, loaded.config.runsDir),
  };
  if (command !== "visual-agent" && !["baseline", "model"].includes(settings.provider)) throw new Error("INVALID_PROVIDER");
  if (command === "patrol" && values["dry-run"]) {
    // 预检不启动浏览器：把「跑 30 秒才发现计划写错了」变成「立刻知道」。
    if (!values.plan) throw new Error("PATROL_PLAN_REQUIRED");
    const check = checkPatrolPlan(await boundedJson(await withinRoot(root, values.plan)), values.url);
    // 基线不可对照是真跑必然失败的情形，所以预检就要说出来，而不是让人白跑一次。
    const baselineCheck = values.baseline ? {
      path: values.baseline,
      problems: checkPatrolBaseline(check, await readPatrol(await withinRoot(settings.runsRoot, resolve(root, values.baseline)))),
    } : null;
    if (!values.json) {
      console.log("# 巡检计划预检（未启动浏览器）");
      console.log(`  目标：${check.targetId}（${check.targetKind}）构建：${check.buildLabel}`);
      console.log(`  地址：${check.url.href}${check.url.queryKeys.length ? `  query=${check.url.queryKeys.join(",")}` : ""}`);
      console.log(`  步骤 ${check.actionCount} 条，其中断言 ${check.assertionCount} 条；预算 ${check.timeoutMs}ms，固定 wait ${check.declaredWaitMs}ms，余量 ${check.budgetHeadroomMs}ms。`);
      console.log(`  帧时间道：${check.perf ? `开（sampleMs=${check.perf.sampleMs}，预算 ${check.perf.frameBudgetMs ?? "未声明"}ms）` : "关"}`);
      console.log(`  报错原文：console=${check.capture.consoleText} pageerror=${check.capture.pageErrorText}`);
      console.log(`  计划哈希：${check.planSha256}`);
      if (check.warnings.length === 0) console.log("  没有预检警告。");
      for (const warning of check.warnings) console.log(`  警告：${warning}`);
      if (baselineCheck) {
        console.log(baselineCheck.problems.length === 0
          ? `  基线 ${baselineCheck.path}：可以对照。`
          : `  基线 ${baselineCheck.path}：不能对照。`);
        for (const problem of baselineCheck.problems) console.log(`    - ${problem}`);
      }
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({ ...check, baseline: baselineCheck }, null, 2));
    // 警告不置红（提醒不是阻断）；基线不可对照置红，因为真跑一定抛 PATROL_BASELINE_INCOMPATIBLE/INCOMPLETE。
    if (baselineCheck?.problems.length) process.exitCode = 1;
  } else if (command === "patrol") {
    if (!values.plan) throw new Error("PATROL_PLAN_REQUIRED");
    const rawPlan = await boundedJson(await withinRoot(root, values.plan));
    // --url 覆盖后必须重新过一遍 Schema：旧写法只替换字段，等于让覆盖值绕过校验。
    const plan = PatrolPlanSchema.parse(values.url ? { ...PatrolPlanSchema.parse(rawPlan), url: values.url } : rawPlan);
    const baseline = values.baseline
      ? await readPatrol(await withinRoot(settings.runsRoot, resolve(root, values.baseline))) : undefined;
    if (Boolean(values["project-id"]) !== Boolean(values["project-root"])) throw new Error("VAULT_PROJECT_REQUIRED");
    if (values["project-id"] && plan.targetId !== values["project-id"]) throw new Error("VAULT_PROJECT_MISMATCH");
    const outcome = await runPatrol(settings.runsRoot, plan, baseline);
    if (values["project-id"] && values["project-root"]) await rememberPatrol(
      join(root, ".playraanger-local"), resolve(root, values["project-root"]),
      values["project-id"], basename(outcome.directory), outcome.result);
    const summary = outcome.result;
    if (!values.json) {
      console.log(`# 巡检 ${summary.targetId}（${summary.targetKind}）构建 ${summary.buildLabel}`);
      console.log(`  结论：${summary.status}；断言 ${summary.assertionsExecuted} 条；步骤 ${summary.actions.length} 条；耗时 ${summary.elapsedMs}ms。`);
      console.log(`  异常条目 ${summary.findings.length} 条（报错类 ${summary.errorClasses ?? 0} 类，原始事件 ${summary.findings.reduce((sum, item) => sum + item.occurrences, 0)} 次）。`);
      for (const finding of summary.findings) {
        console.log(`    [${finding.severity}] ${finding.code} @ ${finding.location} ×${finding.occurrences}`);
        if (finding.excerpt) console.log(`        摘要：${finding.excerpt}`);
      }
      if (summary.runtime) {
        console.log(`  运行期：canvas=${summary.runtime.canvas} webgl=${summary.runtime.webglAvailable}`
          + ` 上下文丢失=${summary.runtime.webglContextLost} 软件光栅化=${summary.runtime.gpu.software}`);
      }
      if (summary.perf) {
        console.log(`  帧时间：p50=${summary.perf.p50Ms}ms p95=${summary.perf.p95Ms}ms max=${summary.perf.maxMs}ms`
          + ` 卡顿=${summary.perf.stallCount} 长任务=${summary.perf.longTaskCount} 硬件可解释=${summary.perf.hardwareRepresentative}`);
      }
      if (summary.comparison.status === "compared") {
        console.log(`  基线：新增 ${summary.comparison.introduced.length}，持续 ${summary.comparison.persistent.length}，本次未再观察到 ${summary.comparison.notObservedThisRun.length}。`);
        const perf = summary.comparison.perf;
        if (perf) console.log(`  帧时间对照：${perf.status}${perf.reason ? ` —— ${perf.reason}` : ` —— ${perf.baselineP95Ms}ms → ${perf.currentP95Ms}ms（${perf.ratio}×）`}`);
      }
      console.log(`  产物：${outcome.directory}`);
      console.log("  模型调用：0；未修改游戏源码。");
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({
      tool: "PlayRaanger", directory: outcome.directory, targetId: summary.targetId,
      targetKind: summary.targetKind, status: summary.status,
      actions: summary.actions.length, assertions: summary.assertionsExecuted,
      findings: summary.findings.length, errorClasses: summary.errorClasses ?? 0,
      findingsTruncated: Boolean(summary.coverage.findingsTruncated),
      runtime: summary.runtime ?? null, perf: summary.perf ?? null,
      comparison: summary.comparison,
      modelCalled: false, sourceModified: false,
    }, null, 2));
    if (summary.status !== "checks-passed") process.exitCode = 1;
  } else if (command === "memory-gc") {
    if (!values["project-id"] || !values["project-root"]) throw new Error("VAULT_PROJECT_REQUIRED");
    const projectRoot = resolve(root, values["project-root"]);
    const vaultRoot = join(root, ".playraanger-local");
    const result = await applyGc(vaultRoot, projectRoot, values["project-id"], {
      keep: values.keep ? Number(values.keep) : undefined,
      yes: values.yes === true,
    });
    console.log(JSON.stringify({
      total: result.total, keep: result.keep,
      deleteSnapshots: result.deleteSnapshots.length,
      deleteObjects: result.deleteObjects.length,
      bytesFreed: result.bytesFreed,
      applied: result.applied,
    }, null, 2));
  } else if (["memory-auto", "memory-undo", "memory-watch"].includes(command)) {
    if (!values["project-id"] || !values["project-root"]) throw new Error("VAULT_PROJECT_REQUIRED");
    if (!values.files) throw new Error("VAULT_FILES_REQUIRED");
    const projectRoot = resolve(root, values["project-root"]);
    const projectId = values["project-id"];
    const vaultRoot = join(root, ".playraanger-local");
    const names = values.files.split(",").map(item => item.trim()).filter(Boolean);
    if (command === "memory-auto") {
      console.log(JSON.stringify(await snapshotIfChanged(vaultRoot, projectRoot, projectId, names), null, 2));
    } else if (command === "memory-watch") {
      const result = await runWatch(vaultRoot, projectRoot, projectId, names, {
        seconds: values.seconds ? Number(values.seconds) : undefined,
        once: values.once === true,
      }, root, settings.runsDir);
      console.log(JSON.stringify({
        directory: result.directory, baseline: result.baseline,
        polls: result.polls, elapsedMs: result.elapsedMs, events: result.events.length,
      }, null, 2));
      if (result.events.length > 0) process.exitCode = 1;
    } else {
      const result = await undoLast(vaultRoot, projectRoot, projectId, names, {
        apply: values.apply === true,
        to: values.to === "latest" ? "latest" : "parent",
      });
      console.log(JSON.stringify(result, null, 2));
      if (result.refused.length > 0) process.exitCode = 1;
    }
  } else if (["docs-snapshot", "docs-history", "docs-restore-copy", "project-memory"].includes(command)) {
    if (!values["project-id"] || !values["project-root"]) throw new Error("VAULT_PROJECT_REQUIRED");
    const projectRoot = resolve(root, values["project-root"]);
    const projectId = values["project-id"];
    const vaultRoot = join(root, ".playraanger-local");
    if (command === "docs-snapshot") {
      if (!values.files) throw new Error("VAULT_FILES_REQUIRED");
      console.log(JSON.stringify(await snapshotDocuments(vaultRoot, projectRoot, projectId, values.files.split(",")), null, 2));
    } else if (command === "docs-history") {
      console.log(JSON.stringify(await listDocumentSnapshots(vaultRoot, projectRoot, projectId), null, 2));
    } else if (command === "docs-restore-copy") {
      if (!values.snapshot) throw new Error("VAULT_SNAPSHOT_REQUIRED");
      console.log(JSON.stringify(await restoreDocumentCopy(vaultRoot, projectRoot, projectId, values.snapshot), null, 2));
    } else {
      console.log(JSON.stringify({ projectId, source: "tool-observed", modelTraining: false,
        entries: await readProjectMemory(vaultRoot, projectRoot, projectId) }, null, 2));
    }
  } else if (command === "config") {
    console.log(JSON.stringify({
      path: loaded.path, found: loaded.path !== null, config: loaded.config,
      effective: settings,
      sources: {
        provider: values.provider ? "cli" : loaded.config.provider ? "config" : "default",
        game: values.game ? "cli" : loaded.config.game ? "config" : "default",
        scenario: values.scenario ? "cli" : loaded.config.scenario ? "config" : "default",
        budgets: loaded.config.budgets ? "config" : "default",
      },
    }, null, 2));
  } else if (command === "errors") {
    const rows = Object.keys(errorHelp).sort().map(code => ({ code, hint: errorHelp[code]! }));
    if (values.json) {
      console.log(JSON.stringify(rows, null, 2));
    } else {
      console.log(`# 错误码表（${rows.length} 条；加 --json 输出机器可读）`);
      for (const row of rows) console.log(`${row.code.padEnd(44)} ${row.hint}`);
    }
  } else if (command === "doctor") {
    console.log(JSON.stringify({
      product: "PlayRaanger",
      projectBoundary: { contestEntry: "PlayRaanger", fixture: "Grid Lab", optionalExternalGame: "Regex Realm; separate project" },
      node: process.version, root, protocol: PROTOCOL_VERSION,
      adapter: defaultGameId,
      games: Object.keys(games),
      config: {
        path: loaded.path, found: loaded.path !== null,
        provider: settings.provider, game: settings.gameId,
        scenario: settings.scenario, budgets: settings.budgets,
      },
      capabilities: {
        playable: true,
        observable: true,
        deterministicReplay: true,
        parameterizable: false,
        repairable: "bounded-recipe",
        platforms: ["webgl"],
        notes: "grid fixture only; RegexRealm adapter not yet wired",
      },
      modelConfigured: Boolean(process.env.PLAYRANGER_MODEL_URL && process.env.PLAYRANGER_MODEL),
      dgxVerified: false,
      visionReview: {
        adapterImplemented: true,
        configured: Boolean(process.env.PLAYRANGER_VISION_MODEL_URL && process.env.PLAYRANGER_VISION_MODEL),
        realModelVerified: false,
        modifiesGame: false,
      },
      autonomousRepair: "bounded recipe selection only",
    }, null, 2));
  } else if (command === "preflight" || command === "evaluate-model") {
    const configured = Boolean(process.env.PLAYRANGER_MODEL_URL && process.env.PLAYRANGER_MODEL);
    const options = configured ? modelOptionsFromEnv() : undefined;
    if (command === "preflight") {
      const result = await checkSGLang(options);
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== "ready") process.exitCode = 1;
    } else {
      const result = await evaluateSGLang(root, options, Number(values.repeats), settings.runsDir);
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== "completed" || result.rows.some(row => row.status === "failed")) process.exitCode = 1;
    }
  } else if (command === "capture-visual") {
    if (!values.url) throw new Error("EXPLICIT_GAME_URL_REQUIRED");
    const actions = values.actions ? await boundedJson(await withinRoot(root, values.actions)) : [];
    const directory = await captureGame(settings.runsRoot, values.url, actions, values.ready);
    console.log(JSON.stringify({ directory, modelCalled: false, gameAssetsModified: false }, null, 2));
  } else if (command === "visual-agent") {
    const result = await runVisualAgentCommand(process.argv.slice(2), root);
    if (values.json) {
      console.log(JSON.stringify({
        directory: result.directory, exitCode: result.exitCode, report: result.report,
        pageErrors: result.pageErrors, diagnostics: result.diagnostics,
      }, null, 2));
    } else {
      console.log(`# 纯视觉试玩：${result.report.status}`);
      console.log(`  原因：${result.report.reason}`);
      console.log(`  动作 ${result.report.actions}；帧 ${result.readings.length}；页面错误 ${result.pageErrors.length}。`);
      console.log(`  产物：${result.directory}（report.json / report.md / actions.jsonl / frames / manifest.json）`);
    }
    process.exitCode = result.exitCode;
  } else if (command === "visual-matrix") {
    const report = await runVisualMatrixCommand(process.argv.slice(2), root);
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`# 视觉 A/B 矩阵：${report.validPairs} 有效配对 / ${report.invalidPairs} 无效 / ${report.incompletePairs} 未完成`);
      console.log(`  计划 ${report.plannedRuns}；执行 ${report.executedRuns}；复用 ${report.resumedRuns}${report.stopped ? "；已停止" : ""}。`);
      console.log(`  产物：${report.outputDir}（matrix.json / summary.json / summary.md）`);
    }
    process.exitCode = visualMatrixExitCode(report);
  } else if (command === "visual-review") {
    if (!values.case || !values.contract) throw new Error("CASE_AND_DESIGN_CONTRACT_REQUIRED");
    const directory = await withinRoot(settings.runsRoot, resolve(root, values.case));
    const contract = DesignContractSchema.parse(await boundedJson(await withinRoot(root, values.contract)));
    // 台账在调模型之前读：哈希不对就当场失败，不白烧一次模型调用。
    const ledger = values["asset-ledger"]
      ? await readAssetLedger(await withinRoot(settings.runsRoot, resolve(root, values["asset-ledger"]))) : null;
    const knownObjectIds = ledger ? ledger.rows.map(row => row.objectId) : [];
    const images = await loadReviewImages(directory, contract);
    const output = join(directory, `review-${randomUUID()}`);
    await mkdir(output);
    await writeFile(join(output, "contract.json"), JSON.stringify(contract, null, 2), { flag: "wx" });
    let result: VisualReviewResult | null = null;
    try {
      const client = new LocalModelClient({ ...modelOptionsFromEnv("vision"), onAudit: event =>
        appendFile(join(output, "model-calls.jsonl"), JSON.stringify(event) + "\n") });
      result = await reviewImages(client, contract, images, knownObjectIds);
      await writeFile(join(output, "review.json"), JSON.stringify(result, null, 2), { flag: "wx" });
    } catch {
      result = null;
    }
    if (result) {
      // X3 只分类不调模型；它失败不能被误报成「模型未配置」，所以单独一段。
      const cross = crossCheckClaims(result.review, {
        targetId: contract.gameId, visionSource: result.provider, ledger,
      });
      await writeFile(join(output, "cross-check.json"), JSON.stringify(cross, null, 2), { flag: "wx" });
      await writeFile(join(output, "report.md"), visualMarkdown(result) + "\n" + crossCheckMarkdown(cross), { flag: "wx" });
      console.log(JSON.stringify({ directory: output, status: result.status,
        crossCheck: cross.summary, automaticChanges: false }, null, 2));
      if (!values.json) {
        console.log(crossCheckSummaryLine(cross));
        if (!ledger) console.log("  未提供 --asset-ledger：所有视觉结论一律判「佐证不了」，因为本次没有任何工具级证据。");
        console.log("");
      }
    } else {
      await writeFile(join(output, "report.md"),
        "# 视觉测试未完成\n\n截图与设计契约已保留，但视觉模型未配置、不可用或输出未通过校验。"
        + "\n\n没有用几何检查替代 VLM，也没有编造“看到了什么”。没有改动游戏。\n", { flag: "wx" });
      console.log(JSON.stringify({ directory: output, status: "blocked", automaticChanges: false }, null, 2));
      process.exitCode = 1;
    }
  } else if (command === "check-change") {
    if (!values.contract || !values.proposal) throw new Error("CONTRACT_AND_PROPOSAL_REQUIRED");
    const contract = DesignContractSchema.parse(await boundedJson(await withinRoot(root, values.contract)));
    const proposal = z.object({
      changes: z.array(z.object({
        path: z.string().max(240), before: z.string().max(262144), after: z.string().max(262144),
      }).strict()).max(30),
      checks: z.array(z.object({
        id: z.string().max(120), before: z.enum(["pass", "fail", "not-run"]), after: z.enum(["pass", "fail", "not-run"]),
      }).strict()).max(100),
    }).strict().parse(await boundedJson(await withinRoot(root, values.proposal), 2_000_000));
    const result = assessChange(contract, proposal.changes, proposal.checks);
    console.log(JSON.stringify({ ...result, evidenceTrust: "caller-supplied-checks; not independent proof" }, null, 2));
    if (result.status === "blocked") process.exitCode = 1;
  } else if (command === "asset-truth") {
    if (!values.contract) throw new Error("ASSET_CONTRACT_REQUIRED");
    if (values.approvals && values["approvals-draft"]) {
      throw new Error("APPROVALS_AND_DRAFT_CONFLICT: 一次只做一件事 —— 要么核对既有批准，要么出草稿。");
    }
    const rawContract = await boundedJson(await withinRoot(root, values.contract));
    const baseline = values.baseline
      ? await readAssetLedger(await withinRoot(settings.runsRoot, resolve(root, values.baseline))) : undefined;
    const outcome = await runAssetTruth(settings.runsRoot, rawContract, { root, baseline });
    const ledger = outcome.ledger;
    const ratchetInput = { targetId: ledger.targetId, contractSha256: ledger.contractSha256, rows: ledger.rows };
    let ratchet: RatchetReport | null = null;
    let draftPath: string | null = null;
    // 先核对批准文件再写报告：批准有问题时不该留下一份看起来完整的报告。
    if (values.approvals) {
      ratchet = checkRatchet(ratchetInput, await boundedJson(await withinRoot(root, values.approvals)));
      await writeFile(join(outcome.directory, "ratchet.json"), JSON.stringify(ratchet, null, 2), { flag: "wx" });
    }
    if (values["approvals-draft"]) {
      draftPath = join(outcome.directory, "approvals.draft.json");
      await writeFile(draftPath, JSON.stringify(draftApprovals(ratchetInput, localDay()), null, 2), { flag: "wx" });
    }
    await writeFile(join(outcome.directory, "report.md"),
      assetMarkdown(ledger) + (ratchet ? `\n${ratchetMarkdown(ratchet)}\n` : ""), { flag: "wx" });
    if (!values.json) {
      console.log(`# 资产真值台账 ${ledger.targetId}（${ledger.targetKind}，引擎道 ${ledger.engine}）`);
      console.log(`  ${assetSummaryLine(ledger)}`);
      for (const row of ledger.rows) {
        const mark = row.contractViolated ? "FAIL" : UNVERIFIED_VERDICTS.includes(row.verdict) ? "UNVERIFIED" : "PASS";
        const at = row.nearestCall ? ` @ ${row.nearestCall.file}:${row.nearestCall.line} ${row.nearestCall.call}()` : "";
        console.log(`    [${mark}] ${row.objectId} → ${row.verdict}${at}`);
        if (row.contractViolated) console.log(`        ${row.conclusion}`);
      }
      const grounded = ledger.grounding.nameLevel.filter(item => item.grounded).length;
      console.log(`  接地：T1 名字 ${grounded}/${ledger.grounding.nameLevel.length}；T2/T3 不可用 → GROUNDING_UNAVAILABLE，接地道已停止，不从像素猜对象。`);
      if (ledger.comparison) {
        console.log(ledger.comparison.comparable
          ? `  基线：退化 ${ledger.comparison.degraded.length}，改善 ${ledger.comparison.improved.length}，新增 ${ledger.comparison.added.length}，移除 ${ledger.comparison.removed.length}。`
          : `  基线：不可对照 —— ${ledger.comparison.reason}`);
      }
      if (ledger.elapsedMs > ASSET_CHECK_BUDGET_MS) {
        console.log(`  超预算：本次 ${ledger.elapsedMs}ms > 判据 ${ASSET_CHECK_BUDGET_MS}ms；缩小 sources 或 objects。`);
      }
      if (ratchet) console.log(ratchetSummaryLine(ratchet));
      if (draftPath) console.log(`  草稿：${draftPath}（不是批准；必须由人补 reason/owner/expiresOn 并改 status）`);
      console.log(`  产物：${outcome.directory}（含 report.md / ledger.json / ledger.sha256${ratchet ? " / ratchet.json" : ""}）`);
      console.log("  模型调用：0；未修改游戏源码与素材。");
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({
      tool: "PlayRaanger", directory: outcome.directory, targetId: ledger.targetId,
      targetKind: ledger.targetKind, engine: ledger.engine, status: ledger.status,
      contractSha256: ledger.contractSha256, summary: ledger.summary,
      rows: ledger.rows.map(row => ({ objectId: row.objectId, verdict: row.verdict,
        contractViolated: row.contractViolated, asset: row.resolvedAsset?.diskPath ?? null,
        at: row.nearestCall ? `${row.nearestCall.file}:${row.nearestCall.line}` : null })),
      grounding: { nameLevelCoverage: ledger.grounding.nameLevelCoverage,
        screenLevel: false, engineLevel: false, halted: ledger.grounding.halted },
      findings: ledger.findings.map(finding => ({ code: finding.code, severity: finding.severity,
        objectId: finding.objectId, location: finding.location })),
      comparison: ledger.comparison, elapsedMs: ledger.elapsedMs,
      ratchet: ratchet ? { status: ratchet.status, counts: ratchet.counts, blocking: ratchet.blocking } : null,
      approvalsDraft: draftPath,
      modelCalled: false, sourceModified: false,
    }, null, 2));
    // 有批准文件时由棘轮裁决通过与否；但「查不了」始终置红 —— 欠债可以认，不知道不能认。
    if (ratchet ? ratchet.blocking || ratchet.counts.unverified > 0 : ledger.status !== "wired") {
      process.exitCode = 1;
    }
  } else if (command === "coverage") {
    if (!values.scope) throw new Error("COVERAGE_SCOPE_REQUIRED");
    if (!values.inputs) throw new Error("COVERAGE_INPUTS_REQUIRED");
    const scope = await boundedJson(await withinRoot(root, values.scope));
    const collected = await Promise.all(values.inputs.split(",").map(async input => {
      const path = await withinRoot(root, input.trim());
      return collectCoverageInputs(path);
    }));
    const inputs = collected.flatMap(item => item.inputs);
    const skipped = collected.flatMap(item => item.skipped);
    const ignoredDirs = collected.reduce((sum, item) => sum + item.ignoredDirs, 0);
    const outcome = await runCoverage(settings.runsRoot, scope, inputs, { skipped, ignoredDirs });
    const report = outcome.report;
    if (!values.json) {
      console.log(`# 覆盖率账本 ${report.targetId}`);
      console.log(`  ${coverageSummaryLine(report)}`);
      console.log(`  分母来源：${report.provenance}`);
      console.log(`  轨迹 ${report.traces.consumed} 条（case ${report.traces.byKind.case} / repro ${report.traces.byKind.repro}），`
        + `步数 ${report.traces.steps}，走到出口 ${report.traces.completedRuns} 条，`
        + `场景 ${report.traces.scenarios.join("、") || "（未知）"}`);
      console.log(`  状态多样性：repro 状态哈希 ${report.variety.distinctStateHashes} 个；case 状态指纹 ${report.variety.distinctCaseStates} 个`);
      if (report.space.missingCount > 0) {
        console.log(`  从未访问 ${report.space.missingCount} 处（前 20）：${report.space.missing.slice(0, 20).join("、")}`);
      }
      if (report.actionTypes.missingCount > 0) {
        console.log(`  从未使用动作：${report.actionTypes.missing.join("、")}`);
      }
      if (report.interactables && report.interactables.missingCount > 0) {
        console.log(`  从未交互对象：${report.interactables.missing.join("、")}`);
      }
      for (const item of report.unverified) console.log(`  查不了：${item.channel} —— ${item.reason}（不报 0%，也不报通过）`);
      for (const item of report.mismatches.slice(0, 10)) console.log(`  范围不符：${item.kind} —— ${item.detail}`);
      const reasons = Object.entries(report.traces.skippedByReason);
      if (reasons.length > 0) {
        console.log(`  跳过轨迹：${reasons.map(([reason, count]) => `${reason} ${count}`).join(" / ")}（明细见 report.md）`);
      }
      if (report.traces.ignoredDirs > 0) {
        console.log(`  非轨迹目录 ${report.traces.ignoredDirs} 个（无 result.json / repro.json，已忽略）`);
      }
      console.log(`  产物：${outcome.directory}（含 scope.json / report.json / report.sha256 / report.md）`);
      console.log("  模型调用：0；未修改游戏源码。");
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({
      tool: "PlayRaanger", directory: outcome.directory, targetId: report.targetId,
      status: report.status, scopeSha256: report.scopeSha256,
      traces: report.traces, space: report.space, actionTypes: report.actionTypes,
      interactables: report.interactables, variety: report.variety,
      unverified: report.unverified, mismatches: report.mismatches,
      floors: report.floors, floorBreaches: report.floorBreaches,
      elapsedMs: report.elapsedMs, modelCalled: false, sourceModified: false,
    }, null, 2));
    // 覆盖不够、范围对不上、或压根算不出来，都不算通过。
    if (report.status !== "covered") process.exitCode = 1;
  } else if (command === "impact") {
    if (!values.scope) throw new Error("IMPACT_SCOPE_REQUIRED");
    if (!values.files) throw new Error("IMPACT_FILES_REQUIRED");
    const scope = await boundedJson(await withinRoot(root, values.scope));
    const outcome = await runImpact(settings.runsRoot, root, scope, values.files.split(",").map(file => file.trim()));
    const report = outcome.report;
    if (!values.json) {
      console.log(`# 影响图 / TIA ${report.targetId}`);
      console.log(`  ${impactSummaryLine(report)}`);
      console.log(`  改动：${report.changed.join("、")}`);
      console.log(`  图：${report.graph.files} 个模块 / ${report.graph.edges} 条 import 边 / ${report.graph.tests} 个测试 / ${report.graph.externalSpecifiers} 个外部包`);
      const shown = report.runtime.tests.slice(0, 12);
      console.log(`  必须重跑：${shown.join("、") || "（无）"}${report.runtime.tests.length > shown.length ? ` …共 ${report.runtime.tests.length} 个` : ""}`);
      for (const contract of report.contracts) {
        console.log(`  契约 ${contract.impacted ? "[重跑]" : "[不重跑]"} ${contract.path} —— ${contract.reason}`);
      }
      if (report.unresolved.length > 0) {
        for (const item of report.unresolved.slice(0, 10)) {
          console.log(`  静态看不到：${item.file}:${item.line} ${item.kind} —— ${item.detail}`);
        }
        console.log("  必须跑全量：静态闭包不完整时，不宣称「漏选 = 0」。");
      }
      console.log(`  产物：${outcome.directory}（含 report.json / report.sha256 / report.md）`);
      console.log("  模型调用：0；未修改任何源码。");
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({
      tool: "PlayRaanger", directory: outcome.directory, targetId: report.targetId,
      status: report.status, changed: report.changed, graph: report.graph,
      runtime: report.runtime, compile: report.compile, contracts: report.contracts,
      alwaysRun: report.alwaysRun, unresolved: report.unresolved,
      fullSuiteRequired: report.fullSuiteRequired, limits: report.limits,
      elapsedMs: report.elapsedMs, modelCalled: false, sourceModified: false,
    }, null, 2));
    if (report.status !== "resolved") process.exitCode = 1;
  } else if (command === "l6") {
    if (!values.url) throw new Error("EXPLICIT_GAME_URL_REQUIRED");
    const result = await runL6(values.url, root, settings.runsDir);
    console.log(JSON.stringify(result, null, 2));
    if (!result.success || !result.trap) process.exitCode = 1;
    // 帧时间与机器相关：默认只记录到 artifact；显式 PLAYRANGER_PERF_ENFORCE=1 且拿到可比样本时才判红。
    if (process.env.PLAYRANGER_PERF_ENFORCE === "1" && result.perfPass === false) process.exitCode = 1;
  } else if (command === "import") {
    const target = positionals[1];
    if (!target) throw new Error("IMPORT_URL_REQUIRED");
    const result = await runImport(target, root, {
      timeoutMs: values.timeout ? Number(values.timeout) : undefined,
      healthOnly: values["health-only"] === true,
      makeRepro: values["make-repro"] === true,
    }, settings.runsDir);
    console.log(JSON.stringify(result, null, 2));
    // 归因写在人话里，不藏在 JSON 字段里；探测与授权实测口径分开，绝不冒充闭环成绩。
    console.log(result.attribution === "authorized-external-execution"
      ? `归因：授权外部页实测；${EXTERNAL_EXECUTION_DISCLAIMER}。`
      : "归因：纯探测（未执行任何动作）；本结果不构成确定性闭环成绩，不冒充本地夹具的可复现结论。");
    if (result.status === "authorized-execution") {
      console.log("状态：授权外部页实测执行；有真实 act/observe，但无 repro 骨架、不可本地重放，不构成确定性闭环成绩。");
    }
    if (result.status === "blocked") process.exitCode = 1;
  } else if (command === "external-session") {
    if (!values.url) throw new Error("EXTERNAL_SESSION_URL_REQUIRED");
    const result = await runExternalSession(values.url, root, {
      steps: values.steps === undefined ? undefined : Number(values.steps),
      timeMs: values["time-ms"] === undefined ? undefined : Number(values["time-ms"]),
    }, settings.runsDir);
    console.log(JSON.stringify(result, null, 2));
    // 归因写在人话里：有界试玩实测 ≠ oracle 判定 ≠ 确定性闭环；探测档不冒充执行。
    console.log(result.attribution === "authorized-external-execution"
      ? `归因：授权外部页有界试玩实测（${result.executedSteps} 步）；${EXTERNAL_EXECUTION_DISCLAIMER}；有界试玩记录，非 oracle 判定，非确定性闭环。`
      : "归因：纯探测（未执行任何动作）；本结果不构成确定性闭环成绩，不冒充本地夹具的可复现结论。");
    if (result.status === "blocked") process.exitCode = 1;
  } else if (command === "dashboard") {
    const result = await runDashboard(root, settings.runsDir, {
      limit: values.limit ? Number(values.limit) : 200,
      out: values.out ? resolve(root, values.out) : undefined,
      project: values.project ? String(values.project) : undefined,
      build: values.build ? String(values.build) : undefined,
      baseline: values.baseline ? resolve(root, String(values.baseline)) : undefined,
    });
    if (!values.json) {
      console.log(`看板：${result.file}`);
      console.log(`账本：${result.ledgerFile}（sha256 ${result.ledgerSha256}）`);
      if (result.counts) {
        const { pass, fail, unknown, info } = result.counts;
        console.log(`运行 ${result.total} 个：pass ${pass} / fail ${fail} / unknown ${unknown} / info ${info}`);
      } else {
        console.log("运行 0 个：没有可读产物，所有指标写「未提供」，不写 0。");
      }
      const { project, build } = result.filters;
      if (project !== null || build !== null) {
        console.log(`过滤：project=${project ?? "未提供"} build=${build ?? "未提供"}；明确排除 ${result.filteredOut} 个，认不出身份因而无法判断归属 ${result.unidentified} 个`);
      } else {
        console.log(`身份：未过滤（全量）；认不出项目/构建的运行 ${result.unidentified} 个（计入 collected，但不参与分组与基线比较）`);
      }
      console.log(`构建分组 ${result.builds.length} 组${result.builds.length > 0 ? "：" + result.builds.slice(0, 5)
        .map(group => group.projectId === null && group.buildHash === null && group.commit === null
          ? `认不出身份（${group.runs} 运行）`
          : `${group.projectId ?? "未提供"}@${group.buildHash ? group.buildHash.slice(0, 8) : "未提供"}/${group.platform ?? "未提供"}${group.commit ? ` commit ${group.commit.slice(0, 8)}` : ""}${group.ruleVersion ? ` rules ${group.ruleVersion}` : ""}（${group.runs} 运行，fail ${group.fail}）`).join(" · ") : ""}`);
      if (result.builds.length > 5) console.log(`  …另有 ${result.builds.length - 5} 组，完整清单看板/账本里`);
      const promoted = result.defects.filter(chain => chain.promoted === true).length;
      const promoteUnknown = result.defects.filter(chain => chain.promoted === null).length;
      console.log(`缺陷链 ${result.defects.length} 条：已固化 ${promoted}${promoteUnknown > 0 ? `，固化状态读不到 ${promoteUnknown}（未知，不当作未固化）` : ""}`);
      if (result.baseline) {
        const comparison = result.baseline;
        console.log(`基线 ${comparison.source}：回归 ${comparison.regression} / 修复 ${comparison.fixed} / 无变化 ${comparison.unchanged} / 不可比 ${comparison.incomparable} / 有一侧没跑 ${comparison.notRun} / 判不出 ${comparison.unverifiable}`);
      } else {
        console.log("基线：未提供（没传 --baseline）——不给回归/修复结论。");
      }
      for (const card of result.cards) console.log(`  [${card.status}] ${card.id}`);
      console.log(`  [${result.funnel.status}] funnel：${result.funnel.conclusion}`);
      for (const trend of result.trends) {
        console.log(`  [${trend.comparable ? "ok" : "unknown"}] 趋势 ${trend.id}${trend.comparable ? "（可比）" : "（不可比，不画趋势）"}`);
      }
      console.log(`证据校验：检查 ${result.integrity.checked}，失败 ${result.integrity.failed}`);
    }
    console.log(JSON.stringify(result, null, 2));
    // 空语料、证据哈希不符、或基线比出回归时都不装绿：退出码 1，让 CI 看见。
    if (result.total === 0 || result.integrity.failed > 0 || (result.baseline?.regression ?? 0) > 0) process.exitCode = 1;
  } else if (command === "value") {
    const result = await runValue(root, settings.runsDir, {
      limit: values.limit ? Number(values.limit) : 200,
      project: values.project ? String(values.project) : undefined,
      build: values.build ? String(values.build) : undefined,
      baseline: values.baseline ? resolve(root, String(values.baseline)) : undefined,
    });
    if (!values.json) {
      console.log(`价值口径：${result.file}（sha256 ${result.sha256}）`);
      console.log(`语料：收集 ${result.corpus.collected} 个；明确排除 ${result.corpus.filteredOut} 个，认不出身份 ${result.corpus.unidentified} 个`);
      console.log(`漏斗 [${result.funnel.confidence}]：${result.funnel.conclusion}；缺陷链 ${result.funnel.chains} 条`);
      console.log(`覆盖 [${result.coverage.confidence}]：${result.coverage.conclusion}`);
      if (result.regression.baseline) {
        const comparison = result.regression.baseline;
        console.log(`回归 [${result.regression.confidence}]：基线 ${comparison.source} → 回归 ${comparison.regression} / 修复 ${comparison.fixed} / 无变化 ${comparison.unchanged}`);
      } else {
        console.log(`回归 [${result.regression.confidence}]：未提供基线——不给回归结论；重放 pass ${result.regression.replay.pass} / fail ${result.regression.replay.fail} / unknown ${result.regression.replay.unknown}，已固化链 ${result.regression.promotedChains}`);
      }
      const cost = result.cost;
      console.log(`成本 [${cost.confidence}]：case ${cost.cases} 个，确认缺陷 ${cost.confirmedDefects ?? "未提供"}，模型调用 ${cost.totalModelCalls ?? "未提供"} 次，每缺陷 ${cost.callsPerConfirmedDefect ?? "未提供"} 次；金额未提供（无价格表）`);
      console.log(`  repair ${cost.repairs.total} 个：带 reproId ${cost.repairs.withReproId}，模型选配方 ${cost.repairs.modelRecipe}`);
      console.log("本报告是汇总不是门禁：退出码恒 0；判红用 dashboard --baseline / review / check。");
    }
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "review") {
    const limit = values.limit ? Number(values.limit) : 500;
    const project = values.project ? String(values.project) : undefined;
    const build = values.build ? String(values.build) : undefined;
    if (values.list) {
      const listing = await listChains(root, settings.runsDir, { limit, project, build });
      if (!values.json) {
        console.log(`缺陷链 ${listing.chains.length} 条（collected ${listing.collected} · 认不出身份 ${listing.unidentified}）`);
        for (const chain of listing.chains) {
          console.log(`  ${chain.reproId} · ${chain.projectId ?? "认不出身份"} · ${chain.platform ?? "未提供"} · reach ${chain.reach} · ${chain.runs.length} 运行 · 固化 ${chain.promoted === null ? "读不到（未知）" : String(chain.promoted)}`);
        }
        if (listing.chains.length === 0) console.log("没有可审的链：先跑 explore / l6 产生 reproId，不替你编一条。");
      }
      console.log(JSON.stringify(listing, null, 2));
    } else {
      const baselinePath = values.baseline ? resolve(root, String(values.baseline)) : undefined;
      const baseline = baselinePath === undefined ? null
        : await readLedgerFile(baselinePath.endsWith(".json") ? baselinePath : join(baselinePath, "ledger.json"));
      const result = await runReview(root, settings.runsDir, {
        chain: values.chain ? String(values.chain) : "",
        limit, project, build,
        out: values.out ? resolve(root, values.out) : undefined,
        baseline, baselineSource: baselinePath,
        record: values.record ? resolve(root, values.record) : undefined,
      });
      if (!values.json) {
        console.log(`审查台：${result.file}`);
        console.log(`审查账本：${result.reviewFile}（sha256 ${result.reviewSha256}）`);
        console.log(`缺陷链 ${result.reproId}：${result.gates.length} 个关卡`);
        for (const gate of result.gates) {
          console.log(`  [${gate.verdict}/${gate.confidence}] ${gate.id}${gate.falsifiersTriggered > 0 ? ` · 反证命中 ${gate.falsifiersTriggered}` : ""}`);
        }
        console.log(`回放对齐尺 ${result.rulerSteps} 步 · 越界尺 ${result.fence ? "有" : "未提供"}`);
        console.log(result.record === null
          ? "人工裁决：未回流（页面生成 JSON 后用 --record 回流；空记录不接受）"
          : `人工裁决：${result.record.decisions} 条，来源 ${result.record.source}`);
        for (const note of result.notes) console.log(`  附注：${note}`);
      }
      console.log(JSON.stringify(result, null, 2));
      // 反证命中＝主张与自己的证据对不上（被推翻或有缺口），必须人工裁决；不装绿。
      if (result.gates.some(gate => gate.falsifiersTriggered > 0 || gate.verdict === "fail")) process.exitCode = 1;
    }
  } else if (command === "contrast-audit") {
    if (!values.input) throw new Error("CONTRAST_INPUT_REQUIRED");
    const result = await runContrastAudit(await withinRoot(root, values.input), root, settings.runsDir);
    console.log(JSON.stringify({
      directory: result.directory,
      findings: result.verdict.findings,
      blocking: result.verdict.blocking,
    }, null, 2));
    if (result.verdict.blocking) process.exitCode = 1;
  } else if (command === "pseudo-audit") {
    if (!values.input) throw new Error("PSEUDO_INPUT_REQUIRED");
    const result = await runPseudoAudit(await withinRoot(root, values.input), root, settings.runsDir);
    console.log(JSON.stringify({
      directory: result.directory,
      expansion: result.verdict.expansion,
      overflow: result.verdict.items.filter(item => item.overflow).map(item => item.key),
      findings: result.verdict.findings,
      blocking: result.verdict.blocking,
    }, null, 2));
    if (result.verdict.blocking) process.exitCode = 1;
  } else if (command === "glyph-audit") {
    if (!values.charset) throw new Error("GLYPH_CHARSET_REQUIRED");
    const sources = String(values.source ?? "").split(",").map(item => item.trim()).filter(Boolean);
    const result = await runGlyphAudit(
      resolve(root, values.charset), sources.map(item => resolve(root, item)), root, settings.runsDir,
    );
    console.log(JSON.stringify({
      directory: result.directory,
      charset: result.manifest,
      totalUnique: result.result.totalUnique,
      covered: result.result.covered,
      missing: result.result.missing.slice(0, 20),
      blocking: result.blocking,
    }, null, 2));
    if (result.blocking) process.exitCode = 1;
  } else if (command === "perf-gate") {
    if (!values.input) throw new Error("PERF_INPUT_REQUIRED");
    const result = await runPerfGate(await withinRoot(root, values.input), root, settings.runsDir);
    console.log(JSON.stringify({
      directory: result.directory,
      label: result.verdict.label,
      stats: result.verdict.stats,
      slopeMbPerMin: result.verdict.slopeMbPerMin,
      worstSegment: result.verdict.worstSegment,
      findings: result.verdict.findings,
      blocking: result.verdict.blocking,
    }, null, 2));
    if (result.verdict.blocking) process.exitCode = 1;
  } else if (command === "preflight-suite") {
    if (!values["project-root"]) throw new Error("SUITE_PROJECT_REQUIRED");
    const result = await runPreflightSuite({
      projectRoot: resolve(root, values["project-root"]),
      rulesPack: values.rules ? await withinRoot(root, values.rules) : null,
      scans: String(values.scan ?? "").split(",").map(item => item.trim()).filter(Boolean),
      budgetPlan: values.plan ? await withinRoot(root, values.plan) : null,
      baselineDir: values.baseline ? await withinRoot(root, values.baseline) : null,
      maxSeconds: values["max-seconds"] ? Number(values["max-seconds"]) : undefined,
    }, root, settings.runsDir);
    console.log(JSON.stringify({
      directory: result.directory,
      stages: result.stages.filter(stage => stage.ran).map(stage => ({
        name: stage.name, ok: stage.ok, ms: stage.ms, findings: stage.findings,
      })),
      elapsedMs: result.elapsedMs,
      budgetExceeded: result.budgetExceeded,
      blocking: result.blocking,
      diff: result.diff === null ? null : {
        introduced: result.diff.introduced.length,
        persistent: result.diff.persistent.length,
        comparable: result.diff.comparable,
      },
    }, null, 2));
    if (result.blocking) process.exitCode = 1;
  } else if (command === "preflight-diff") {
    if (!values.baseline || !values.current) throw new Error("DIFF_DIRS_REQUIRED");
    const result = await runPreflightDiff(
      await withinRoot(root, values.baseline), await withinRoot(root, values.current),
      root, settings.runsDir,
    );
    console.log(JSON.stringify({
      directory: result.directory,
      introduced: result.diff.introduced.length,
      persistent: result.diff.persistent.length,
      resolved: result.diff.comparable ? result.diff.resolved.length : null,
      changed: result.diff.changed.length,
      comparable: result.diff.comparable,
      blocking: result.blocking,
    }, null, 2));
    if (result.blocking) process.exitCode = 1;
  } else if (command === "preflight-budget") {
    if (!values.plan) throw new Error("BUDGET_PLAN_REQUIRED");
    const result = await runPreflightBudget(await withinRoot(root, values.plan), root, settings.runsDir);
    console.log(JSON.stringify({
      directory: result.directory, targetId: result.report.targetId,
      totalMib: result.report.totalMib, budgetMb: result.report.budgetMb,
      overBudget: result.overBudget,
      items: result.report.items.map(item => ({ name: item.name, mib: item.mib })),
    }, null, 2));
    if (result.overBudget) process.exitCode = 1;
  } else if (command === "asset-closure") {
    if (!values["project-root"]) throw new Error("CLOSURE_PROJECT_REQUIRED");
    const scans = String(values.scan ?? "").split(",").map(item => item.trim()).filter(Boolean);
    const result = await runAssetClosure(
      resolve(root, values["project-root"]), scans, root, settings.runsDir,
      { indexPackageCache: values["index-package-cache"] === true },
    );
    console.log(JSON.stringify({
      directory: result.directory, ok: result.report.ok,
      indexedGuids: result.report.indexedGuids, findings: result.report.findings.length,
      metaCount: result.metaCount, elapsedMs: result.elapsedMs,
    }, null, 2));
    if (!result.report.ok) process.exitCode = 1;
  } else if (command === "preflight-rules") {
    if (!values["project-root"]) throw new Error("PREFLIGHT_RULES_PROJECT_REQUIRED");
    if (!values.rules) throw new Error("PREFLIGHT_RULES_PACK_REQUIRED");
    const result = await runPreflightRules(
      resolve(root, values["project-root"]), root, settings.runsDir, resolve(root, values.rules),
    );
    const high = result.report.findings.filter(item => item.severity === "high").length;
    const medium = result.report.findings.filter(item => item.severity === "medium").length;
    console.log(JSON.stringify({
      directory: result.directory, packId: result.report.packId, ok: result.report.ok,
      checked: result.report.checked, high, medium,
      findings: result.report.findings.map(item => ({ ruleId: item.ruleId, severity: item.severity })),
      elapsedMs: result.elapsedMs,
    }, null, 2));
    if (!result.report.ok) process.exitCode = 1;
  } else if (command === "ingest") {
    const target = positionals[1];
    if (!target) throw new Error("EXPLICIT_INGEST_REQUIRED");
    const result = await runIngest(await withinRoot(root, target), root, settings.runsDir);
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "derive") {
    const target = positionals[1];
    if (!target) throw new Error("EXPLICIT_SIGNAL_REQUIRED");
    const result = await runDerive(await withinRoot(root, target), root, settings.runsDir);
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "repro") {
    // 只用显式记录；不猜「最近一次运行」（与 patrol「不猜目标」同一纪律）。
    const sub = positionals[1] ?? "";
    if (sub === "verify-promoted") {
      const result = await verifyPromoted(root);
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    } else {
      if (sub !== "replay" && sub !== "minimize" && sub !== "promote" && sub !== "dossier"
        && sub !== "matrix" && sub !== "structure") {
        throw new Error("UNKNOWN_COMMAND");
      }
      const target = positionals[2];
      if (!target) throw new Error("EXPLICIT_REPRO_REQUIRED");
      const reproPath = await withinRoot(root, target);
      if (sub === "structure") {
        if (!values.rules) throw new Error("STRUCTURE_RULES_REQUIRED");
        const result = await runStructureCheck(
          reproPath, await withinRoot(root, values.rules), root, settings.runsDir,
        );
        console.log(JSON.stringify({
          directory: result.directory, digest: result.digest,
          findings: result.findings, blocking: result.blocking, elapsedMs: result.elapsedMs,
        }, null, 2));
        if (result.blocking) process.exitCode = 1;
      } else if (sub === "matrix") {
        const result = await runMatrix(reproPath, root, {
          repeats: Number(values.repeats ?? 2),
          platforms: values.platforms ? String(values.platforms).split(",") : undefined,
          runsDir: settings.runsDir,
        });
        console.log(JSON.stringify({
          directory: result.directory,
          blocking: result.verdict.blocking,
          reason: result.verdict.reason,
          crossPlatform: result.verdict.crossPlatform,
          platforms: result.verdict.platforms.map(item => ({
            platform: item.platform, available: item.available,
            classification: item.classification, digest: item.digest,
          })),
          elapsedMs: result.elapsedMs,
        }, null, 2));
        if (result.verdict.blocking) process.exitCode = 1;
      } else if (sub === "dossier") {
        const result = await buildDossier(reproPath, root, {
          runsDir: settings.runsDir,
          candidatesPath: values.candidates ? await withinRoot(root, values.candidates) : null,
          minimizedPath: values.minimized ? await withinRoot(root, values.minimized) : null,
        });
        console.log(JSON.stringify({
          directory: result.directory, blocking: result.blocking, advisory: result.advisory,
          reproId: result.reproId, minimizedSteps: result.minimizedSteps, elapsedMs: result.elapsedMs,
        }, null, 2));
      } else if (sub === "promote") {
        const result = await promoteRepro(reproPath, root);
        console.log(JSON.stringify(result, null, 2));
      } else if (sub === "replay") {
        const result = await runReproReplay(reproPath, root, settings.runsDir);
        console.log(JSON.stringify(result, null, 2));
        if (result.state !== "same") process.exitCode = 1;
      } else {
        const mode = String(values.mode ?? "deep");
        if (mode === "deep") {
          const result = await runReproMinimizeDeep(reproPath, root, settings.runsDir, {
            maxEvaluations: Number(values["max-evaluations"] ?? 6),
          });
          console.log(JSON.stringify(result, null, 2));
          if (!result.verifiedSame) process.exitCode = 1;
        } else if (mode === "prefix") {
          const result = await runReproMinimize(reproPath, root, settings.runsDir, {
            maxEvaluations: Number(values["max-evaluations"] ?? 6),
          });
          console.log(JSON.stringify(result, null, 2));
          if (result.minimizedLength === null) process.exitCode = 1;
        } else {
          throw new Error("UNKNOWN_OPTION");
        }
      }
    }
  } else if (command === "demo") {
    // 一条命令跑完 探索 → 回放 → 报告 → 受限修复，用于「第一版可行性」自测。
    const rules = gameRules(settings.gameId);
    const started = Date.now();
    await mkdir(settings.runsRoot, { recursive: true });
    const session = new GameSession(rules.createInitialState("duplicate-reward"), undefined, rules);
    const explore = await runEpisode(session, new BaselinePlanner(), { ...settings.budgets });
    const caseDirectory = join(settings.runsRoot, `case-${randomUUID()}`);
    const sourceBuildInfo = await collectBuildInfo(root, { input: "scripted", gameId: rules.id });
    await writeArtifact(caseDirectory, explore, await modelBuildHash(root),
      sourceBuildInfo);
    const replayResult = replay(explore);
    const violations = explore.steps.flatMap(step => step.assertions).filter(check => !check.passed);
    let repair: {
      status: string; acceptancePassed: boolean; patchedReplayVerified: boolean; patch: string;
    } | null = null;
    try {
      const outcome = await validateRepair(root, explore, await proposeRepair(root), false, settings.runsDir, sourceBuildInfo);
      repair = {
        status: outcome.status, acceptancePassed: outcome.acceptancePassed,
        patchedReplayVerified: outcome.patchedReplayVerified, patch: outcome.patchFile,
      };
    } catch {
      repair = null;
    }
    const summary = {
      version: VERSION,
      gameId: rules.id,
      case: caseDirectory,
      status: explore.status,
      actions: explore.steps.length,
      violations: violations.length,
      checks: explore.steps.flatMap(step => step.assertions).length,
      violatedRules: [...new Set(violations.map(check => check.ruleId))],
      replay: {
        reproduced: replayResult.reproduced, completed: replayResult.completed,
        divergenceIndex: replayResult.divergenceIndex,
      },
      repair,
      elapsedMs: Date.now() - started,
    };
    if (!values.json) {
      // 先给人话，再给机器可读 JSON（脚本请加 --json 只取 JSON）。
      console.log(explainDemo({
        status: summary.status, actions: summary.actions, violations: summary.violations,
        checks: summary.checks,
        violatedRules: summary.violatedRules, reproduced: summary.replay.reproduced,
        repairStatus: summary.repair?.status ?? null, casePath: summary.case,
        patchPath: summary.repair?.patch ?? null, elapsedMs: summary.elapsedMs,
      }).join("\n"));
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify(summary, null, 2));
    if (explore.status !== "DEFECT_CONFIRMED" || !replayResult.reproduced
      || repair?.acceptancePassed !== true || repair.patchedReplayVerified !== true) process.exitCode = 1;
  } else if (command === "list") {
    const limit = values.limit === undefined ? 10 : Number(values.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("INVALID_LIMIT");
    const entries = await listRuns(root, limit, settings.runsDir);
    if (values.json) {
      console.log(JSON.stringify(entries, null, 2));
    } else {
      console.log(`# runs（最近 ${entries.length} 条，目录 ${settings.runsRoot}）`);
      const pad = (value: number) => String(value).padStart(2, "0");
      for (const entry of entries) {
        // 本地时间：mtimeMs 直接 toISOString() 会显示成 UTC，用户会以为时间错乱。
        const at = new Date(entry.mtimeMs);
        const when = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
          + ` ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
        const actions = entry.actions === null ? "" : ` actions=${entry.actions}`;
        const detail = entry.detail === null ? "" : ` ${entry.detail}`;
        console.log(`${when}  ${entry.kind.padEnd(11)} ${entry.name}  ${entry.status ?? "-"}${actions}${detail}`);
      }
      const hint = encodingHint();
      if (hint) console.log(hint);
    }
    if (values.rebuild) {
      // 索引要完整：不能用 --limit 截断后的 entries。
      const all = await listRuns(root, 1000, settings.runsDir);
      const indexPath = join(settings.runsRoot, "index.json");
      await mkdir(settings.runsRoot, { recursive: true });
      await writeFile(indexPath, JSON.stringify({
        generatedAt: new Date().toISOString(), runsRoot: settings.runsRoot, entries: all,
      }, null, 2));
      if (!values.json) console.log(`  索引已写入：${indexPath}（${all.length} 条）`);
    }
  } else if (command === "clean") {
    const days = values.days === undefined ? 7 : Number(values.days);
    const keep = values.keep === undefined ? 5 : Number(values.keep);
    const result = await cleanRuns(root, {
      runsDir: settings.runsDir, days, keep, yes: Boolean(values.yes),
      includeSessions: Boolean(values["include-sessions"]),
    });
    const totalMb = (result.reclaimedBytes / 1_048_576).toFixed(1);
    if (!values.json) {
      console.log(`# clean（${result.dryRun ? "预览，不会删除" : "已删除"}）目录 ${result.runsRoot}`);
      if (result.candidates.length === 0) console.log("  没有符合条件的旧产物。");
      for (const item of result.candidates) {
        const at = new Date(item.mtimeMs);
        const when = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
        console.log(`  ${when}  ${item.name}  ${(item.bytes / 1_048_576).toFixed(1)} MB`);
      }
      if (result.dryRun) console.log(`  合计可回收 ${totalMb} MB；确认删除请加 --yes`);
      else console.log(`  已删除 ${result.deleted.length} 个目录，回收 ${totalMb} MB`);
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "determinism") {
    if (!["normal", "duplicate-reward", "blocked-route"].includes(settings.scenario)) throw new Error("INVALID_SCENARIO");
    const result = await verifyDeterminism(root, {
      scenario: settings.scenario as "normal" | "duplicate-reward" | "blocked-route",
      gameId: settings.gameId,
      runsDir: settings.runsDir,
    });
    if (!values.json) {
      console.log(explainDeterminism({
        deterministic: result.deterministic,
        artifactIdentical: result.artifactIdentical,
        leakCount: result.leaks.length,
        digest: result.digests[0] ?? "",
        evidencePath: join(result.directory, "report.json"),
      }).join("\n"));
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.deterministic || !result.artifactIdentical || result.leaks.length > 0) process.exitCode = 1;
  } else if (command === "tune") {
    const seed = values.seed === undefined ? 20261112 : Number(values.seed);
    if (!Number.isSafeInteger(seed)) throw new Error("INVALID_SEED");
    const result = await runTuning(root, { gameId: settings.gameId, seed, runsDir: settings.runsDir });
    const tuningSummary = {
      directory: result.directory, gameId: result.gameId, seed: result.seed,
      rows: result.rows.length, discovered: result.rows.filter(row => row.discovered).length,
    };
    if (!values.json) {
      const modes = [...new Set(result.rows.map(row => row.mode))].map(mode => ({
        mode,
        l1: result.rows.filter(row => row.mode === mode).reduce((sum, row) => sum + row.l1, 0),
        l2: result.rows.filter(row => row.mode === mode).reduce((sum, row) => sum + row.l2, 0),
        l3: result.rows.filter(row => row.mode === mode).reduce((sum, row) => sum + row.l3, 0),
      }));
      console.log(explainTuning({
        gameId: result.gameId, seed: result.seed, rows: result.rows.length,
        discovered: tuningSummary.discovered, modes,
        reportPath: join(result.directory, "report.md"),
      }).join("\n"));
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify(tuningSummary, null, 2));
  } else if (command === "explore" || command === "campaign") {
    if (!["normal", "duplicate-reward", "blocked-route"].includes(settings.scenario)) throw new Error("INVALID_SCENARIO");
    const rules = gameRules(settings.gameId);
    const planner = settings.provider === "model" ? new LocalModelClient(modelOptionsFromEnv()) : new BaselinePlanner();
    const session = new GameSession(
      rules.createInitialState(settings.scenario as "normal" | "duplicate-reward" | "blocked-route"), undefined, rules);
    const runsRoot = settings.runsRoot;
    await mkdir(runsRoot, { recursive: true });
    if (command === "campaign") {
      const campaign = await runCampaign(session.inspect(), planner, { ...settings.budgets });
      const campaignDirectory = join(runsRoot, `campaign-${randomUUID()}`);
      await mkdir(campaignDirectory);
      const buildHash = await modelBuildHash(root);
      const buildInfo = await collectBuildInfo(root, { input: "scripted", gameId: rules.id });
      for (let index = 0; index < campaign.episodes.length; index++) {
        await writeArtifact(join(campaignDirectory, `episode-${index + 1}`), campaign.episodes[index]!, buildHash, buildInfo);
      }
      await writeFile(join(campaignDirectory, "strategy-events.json"), JSON.stringify(campaign.strategyEvents, null, 2), { flag: "wx" });
      if (!values.json) {
        console.log(`✔ Campaign 完成：${campaign.episodes.length} 轮`);
        campaign.episodes.forEach((episode, index) => {
          console.log(`  第 ${index + 1} 轮：${episode.status}，动作 ${episode.steps.length}，恢复事件 ${episode.recoveries.length}`);
        });
        if (campaign.strategyEvents.length > 0) console.log(`  L3 策略事件：${campaign.strategyEvents.length}`);
        console.log(`  目录：${campaignDirectory}`);
        const hint = encodingHint();
        if (hint) console.log(hint);
        console.log("");
      }
      console.log(JSON.stringify({ directory: campaignDirectory, episodes: campaign.episodes.length,
        strategyEvents: campaign.strategyEvents, provider: planner.provider }, null, 2));
    } else {
      const journal = join(runsRoot, `journal-${randomUUID()}`);
      await mkdir(journal);
      await writeFile(join(journal, "initial_state.json"), JSON.stringify(session.checkpoint()), { flag: "wx" });
      const result = await runEpisode(session, planner, {
        recovery: true,
        ...settings.budgets,
        onSubmit: action => appendFile(join(journal, "submitted.jsonl"), JSON.stringify(action) + "\n"),
        onStep: step => appendFile(join(journal, "committed.jsonl"), JSON.stringify(step) + "\n"),
      });
      const directory = join(runsRoot, `case-${randomUUID()}`);
      await writeArtifact(directory, result, await modelBuildHash(root),
        await collectBuildInfo(root, { input: "scripted", gameId: rules.id }));
      const checks = result.steps.flatMap(step => step.assertions);
      const failedChecks = checks.filter(check => !check.passed);
      const reproduced = result.status === "DEFECT_CONFIRMED" && replay(result).reproduced;
      if (!values.json) {
        console.log(explainEpisode({
          status: result.status, actions: result.steps.length, violations: failedChecks.length,
          checks: checks.length, violatedRules: [...new Set(failedChecks.map(check => check.ruleId))],
          reproduced, evidencePath: directory,
        }).join("\n"));
        const hint = encodingHint();
        if (hint) console.log(hint);
        console.log("");
      }
      console.log(JSON.stringify({ directory, journal, status: result.status, provider: result.provider, actions: result.steps.length }, null, 2));
      if (result.status === "ENVIRONMENT_FAILURE") process.exitCode = 1;
    }
  } else if (command === "replay" || command === "repair" || command === "report") {
    if (!values.case) throw new Error("CASE_REQUIRED");
    const directory = await withinRoot(settings.runsRoot, resolve(root, values.case));
    const result = await readArtifact(directory, await modelBuildHash(root));
    if (command === "replay") {
      const replayResult = replay(result);
      console.log(JSON.stringify({ ...replayResult, steps: replayResult.steps.length }, null, 2));
      if (!replayResult.completed) process.exitCode = 1;
    } else if (command === "repair") {
      const client = settings.provider === "model" ? new LocalModelClient(modelOptionsFromEnv()) : undefined;
      const sourceBuildInfo = await readArtifactBuildInfo(directory, await modelBuildHash(root));
      const sourceReproId = await readSourceReproId(directory);
      const outcome = await validateRepair(root, result, await proposeRepair(root, client), Boolean(client), settings.runsDir, sourceBuildInfo, sourceReproId);
      console.log(JSON.stringify(outcome, null, 2));
      if (!outcome.acceptancePassed || !outcome.patchedReplayVerified) process.exitCode = 1;
    } else {
      console.log(await readFile(join(directory, "report.md"), "utf8"));
    }
  } else if (command === "reflect") {
    if (!values.case) throw new Error("CASE_REQUIRED");
    const buildHash = await modelBuildHash(root);
    const directory = await withinRoot(settings.runsRoot, resolve(root, values.case));
    const result = await readArtifact(directory, buildHash);
    const baselineDir = values.baseline
      ? await withinRoot(settings.runsRoot, resolve(root, String(values.baseline))) : undefined;
    const baselineResult = baselineDir ? await readArtifact(baselineDir, buildHash) : undefined;
    const reflection = reflect(result, baselineResult);
    reflection.source = { case: basename(directory), baseline: baselineDir ? basename(baselineDir) : null };
    const outDir = join(settings.runsRoot, `reflect-${randomUUID()}`);
    await writeReflection(outDir, reflection);
    if (!values.json) {
      console.log(reflectionMarkdown(reflection));
      console.log(`  产物：${outDir}（含 reflect.json / reflect.sha256 / reflect.md）`);
      const hint = encodingHint();
      if (hint) console.log(hint);
      console.log("");
    }
    console.log(JSON.stringify({ ...reflection, directory: outDir }, null, 2));
    if (reflection.verdict === "fail") process.exitCode = 1;
  } else if (command === "linkage") {
    // 独立关联视图（保持分区）：只读推导，不改旧漏斗、不把两协议相加、不回填伪身份。
    const ids: string[] = [];
    if (values.all && values.session) throw new Error("LINKAGE_ARG_CONFLICT");
    if (values.all) ids.push(...await listSessionIds(settings.runsRoot));
    else if (values.session) ids.push(values.session);
    else throw new Error("LINKAGE_TARGET_REQUIRED");
    const docs: LinkageDoc[] = [];
    const skipped: { sessionId: string; reason: string }[] = [];
    for (const id of ids) {
      try {
        const doc = await buildLinkage(id, root, settings.runsRoot);
        await writeLinkage(doc, settings.runsRoot);
        docs.push(doc);
      } catch (error) {
        skipped.push({ sessionId: id, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!values.json) {
      console.log(`# 新会话关联视图（保持分区；不并入旧漏斗；两重放协议分开）`);
      for (const doc of docs) {
        const verified = doc.caseLinks.filter(link => link.verified).length;
        console.log(`  ${doc.sessionId}  caseLinks=${doc.caseLinks.length}  verified=${verified}  identity=${doc.identityStatus}  grid=${doc.gridReplay ? "yes" : "null"}  webgl=${doc.webglReplay ? "yes" : "null"}`);
      }
      for (const item of skipped) console.log(`  SKIP ${item.sessionId}: ${item.reason}`);
      console.log("");
    } else {
      console.log(JSON.stringify({ docs, skipped }, null, 2));
    }
    if (skipped.length > 0 && docs.length === 0) process.exitCode = 1;
  } else if (command === "session-history") {
    const service = new SessionService(root, settings.runsRoot);
    const result = await service.listHistory({
      limit: values.limit === undefined ? undefined : Number(values.limit),
      state: values.state ? String(values.state) : undefined,
      gameId: values.game ? String(values.game) : undefined,
    });
    if (!values.json) {
      console.log(`# 会话历史（${result.entries.length}/${result.total}，目录 ${settings.runsRoot}）`);
      for (const item of result.entries) {
        console.log(`  ${item.id}  state=${item.state}  attempts=${item.attempts ?? "-"}  durable=${item.durable}  interrupted=${item.interrupted}  actions=${item.actions ?? "-"}`);
      }
      console.log("");
    }
    console.log(JSON.stringify(result, null, 2));
  } else if (command === "session-resume") {
    if (!values.id) throw new Error("SESSION_ID_REQUIRED");
    const service = new SessionService(root, settings.runsRoot);
    const started = await service.resume(values.id);
    try {
      const done = await service.wait(started.id);
      if (!values.json) console.log(`# 会话恢复：${done.id} / attempt ${done.attempts} / ${done.state}`);
      console.log(JSON.stringify(done, null, 2));
      if (done.state === "failed") process.exitCode = 1;
    } finally { await service.close(); }
  } else throw new Error("UNKNOWN_COMMAND");
  }
  } catch (error) {
  const verbose = Boolean(values.verbose) || process.env.PLAYRANGER_DEBUG === "1";
  for (const line of formatError(error, verbose)) console.error(line);
  process.exitCode = error instanceof VisualAgentCommandError ? error.exitCode : 1;
}
