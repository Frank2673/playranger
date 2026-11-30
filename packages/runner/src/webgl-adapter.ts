import type { Browser, Page } from "@playwright/test";
import type { Action } from "../../protocol/src/index.ts";
// window.playranger 的 key 与形状由 protocol/src/bridge.ts 全局声明并单一维护。

/** 浏览器侧诊断（2026-11-09）：始终采集、有界、URL 去掉 query/hash，避免把凭据写进证据。 */
export interface BrowserDiagnostics {
  console: { type: string; text: string; location: string }[];
  pageErrors: string[];
  failedRequests: { url: string; error: string }[];
  /** 4xx/5xx 响应：`requestfailed` 抓不到 HTTP 层失败（404 也算成功响应），必须单独记。 */
  httpErrors: { url: string; status: number }[];
}

const MAX_CONSOLE = 200;
const MAX_ERRORS = 50;
const MAX_TEXT = 300;

function safeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return raw.slice(0, 200);
  }
}

/** 浏览器视口的单一事实源：复现记录里的 viewport 必须与真实打开的一致。 */
export const DEFAULT_VIEWPORT = { width: 1280, height: 720, dpr: 1 } as const;

export interface GpuIdentity { vendor: string; renderer: string; software: boolean }

/**
 * 软件光栅化名单。命中即说明帧时间量的是 CPU 光栅化耗时，
 * 不能作为硬件性能结论，也不能据此判红。
 * 名单是启发式：漏判只会让 `hardwareRepresentative` 偏乐观，因此报告必须同时写出 renderer 原文。
 */
const SOFTWARE_RENDERERS = [
  "swiftshader", "llvmpipe", "softpipe", "software rasterizer", "software adapter",
  "basic render", "basic display", "microsoft corporation", "google swangle",
  "warp", "mesa offscreen", "angle (software",
];

export function isSoftwareRenderer(vendor: string, renderer: string): boolean {
  const text = `${vendor} ${renderer}`.toLowerCase();
  return vendor === "none" || SOFTWARE_RENDERERS.some(token => text.includes(token));
}

/**
 * WebGL 渲染器身份的单一探测实现：l6 / 复现 / 巡检共用，避免三处各写一份漂移。
 * 在页面里新建离屏 canvas 取参数，不触碰被测页面自己的上下文。
 */
export async function probeGpuIdentity(page: Page): Promise<GpuIdentity> {
  const raw = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return { vendor: "none", renderer: "none" };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)) : "",
      renderer: ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
    };
  });
  return {
    vendor: String(raw.vendor ?? "").slice(0, 200),
    renderer: String(raw.renderer ?? "").slice(0, 200),
    software: isSoftwareRenderer(String(raw.vendor ?? ""), String(raw.renderer ?? "")),
  };
}

export class WebGlAdapter {
  private constructor(
    private readonly browser: Browser,
    private readonly page: Page,
    private readonly consoleMessages: { type: string; text: string; location: string }[],
    private readonly pageErrors: string[],
    private readonly failedRequests: { url: string; error: string }[],
    private readonly httpErrors: { url: string; status: number }[],
  ) {}

  /** 采集到的诊断快照（拷贝，调用方不能改内部状态）。 */
  diagnostics(): BrowserDiagnostics {
    return {
      console: this.consoleMessages.map(item => ({ ...item })),
      pageErrors: [...this.pageErrors],
      failedRequests: this.failedRequests.map(item => ({ ...item })),
      httpErrors: this.httpErrors.map(item => ({ ...item })),
    };
  }

  static async open(
    url: string,
    viewport: { width: number; height: number } = DEFAULT_VIEWPORT,
  ): Promise<WebGlAdapter> {
    // 惰性加载：@playwright/test 是 devDependency，全局安装的工具包里通常没有它。
    // 只有真正跑 l6 才需要浏览器；缺包时给出明确错误码，而不是让整个 CLI 起不来。
    let chromium: typeof import("@playwright/test").chromium;
    try {
      ({ chromium } = await import("@playwright/test"));
    } catch {
      throw new Error("PLAYWRIGHT_NOT_INSTALLED");
    }
    const channel = process.env.PLAYRANGER_BROWSER_CHANNEL;
    // 帧时间测量需要真 GPU：默认 headless（软件渲染 SwiftShader），量出来的是 CPU 光栅化耗时，
    // 不能当硬件结论。PLAYRANGER_HEADFUL=1 才开有头窗口并优先 D3D11/ANGLE。
    const headful = process.env.PLAYRANGER_HEADFUL === "1";
    const browser = await chromium.launch({
      headless: !headful,
      ...(headful ? { args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] } : {}),
      ...(channel ? { channel } : {}),
    });
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
    });
    const debug = process.env.PLAYRANGER_DEBUG === "1";
    // 无论 debug 与否都采集：L6 失败时唯一能解释「为什么」的线索常常只在这里。
    const consoleMessages: { type: string; text: string; location: string }[] = [];
    const pageErrors: string[] = [];
    const failedRequests: { url: string; error: string }[] = [];
    const httpErrors: { url: string; status: number }[] = [];
    page.on("response", response => {
      if (response.status() >= 400 && httpErrors.length < MAX_ERRORS) {
        httpErrors.push({ url: safeUrl(response.url()), status: response.status() });
      }
    });
    page.on("console", msg => {
      if (consoleMessages.length < MAX_CONSOLE) {
        const location = msg.location();
        consoleMessages.push({
          type: msg.type(),
          text: msg.text().slice(0, MAX_TEXT),
          location: location?.url ? safeUrl(location.url) : "",
        });
      }
      if (debug) console.error(`[browser:${msg.type()}] ${msg.text()}`);
    });
    page.on("pageerror", error => {
      if (pageErrors.length < MAX_ERRORS) pageErrors.push(error.message.slice(0, MAX_TEXT));
      if (debug) console.error(`[pageerror] ${error.message}`);
    });
    page.on("requestfailed", request => {
      if (failedRequests.length < MAX_ERRORS) {
        failedRequests.push({ url: safeUrl(request.url()), error: request.failure()?.errorText ?? "" });
      }
      if (debug) console.error(`[requestfailed] ${request.url()} ${request.failure()?.errorText ?? ""}`);
    });
    const separator = url.includes("?") ? "&" : "?";
    await page.goto(`${url}${separator}playranger=1`, { waitUntil: "domcontentloaded" });
    try {
      // 等的是注入方发布的桥本身 + observe 方法可用，而不是某个静态 .state 属性。
      // observe() 是活性 getter（每次返回 session.observe()），读它才不会拿到过期快照。
      await page.waitForFunction(
        () => typeof window.playranger?.observe === "function",
        null,
        { timeout: 90000 },
      );
    } catch (error) {
      if (debug) {
        const info = await page.evaluate(() => ({
          href: location.href,
          hasCreateTuanjieInstance: typeof (window as any).createTuanjieInstance,
          hasPlayranger: typeof window.playranger?.observe === "function",
          bridgeMembers: window.playranger ? Object.keys(window.playranger) : null,
          canvas: Boolean(document.querySelector("canvas")),
          bodyText: document.body.innerText.slice(0, 500),
        }));
        console.error("[adapter-debug]", JSON.stringify(info));
      }
      throw error;
    }
    return new WebGlAdapter(browser, page, consoleMessages, pageErrors, failedRequests, httpErrors);
  }

  async observe<T = any>(): Promise<T> {
    return (await this.page.evaluate(() => window.playranger!.observe())) as T;
  }

  /**
   * WebGL 渲染器身份。用于判定帧时间是否可解释：SwiftShader/llvmpipe 是软件光栅化，
   * 量出来的 p95 只说明“这台机器没给浏览器 GPU”，不能作为硬件性能结论。
   */
  async gpuInfo(): Promise<{ vendor: string; renderer: string }> {
    const identity = await probeGpuIdentity(this.page);
    return { vendor: identity.vendor, renderer: identity.renderer };
  }

  async act(action: unknown): Promise<void> {
    await this.page.evaluate(
      value => window.playranger!.act(value as Action),
      action,
    );
  }

  async screenshot(path: string): Promise<void> {
    await this.page.screenshot({ path });
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}
