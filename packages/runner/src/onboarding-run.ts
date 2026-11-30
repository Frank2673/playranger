import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { sha256 } from "./artifact.ts";
import { exercisePath } from "./onboarding-browser.ts";
import { attemptsPerBuild, onboardingDigest, parsePlan, readEvidence, reviewScope, summarizePaths,
  type Evidence, type PathRows } from "./onboarding.ts";

const buildRoles = ["bad", "good"] as const;
const templateUrl = new URL("../../../examples/web-onboarding/signal-sort.html", import.meta.url);
type Mode = "doctor" | "capture" | "replay";
type Options = { grant?: string; bundle?: string; channel?: string; signal?: AbortSignal };

async function starterMaterial() {
  const template = await readFile(templateUrl, "utf8");
  const build = (id: string, fixed: boolean) =>
    template.replace("__STARTER_BUILD_ID__", id).replace("__STARTER_FIXED__", fixed ? "yes" : "no");
  const bad = build("signal-sort-bad", false);
  const good = build("signal-sort-fixed", true);
  const checks = [
    { id: "score-once", fact: "score", op: "eq", value: 1 },
    { id: "round-resolved", fact: "resolved", op: "eq", value: true },
    { id: "correct-signal", fact: "choice", op: "eq", value: "blue" },
  ];
  const plan = parsePlan({
    version: "web-onboarding-0.1", kind: "sample", projectId: "signal-sort",
    builds: { bad: { id: "signal-sort-bad", sha256: sha256(bad) },
      good: { id: "signal-sort-fixed", sha256: sha256(good) } },
    paths: [
      { id: "match-signal", actions: ["select-blue", "submit"], checks, expectedBadFailures: [] },
      { id: "repeat-submit", actions: ["select-blue", "submit", "submit"], checks, expectedBadFailures: ["score-once"] },
      { id: "restart-round", actions: ["select-red", "restart", "select-blue", "submit"], checks, expectedBadFailures: [] },
    ],
  });
  return { plan, bad, good };
}

async function writeJson(path: string, value: unknown) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function guardInputPath(absolute: string) {
  if (absolute.split(/[\\/]/).some(segment => segment.startsWith(".")
    || /workbuddy|^system32$|(?:^|[-_.])(?:credentials?|secrets?|tokens?|passwords?)(?:$|[-_.])/i.test(segment))
    || /^\\\\/.test(absolute)) throw new Error("ONBOARDING_PATH_REJECTED");
}

async function readLocal(path: string, extension: string, limit: number, parent?: string) {
  const candidate = resolve(path);
  guardInputPath(candidate);
  if (extname(candidate).toLowerCase() !== extension) throw new Error("ONBOARDING_PATH_REJECTED");
  const info = await lstat(candidate);
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw new Error("ONBOARDING_INPUT_REJECTED");
  const absolute = await realpath(candidate);
  guardInputPath(absolute);
  if (parent && !isInside(parent, absolute)) throw new Error("ONBOARDING_PATH_REJECTED");
  const handle = await open(absolute, "r");
  try {
    const buffer = Buffer.alloc(limit + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, null);
      if (!bytesRead) return buffer.subarray(0, used);
      used += bytesRead;
    }
    throw new Error("ONBOARDING_INPUT_TOO_LARGE");
  } finally {
    await handle.close();
  }
}

const readJson = async (path: string, parent?: string) => {
  const bytes = await readLocal(path, ".json", 512 * 1024, parent);
  try { return JSON.parse(bytes.toString("utf8")) as unknown; }
  catch { throw new Error("ONBOARDING_JSON_INVALID"); }
};

export async function makeStarter(directory: string) {
  const target = resolve(directory);
  guardInputPath(target);
  guardInputPath(await realpath(dirname(target)));
  const material = await starterMaterial();
  await mkdir(target);
  await Promise.all([
    writeJson(join(target, "plan.json"), material.plan),
    writeFile(join(target, "bad.html"), material.bad, { flag: "wx" }),
    writeFile(join(target, "good.html"), material.good, { flag: "wx" }),
  ]);
  return { status: "starter-created" as const, directory: target, scopeSha256: onboardingDigest(material.plan) };
}

function ticketDrafts(evidence: Evidence, artifactSha256: string, status: string) {
  return {
    version: "web-onboarding-tickets-0.1", evidenceFile: "evidence.json", artifactSha256,
    kind: evidence.plan.kind, status, projectId: evidence.plan.projectId, builds: evidence.plan.builds,
    tickets: status === "verified" ? evidence.plan.paths.flatMap((path, index) =>
      path.expectedBadFailures.map(ruleId => ({
        title: `${path.id}: ${ruleId}`, pathId: path.id, ruleId, actions: path.actions,
        expected: path.checks.find(check => check.id === ruleId)?.value,
        badResults: evidence.paths[index]!.bad.map(row => row.results.find(result => result.id === ruleId)),
        goodResults: evidence.paths[index]!.good.map(row => row.results.find(result => result.id === ruleId)),
      }))) : [],
  };
}

function markdown(draft: ReturnType<typeof ticketDrafts>) {
  const escape = (value: unknown) => JSON.stringify(value).replace(/[`<>]/g, ch =>
    `\\u${ch.codePointAt(0)!.toString(16).padStart(4, "0")}`);
  return [
    "# PlayRaanger issue drafts",
    "",
    `- Project: \`${draft.projectId}\``,
    `- Scope: \`${draft.kind}\`; capture verdict: \`${draft.status}\``,
    `- Bad build: \`${draft.builds.bad.id}\`; fixed build: \`${draft.builds.good.id}\``,
    `- Evidence file: \`${draft.evidenceFile}\`; digest: \`${draft.artifactSha256}\``,
    "- Local drafts only. Review scope and redact before sharing.",
    "",
    ...draft.tickets.flatMap(ticket => [
      `## ${ticket.title}`, "",
      ...ticket.actions.map((action, index) => `${index + 1}. \`${action}\``), "",
      `- Expected: \`${escape(ticket.expected)}\``,
      `- Bad-build observations: \`${escape(ticket.badResults.map(result => result?.actual))}\``,
      `- Fixed-build observations: \`${escape(ticket.goodResults.map(result => result?.actual))}\``, "",
    ]),
  ].join("\n");
}

export async function runOnboarding(mode: Mode, kit: string, output: string, options: Options = {}) {
  options.signal?.throwIfAborted();
  guardInputPath(resolve(kit));
  const projectRoot = await realpath(kit);
  guardInputPath(projectRoot);
  const plan = parsePlan(await readJson(join(projectRoot, "plan.json"), projectRoot));
  const scope = reviewScope(plan, options.grant ? await readJson(options.grant) : undefined);
  if (scope.status !== "allowed") {
    return { ...scope, directory: null, code: "ONBOARDING_AUTHORIZATION_REQUIRED" };
  }
  if (plan.kind === "sample" && onboardingDigest((await starterMaterial()).plan) !== scope.scopeSha256) {
    throw new Error("ONBOARDING_SAMPLE_SCOPE_INVALID");
  }
  let previous: Evidence | undefined;
  if (mode === "replay") {
    if (!options.bundle) throw new Error("ONBOARDING_BUNDLE_REQUIRED");
    previous = readEvidence(await readJson(options.bundle));
    if (onboardingDigest(previous.plan) !== scope.scopeSha256) throw new Error("ONBOARDING_EVIDENCE_SCOPE_MISMATCH");
  }
  const builds = {
    bad: await readLocal(join(projectRoot, "bad.html"), ".html", 16 * 1024 * 1024, projectRoot),
    good: await readLocal(join(projectRoot, "good.html"), ".html", 16 * 1024 * 1024, projectRoot),
  };
  if (!buildRoles.every(role => sha256(builds[role]) === plan.builds[role].sha256)) {
    throw new Error("ONBOARDING_BUILD_HASH_MISMATCH");
  }
  options.signal?.throwIfAborted();
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ headless: true, channel: options.channel ?? process.env.PLAYRANGER_BROWSER_CHANNEL,
    timeout: 15000 });
  const cancel = () => { void browser.close().catch(() => {}); };
  options.signal?.addEventListener("abort", cancel, { once: true });
  const deadline = setTimeout(cancel, 90_000);
  const paths: PathRows[] = [];
  const browserVersion = browser.version();
  try {
    for (const path of plan.paths) {
      const row: PathRows = { id: path.id, bad: [], good: [] };
      const initial: string[] = [];
      for (let i = 0; i < (mode === "doctor" ? 1 : attemptsPerBuild); i++) {
        for (const role of buildRoles) {
          options.signal?.throwIfAborted();
          if (reviewScope(plan, options.grant ? await readJson(options.grant) : undefined).status !== "allowed") {
            throw new Error("ONBOARDING_AUTHORIZATION_REQUIRED");
          }
          const result = await exercisePath(browser, builds[role], plan.projectId, plan.builds[role].id, path, mode === "doctor");
          initial.push(result.initial);
          if (result.digest !== undefined) row[role].push(result);
        }
      }
      if (mode === "doctor" && initial[0] !== initial[1]) {
        return { ...scope, status: "unverified" as const, directory: null, code: "ONBOARDING_INITIAL_STATE_MISMATCH" };
      }
      paths.push(row);
    }
  } finally {
    clearTimeout(deadline);
    await browser.close();
    options.signal?.removeEventListener("abort", cancel);
  }
  options.signal?.throwIfAborted();
  if (mode === "doctor") return { ...scope, status: "ready" as const, directory: null };
  const evidence: Evidence = { version: "web-onboarding-evidence-0.1", plan, browserVersion, paths };
  const sha = onboardingDigest(evidence);
  const verification = summarizePaths(plan, paths);
  const status = mode === "capture" ? verification : verification === "verified"
    && onboardingDigest(previous?.paths) === onboardingDigest(paths) ? "reproduced" : "unverified";
  const directory = join(output, `onboarding-${mode}-${randomUUID()}`);
  await mkdir(directory);
  await writeJson(join(directory, "evidence.json"), { sha256: sha, evidence });
  if (mode === "capture") {
    const drafts = ticketDrafts(evidence, sha, status);
    await writeJson(join(directory, "tickets.json"), drafts);
    await writeFile(join(directory, "tickets.md"), markdown(drafts), { flag: "wx" });
  } else {
    await writeJson(join(directory, "replay.json"), { status, expectedSha256: onboardingDigest(previous), actualSha256: sha,
      evidenceMatches: onboardingDigest(previous?.paths) === onboardingDigest(paths),
      recordedBrowser: previous?.browserVersion, replayBrowser: browserVersion });
  }
  return { ...scope, status, directory, paths: plan.paths.length, attemptsPerBuild, kind: plan.kind };
}
