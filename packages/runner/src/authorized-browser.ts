import type { AuthorizedTarget, BatchPlan } from "../../protocol/src/authorized-batch.ts";
import { fetchPinnedStatic } from "./authorized-network.ts";

export interface BatchInspection {
  status: "inspection-completed" | "issues-found" | "policy-limited" | "environment-failure";
  requests: number; bytes: number; blockedRequests: number; resourceFailures: number;
  canvasCount: number | null; overflow: boolean | null; pageErrors: number;
  missingResources: number; error: string | null;
}
export async function inspectAuthorizedTarget(
  target: AuthorizedTarget, budget: BatchPlan["budgetPerTarget"], signal: AbortSignal,
): Promise<BatchInspection> {
  const result: BatchInspection = { status: "environment-failure", requests: 0, bytes: 0,
    blockedRequests: 0, resourceFailures: 0, canvasCount: null, overflow: null, pageErrors: 0, missingResources: 0, error: null };
  signal.throwIfAborted();
  const { chromium } = await import("@playwright/test");
  // All permitted HTTP(S) traffic is fulfilled through the pinned transport, never continued.
  const browser = await chromium.launch({ headless: true, channel: process.env.PLAYRANGER_BROWSER_CHANNEL,
    proxy: { server: "http://127.0.0.1:9", bypass: "<-loopback>" },
    args: ["--disable-background-networking", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });
  const stop = () => { void browser.close().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  const seen = new Set<string>();
  let queue = Promise.resolve();
  let lastRequest = 0;
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: "block",
      acceptDownloads: false, permissions: [] });
    await context.exposeBinding("__playrangerPolicyBlocked", () => { result.blockedRequests++; });
    await context.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", () => {
        const notify = (window as unknown as { __playrangerPolicyBlocked: () => Promise<void> }).__playrangerPolicyBlocked;
        void notify().catch(() => {});
      });
    });
    const origins = [...new Set([target.url, ...target.resources.map(item => item.url)].map(raw => new URL(raw).origin))];
    const csp = `default-src 'none'; script-src ${origins.join(" ")} 'unsafe-inline' 'wasm-unsafe-eval'; style-src ${origins.join(" ")} 'unsafe-inline'; img-src ${origins.join(" ")} data:; font-src ${origins.join(" ")}; media-src ${origins.join(" ")}; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts`;
    await context.routeWebSocket("**/*", socket => { result.blockedRequests++; socket.close(); });
    const page = await context.newPage();
    page.on("pageerror", () => { result.pageErrors++; });
    page.on("dialog", dialog => { result.blockedRequests++; void dialog.dismiss().catch(() => {}); });
    context.on("page", popup => { result.blockedRequests++; void popup.close().catch(() => {}); });
    await context.route("**/*", async route => {
      const run = async () => {
        const req = route.request();
        const resource = target.resources.find(item => item.url === req.url() && item.kind === req.resourceType());
        const entry = req.url() === target.url && req.resourceType() === "document" && req.frame() === page.mainFrame() && !seen.has(target.url);
        if (signal.aborted || result.error || req.method() !== "GET" || (!resource && !entry)) {
          result.blockedRequests++; await route.abort(); return;
        }
        if (result.requests >= budget.maxRequests || result.bytes >= budget.maxBytes) {
          result.blockedRequests++; result.error = "BATCH_BUDGET_EXHAUSTED"; await route.abort(); return;
        }
        // Sequential, at most five upstream requests per second, including resource fan-out.
        const wait = Math.max(0, 200 - (Date.now() - lastRequest));
        if (wait) await new Promise<void>(resolve => setTimeout(resolve, wait));
        signal.throwIfAborted();
        lastRequest = Date.now(); result.requests++;
        try {
          const response = await fetchPinnedStatic(req.url(), signal, Math.min(4 * 1024 * 1024, budget.maxBytes - result.bytes),
            bytes => { result.bytes += bytes; });
          if (response.mime !== (entry ? "text/html" : resource!.mime) || !response.body.length) throw new Error("BATCH_RESOURCE_INVALID");
          seen.add(req.url());
          await route.fulfill({ status: response.status, body: response.body,
            headers: { "Content-Type": response.mime, "Content-Security-Policy": csp,
              "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
        } catch {
          result.resourceFailures++; result.error = "BATCH_RESOURCE_UNVERIFIED"; await route.abort().catch(() => {});
        }
      };
      queue = queue.then(run).catch(async () => { result.resourceFailures++; await route.abort().catch(() => {}); });
      await queue;
    });
    await page.goto(target.url, { waitUntil: "load", timeout: budget.maxMs });
    await queue;
    signal.throwIfAborted();
    const metrics = await page.evaluate(() => ({ canvasCount: document.querySelectorAll("canvas").length,
      overflow: document.documentElement.scrollWidth > window.innerWidth }));
    Object.assign(result, metrics);
    result.missingResources = target.resources.filter(item => !seen.has(item.url)).length;
    result.status = result.blockedRequests || result.error || result.missingResources ? "policy-limited"
      : result.pageErrors || result.resourceFailures || metrics.overflow || (target.requireCanvas && !metrics.canvasCount)
        ? "issues-found" : "inspection-completed";
  } catch { result.error ??= signal.aborted ? "BATCH_CANCELLED_OR_TIMEOUT" : "BATCH_PAGE_UNAVAILABLE"; }
  finally { signal.removeEventListener("abort", stop); await browser.close().catch(() => { result.status = "environment-failure"; result.error = "BATCH_CLOSE_FAILED"; }); }
  return result;
}
