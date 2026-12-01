import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AgentScheduler, IsolationProvider } from "../packages/protocol/src/visual-agent.ts";
import { ConcurrentAgentScheduler } from "../packages/runner/src/visual-agent/scheduler.ts";
import { LocalProcessProvider, VmIsolationProvider, validateRunRoot } from "../packages/runner/src/visual-agent/isolation.ts";

const tempRoots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "playranger-visual-agent-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fakeProvider(options: {
  available?: boolean;
  create?: (options: { runRoot: string; timeoutMs: number }) => Promise<{ id: string; close(): Promise<void> }>;
} = {}) {
  const contexts: Array<{ id: string; close: Mock<() => Promise<void>> }> = [];
  const create = vi.fn(async ({ runRoot, timeoutMs }: { runRoot: string; timeoutMs: number }) => {
    await stat(runRoot);
    const created = options.create
      ? await options.create({ runRoot, timeoutMs })
      : { id: `fake-${contexts.length}`, close: async () => {} };
    const context = { id: created.id, close: vi.fn(created.close) };
    contexts.push(context);
    return context;
  });
  const provider: IsolationProvider = {
    id: "fake-local",
    kind: "local-process",
    available: vi.fn(async () => options.available ?? true),
    create,
  };
  return { provider, contexts, create };
}

function job<T>(id: string, execute: (context: { signal: AbortSignal; runRoot: string }) => Promise<T>) {
  return { id, input: {}, execute };
}

describe("ConcurrentAgentScheduler", () => {
  it("bounds work at the default concurrency and preserves input result order", async () => {
    const root = await tempRoot();
    const { provider } = fakeProvider();
    const scheduler: AgentScheduler = new ConcurrentAgentScheduler({ root, provider });
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const started: string[] = [];
    let active = 0;
    let maximum = 0;
    const runs = ["a", "b", "c", "d"].map((id, index) => scheduler.run(job(id, async () => {
      started.push(id);
      active += 1;
      maximum = Math.max(maximum, active);
      await gates[index]!.promise;
      active -= 1;
      return id;
    })));

    await vi.waitFor(() => expect([...started].sort()).toEqual(["a", "b"]));
    gates[0]!.resolve();
    await vi.waitFor(() => expect([...started].sort()).toEqual(["a", "b", "c"]));
    expect(started).not.toContain("d");
    gates[2]!.resolve();
    await vi.waitFor(() => expect([...started].sort()).toEqual(["a", "b", "c", "d"]));
    gates[1]!.resolve();
    gates[3]!.resolve();

    await expect(Promise.all(runs)).resolves.toEqual(["a", "b", "c", "d"]);
    expect(maximum).toBe(2);
    await scheduler.close();
  });

  it("passes the default timeout to each isolated context", async () => {
    const root = await tempRoot();
    const { provider, create } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider });

    await expect(scheduler.run(job("defaults", async () => "ok"))).resolves.toBe("ok");
    expect(create).toHaveBeenCalledWith({ runRoot: expect.any(String), timeoutMs: 60_000 });
    await scheduler.close();
  });

  it("rejects a duplicate active job id without creating a second context", async () => {
    const root = await tempRoot();
    const { provider, contexts } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider });
    const gate = deferred();
    const first = scheduler.run(job("same", async () => { await gate.promise; return "first"; }));

    await vi.waitFor(() => expect(contexts).toHaveLength(1));
    await expect(scheduler.run(job("same", async () => "second"))).rejects.toThrow("DUPLICATE_JOB_ID");
    expect(contexts).toHaveLength(1);
    gate.resolve();
    await expect(first).resolves.toBe("first");
    await scheduler.close();
  });

  it.each(["", ".", "..", "../escape", "a/b", "a\\b", "white space", "a\0b", "a".repeat(121)])(
    "rejects unsafe job id %j before creating a context",
    async id => {
      const root = await tempRoot();
      const { provider, create } = fakeProvider();
      const scheduler = new ConcurrentAgentScheduler({ root, provider });

      await expect(scheduler.run(job(id, async () => "unreachable"))).rejects.toThrow("UNSAFE_JOB_ID");
      expect(create).not.toHaveBeenCalled();
      await scheduler.close();
    },
  );

  it.each([0, -1, 1.5, Number.NaN])("rejects invalid concurrency %s", concurrency => {
    expect(() => new ConcurrentAgentScheduler({ concurrency })).toThrow("INVALID_CONCURRENCY");
  });

  it("gives every job a distinct artifact root without changing process cwd", async () => {
    const root = await tempRoot();
    const originalCwd = process.cwd();
    const { provider } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider });
    const runRoots = await Promise.all(["agent.one", "agent-two"].map(id => scheduler.run(job(id, async ({ runRoot, signal }) => {
      expect(signal.aborted).toBe(false);
      expect(process.cwd()).toBe(originalCwd);
      await writeFile(join(runRoot, "artifact.txt"), id);
      return runRoot;
    }))));

    expect(new Set(runRoots).size).toBe(2);
    for (const [index, runRoot] of runRoots.entries()) {
      const id = index === 0 ? "agent.one" : "agent-two";
      expect(dirname(runRoot)).toBe(join(root, "agents"));
      expect(basename(runRoot).startsWith(`${id}-`)).toBe(true);
      expect(validateRunRoot(root, runRoot)).toBe(true);
      await expect(readFile(join(runRoot, "artifact.txt"), "utf8")).resolves.toBe(id);
    }
    expect(process.cwd()).toBe(originalCwd);
    await scheduler.close();
  });

  it("keeps cancellation and abort signals isolated between agents", async () => {
    const root = await tempRoot();
    const { provider, contexts } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider, concurrency: 2 });
    const cancelled = new DOMException("cancelled by agent", "AbortError");
    let survivingSignal: AbortSignal | undefined;

    const first = scheduler.run(job("cancelled", async () => { throw cancelled; }));
    const second = scheduler.run(job("survivor", async ({ signal }) => {
      survivingSignal = signal;
      return "completed";
    }));

    await expect(first).rejects.toBe(cancelled);
    await expect(second).resolves.toBe("completed");
    expect(survivingSignal?.aborted).toBe(false);
    expect(contexts).toHaveLength(2);
    expect(contexts.every(context => context.close.mock.calls.length === 1)).toBe(true);
    await scheduler.close();
  });

  it("aborts active runs on close and cleans every context", async () => {
    const root = await tempRoot();
    const { provider, contexts } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider, concurrency: 2 });
    const reasons: unknown[] = [];
    const runs = ["one", "two"].map(id => scheduler.run(job(id, ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => { reasons.push(signal.reason); reject(signal.reason); }, { once: true });
    }))));

    await vi.waitFor(() => expect(contexts).toHaveLength(2));
    const outcomes = Promise.allSettled(runs);
    await scheduler.close();
    const results = await outcomes;

    expect(results.every(result => result.status === "rejected")).toBe(true);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ name: "AbortError" });
    }
    expect(reasons).toHaveLength(2);
    expect(contexts.every(context => context.close.mock.calls.length === 1)).toBe(true);
    await expect(scheduler.run(job("after-close", async () => "no"))).rejects.toThrow("SCHEDULER_CLOSED");
  });

  it("times out a run, aborts its signal, and closes its context", async () => {
    const root = await tempRoot();
    const { provider, contexts } = fakeProvider();
    const scheduler = new ConcurrentAgentScheduler({ root, provider, timeoutMs: 20 });
    let reason: unknown;

    const run = scheduler.run(job("slow", ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => { reason = signal.reason; reject(signal.reason); }, { once: true });
    })));
    await expect(run).rejects.toThrow("AGENT_TIMEOUT");
    expect(reason).toBeInstanceOf(Error);
    expect(reason).toMatchObject({ message: "AGENT_TIMEOUT" });
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.close).toHaveBeenCalledTimes(1);
    await scheduler.close();
  });

  it("closes a context that arrives after its creation timed out", async () => {
    const root = await tempRoot();
    const late = deferred<{ id: string; close(): Promise<void> }>();
    const { provider } = fakeProvider({ create: () => late.promise });
    const scheduler = new ConcurrentAgentScheduler({ root, provider, timeoutMs: 20 });

    await expect(scheduler.run(job("late", async () => "unreachable"))).rejects.toThrow("AGENT_TIMEOUT");
    const context = { id: "late-context", close: vi.fn(async () => {}) };
    late.resolve(context);
    await vi.waitFor(() => expect(context.close).toHaveBeenCalledTimes(1));
    await scheduler.close();
  });

  it("preserves provider creation failures and never executes the job", async () => {
    const root = await tempRoot();
    const failure = new Error("provider exploded");
    const { provider } = fakeProvider({ create: async () => { throw failure; } });
    const scheduler = new ConcurrentAgentScheduler({ root, provider });
    const execute = vi.fn(async () => "unreachable");

    await expect(scheduler.run(job("provider-failure", execute))).rejects.toBe(failure);
    expect(execute).not.toHaveBeenCalled();
    await scheduler.close();
  });

  it("rejects an unavailable provider before context creation", async () => {
    const root = await tempRoot();
    const { provider, create } = fakeProvider({ available: false });
    const scheduler = new ConcurrentAgentScheduler({ root, provider });

    await expect(scheduler.run(job("unavailable", async () => "unreachable"))).rejects.toThrow("ISOLATION_PROVIDER_UNAVAILABLE");
    expect(create).not.toHaveBeenCalled();
    await scheduler.close();
  });

  it("preserves an agent error even when context cleanup also fails", async () => {
    const root = await tempRoot();
    const agentFailure = new Error("agent failed");
    const close = vi.fn(async () => { throw new Error("cleanup failed"); });
    const { provider } = fakeProvider({ create: async () => ({ id: "bad-cleanup", close }) });
    const scheduler = new ConcurrentAgentScheduler({ root, provider });

    await expect(scheduler.run(job("agent-failure", async () => { throw agentFailure; }))).rejects.toBe(agentFailure);
    expect(close).toHaveBeenCalledTimes(1);
    await scheduler.close();
  });
});

describe("local process isolation", () => {
  it("removes only its empty session marker and preserves user artifacts", async () => {
    const root = await tempRoot();
    const runRoot = join(root, "run");
    await mkdir(runRoot);
    await writeFile(join(runRoot, "keep.txt"), "user data");
    const provider = new LocalProcessProvider();
    const context = await provider.create({ runRoot, timeoutMs: 60_000 });
    const marker = (await readdir(runRoot)).find(name => name.startsWith(".playranger-session"));

    expect(await provider.available()).toBe(true);
    expect(context.id).not.toBe("");
    expect(marker).toBeDefined();
    await context.close();
    await context.close();

    await expect(readFile(join(runRoot, "keep.txt"), "utf8")).resolves.toBe("user data");
    await expect(stat(join(runRoot, marker!))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not remove a session marker that has become nonempty", async () => {
    const root = await tempRoot();
    const runRoot = join(root, "run");
    await mkdir(runRoot);
    const provider = new LocalProcessProvider();
    const context = await provider.create({ runRoot, timeoutMs: 60_000 });
    const marker = (await readdir(runRoot)).find(name => name.startsWith(".playranger-session"))!;
    await writeFile(join(runRoot, marker), "not ours to delete");

    await context.close();
    await expect(readFile(join(runRoot, marker), "utf8")).resolves.toBe("not ours to delete");
  });

  it("invokes injected cleanup once without deleting the run directory", async () => {
    const root = await tempRoot();
    const runRoot = join(root, "run");
    await mkdir(runRoot);
    await writeFile(join(runRoot, "keep.txt"), "user data");
    const cleanup = vi.fn(async () => {});
    const provider = new LocalProcessProvider({ cleanup });
    const context = await provider.create({ runRoot, timeoutMs: 60_000 });

    await context.close();
    await context.close();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledWith(runRoot);
    await expect(readFile(join(runRoot, "keep.txt"), "utf8")).resolves.toBe("user data");
  });
});

describe("VM isolation honesty", () => {
  it("reports unavailable and refuses to create a VM without an adapter", async () => {
    const provider = new VmIsolationProvider();

    await expect(provider.available()).resolves.toBe(false);
    await expect(provider.create({ runRoot: resolve("unused"), timeoutMs: 60_000 })).rejects.toThrow("VM_PROVIDER_UNAVAILABLE");
  });

  it("delegates only to an explicitly injected VM adapter", async () => {
    const context = { id: "real-vm-context", close: vi.fn(async () => {}) };
    const adapter: IsolationProvider = {
      id: "explicit-vm",
      kind: "vm",
      available: vi.fn(async () => true),
      create: vi.fn(async () => context),
    };
    const provider = new VmIsolationProvider(adapter);
    const options = { runRoot: resolve("run"), timeoutMs: 1234 };

    await expect(provider.available()).resolves.toBe(true);
    await expect(provider.create(options)).resolves.toBe(context);
    expect(adapter.create).toHaveBeenCalledWith(options);
  });

  it("refuses to present a local adapter as a VM", () => {
    const local: IsolationProvider = {
      id: "local",
      kind: "local-process",
      available: async () => true,
      create: async () => ({ id: "local", close: async () => {} }),
    };
    expect(() => new VmIsolationProvider(local)).toThrow("VM_ADAPTER_KIND_INVALID");
  });
});

describe("validateRunRoot", () => {
  it("accepts normalized descendants and rejects traversal or prefix siblings", async () => {
    const root = await tempRoot();
    const outside = await tempRoot();

    expect(validateRunRoot(root, join(root, "agents", "one"))).toBe(true);
    expect(validateRunRoot(root, join(root, "agents", "..", "agents", "two"))).toBe(true);
    expect(validateRunRoot(root, root)).toBe(false);
    expect(validateRunRoot(root, join(root, "..", "escape"))).toBe(false);
    expect(validateRunRoot(root, `${root}-sibling`)).toBe(false);
    expect(validateRunRoot(root, outside)).toBe(false);
    expect(validateRunRoot(root, join(root, "agents", "..", "..", "escape"))).toBe(false);
  });
});
