import type { Browser, BrowserContext, Page } from "@playwright/test";
import { PilotSnapshotSchema, checkPilotFacts, type PilotSnapshot } from "../../protocol/src/pilot.ts";
import type { PilotBridge } from "../../sdk-web/src/pilot.ts";
import { onboardingDigest, type OnboardingPath, type Trace } from "./onboarding.ts";

type TestWindow = Window & { __playrangerPilot?: PilotBridge };
const url = "https://playranger.invalid/onboarding";
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-same-origin";

function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("ONBOARDING_BRIDGE_TIMEOUT")), 5000);
  })]).finally(() => clearTimeout(timer));
}

function validateSnapshot(raw: unknown, projectId: string, buildId: string) {
  const parsed = PilotSnapshotSchema.safeParse(raw);
  if (!parsed.success || parsed.data.projectId !== projectId || parsed.data.buildId !== buildId
    || parsed.data.rng.kind === "uncontrolled") throw new Error("ONBOARDING_BRIDGE_INVALID");
  return parsed.data;
}

function stateDigest(snapshot: PilotSnapshot, path: OnboardingPath) {
  const allowedFacts = [...new Set(path.checks.map(check => check.fact))];
  return onboardingDigest({
    checkpointId: snapshot.checkpointId, rng: snapshot.rng, terminal: snapshot.terminal,
    actions: snapshot.legalActions.map(action => action.id).sort(),
    facts: allowedFacts.map(key => [key, Object.hasOwn(snapshot.facts, key) ? [snapshot.facts[key]] : []]),
  });
}

async function openPage(context: BrowserContext, html: Buffer) {
  let served = false;
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.route("**/*", route => {
    const request = route.request();
    if (!served && request.url() === url && request.method() === "GET" && request.isNavigationRequest()) {
      served = true;
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html, headers: {
        "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      } });
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(5000);
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  if (!response?.ok()) throw new Error("ONBOARDING_PAGE_UNAVAILABLE");
  return page;
}

async function reset(page: Page, path: OnboardingPath) {
  return bounded(page.evaluate(async id => {
    const bridge = (window as TestWindow).__playrangerPilot;
    if (!bridge || typeof bridge.observe !== "function" || typeof bridge.reset !== "function" || typeof bridge.act !== "function") return null;
    const start = await bridge.reset(id);
    const observed = await bridge.observe();
    return { start, observed };
  }, path.id));
}

export async function exercisePath(
  browser: Browser, html: Buffer, projectId: string, buildId: string, path: OnboardingPath, probe: boolean,
) {
  const context = await browser.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false,
    viewport: { width: 1280, height: 720 } });
  try {
    const page = await openPage(context, html);
    const response = await reset(page, path);
    let state = validateSnapshot(response?.start, projectId, buildId);
    const observed = validateSnapshot(response?.observed, projectId, buildId);
    const initial = stateDigest(state, path);
    if (observed.observationId !== state.observationId || stateDigest(observed, path) !== initial) {
      throw new Error("ONBOARDING_STATE_DRIFT");
    }
    if (state.terminal || !state.legalActions.some(action => action.id === path.actions[0])) {
      throw new Error("ONBOARDING_ACTION_UNAVAILABLE");
    }
    if (probe) return { initial };
    const states = [initial];
    for (const actionId of path.actions) {
      if (state.terminal || !state.legalActions.some(action => action.id === actionId)) {
        throw new Error("ONBOARDING_ACTION_UNAVAILABLE");
      }
      const command = { actionId, expectedObservationId: state.observationId };
      const raw = await bounded(page.evaluate(value => (window as TestWindow).__playrangerPilot!.act(value), command));
      const next = validateSnapshot(raw, projectId, buildId);
      if (next.observationId === state.observationId || next.checkpointId !== state.checkpointId) {
        throw new Error("ONBOARDING_RECEIPT_INVALID");
      }
      state = next;
      states.push(stateDigest(state, path));
    }
    const results = checkPilotFacts(state, path.checks).map(({ id, verdict, actual }) => ({ id, verdict, actual: actual ?? null }));
    return {
      initial, states, results, digest: onboardingDigest({ states, results }),
      failures: results.filter(result => result.verdict === "fail").map(result => result.id),
      unverified: results.filter(result => result.verdict === "unverified").map(result => result.id),
    } satisfies Trace;
  } finally {
    await context.close();
  }
}
