import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentScheduler, IsolationProvider } from "../../../protocol/src/visual-agent.ts";
import { LocalProcessProvider, validateRunRoot } from "./isolation.ts";

export interface ConcurrentAgentSchedulerOptions {
  concurrency?: number;
  root?: string;
  timeoutMs?: number;
  provider?: IsolationProvider;
}

type IsolatedContext = { id: string; close(): Promise<void> };
type SlotWaiter = { resolve(): void; reject(error: unknown): void };

const SAFE_JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function abortError(code: string): DOMException {
  return new DOMException(code, "AbortError");
}

/** Reject on cancellation without abandoning the operation's rejection handlers. */
function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(error);
      },
    );
  });
}

/** Bounded scheduler with per-run directories and abort scopes; it never mutates cwd. */
export class ConcurrentAgentScheduler implements AgentScheduler {
  private readonly concurrency: number;
  private readonly root: string;
  private readonly timeoutMs: number;
  private readonly provider: IsolationProvider;
  private readonly activeIds = new Set<string>();
  private readonly controllers = new Set<AbortController>();
  private readonly running = new Set<Promise<unknown>>();
  private readonly waiters: SlotWaiter[] = [];
  private active = 0;
  private closed = false;
  private closePromise?: Promise<void>;

  constructor(options: ConcurrentAgentSchedulerOptions = {}) {
    this.concurrency = options.concurrency ?? 2;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1) {
      throw new Error("INVALID_CONCURRENCY");
    }
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 2_147_483_647) {
      throw new Error("INVALID_TIMEOUT");
    }
    this.root = resolve(options.root ?? "runs");
    this.provider = options.provider ?? new LocalProcessProvider();
  }

  run<T>(job: { id: string; input: unknown; execute: (context: { signal: AbortSignal; runRoot: string }) => Promise<T> }): Promise<T> {
    const task = this.runJob(job);
    this.running.add(task);
    void task.then(
      () => { this.running.delete(task); },
      () => { this.running.delete(task); },
    );
    return task;
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const reason = abortError("AGENT_CANCELLED");
    for (const controller of this.controllers) controller.abort(reason);
    for (const waiter of this.waiters.splice(0)) waiter.reject(abortError("SCHEDULER_CLOSED"));
    this.closePromise = Promise.allSettled([...this.running]).then(() => undefined);
    return this.closePromise;
  }

  private async runJob<T>(job: { id: string; input: unknown; execute: (context: { signal: AbortSignal; runRoot: string }) => Promise<T> }): Promise<T> {
    if (this.closed) throw new Error("SCHEDULER_CLOSED");
    if (typeof job.id !== "string" || !SAFE_JOB_ID.test(job.id) || job.id === "." || job.id === "..") {
      throw new Error("UNSAFE_JOB_ID");
    }
    if (this.activeIds.has(job.id)) throw new Error("DUPLICATE_JOB_ID");
    this.activeIds.add(job.id);

    let acquired = false;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let context: IsolatedContext | undefined;
    let failed = false;

    try {
      await this.acquire();
      acquired = true;
      if (this.closed) throw new Error("SCHEDULER_CLOSED");

      controller = new AbortController();
      this.controllers.add(controller);
      const timeout = new Error("AGENT_TIMEOUT");
      timer = setTimeout(() => controller!.abort(timeout), this.timeoutMs);
      const { signal } = controller;

      const available = Promise.resolve().then(() => this.provider.available());
      if (!await withAbort(available, signal)) throw new Error("ISOLATION_PROVIDER_UNAVAILABLE");

      const agentsRoot = resolve(this.root, "agents");
      const runRoot = resolve(agentsRoot, `${job.id}-${randomUUID()}`);
      if (!validateRunRoot(this.root, runRoot)) throw new Error("UNSAFE_RUN_ROOT");
      await withAbort(mkdir(runRoot, { recursive: true }), signal);

      const creating = Promise.resolve().then(() => this.provider.create({ runRoot, timeoutMs: this.timeoutMs }));
      try {
        context = await withAbort(creating, signal);
        const executing = Promise.resolve().then(() => job.execute({ signal, runRoot }));
        return await withAbort(executing, signal);
      } catch (error) {
        // A timed-out create may still allocate a context later; it must not leak.
        if (!context) void creating.then(lateContext => lateContext.close()).catch(() => undefined);
        throw error;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      if (controller) this.controllers.delete(controller);
      try {
        await context?.close();
      } catch (cleanupError) {
        // Cleanup is attempted, but must not replace the agent's original failure.
        if (!failed) throw cleanupError;
      } finally {
        this.activeIds.delete(job.id);
        if (acquired) this.release();
      }
    }
  }

  private async acquire(): Promise<void> {
    if (this.closed) throw new Error("SCHEDULER_CLOSED");
    if (this.active < this.concurrency) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.waiters.push({ resolve: resolvePromise, reject: rejectPromise });
    });
  }

  private release(): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      // Transfer the occupied slot directly to the next waiter.
      waiter.resolve();
    } else {
      this.active -= 1;
    }
  }
}
