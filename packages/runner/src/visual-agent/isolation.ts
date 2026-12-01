import { randomUUID } from "node:crypto";
import { lstat, mkdir, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { IsolationProvider } from "../../../protocol/src/visual-agent.ts";

export interface LocalProcessProviderOptions {
  /** Optional process-scope cleanup. It must not recursively remove the run root. */
  cleanup?: (runRoot: string) => void | Promise<void>;
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** A directory/process scope, not a security boundary or a recursively disposable directory. */
export class LocalProcessProvider implements IsolationProvider {
  readonly id = "local-process";
  readonly kind = "local-process" as const;
  private readonly cleanup?: LocalProcessProviderOptions["cleanup"];

  constructor(options: LocalProcessProviderOptions = {}) {
    this.cleanup = options.cleanup;
  }

  async available(): Promise<boolean> {
    return true;
  }

  async create(options: { runRoot: string; timeoutMs: number }): Promise<{ id: string; close(): Promise<void> }> {
    const runRoot = resolve(options.runRoot);
    await mkdir(runRoot, { recursive: true });
    const marker = `.playranger-session-${randomUUID()}`;
    const markerPath = resolve(runRoot, marker);
    await writeFile(markerPath, "", { flag: "wx" });
    let closePromise: Promise<void> | undefined;

    return {
      id: `local-${randomUUID()}`,
      close: () => {
        closePromise ??= this.closeScope(runRoot, markerPath);
        return closePromise;
      },
    };
  }

  private async closeScope(runRoot: string, markerPath: string): Promise<void> {
    try {
      const marker = await lstat(markerPath);
      // Never follow links or remove a marker that has acquired user content.
      if (marker.isFile() && marker.size === 0) await unlink(markerPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await this.cleanup?.(runRoot);
  }
}

/** Explicit adapter gate: the default implementation never claims to provide a VM. */
export class VmIsolationProvider implements IsolationProvider {
  private readonly adapter?: IsolationProvider;

  constructor(adapter?: IsolationProvider) {
    if (adapter && adapter.kind !== "vm") throw new Error("VM_ADAPTER_KIND_INVALID");
    this.adapter = adapter;
  }

  get id(): string {
    return this.adapter?.id ?? "vm";
  }

  readonly kind = "vm" as const;

  async available(): Promise<boolean> {
    return this.adapter ? this.adapter.available() : false;
  }

  async create(options: { runRoot: string; timeoutMs: number }): Promise<{ id: string; close(): Promise<void> }> {
    if (!this.adapter || !await this.adapter.available()) throw new Error("VM_PROVIDER_UNAVAILABLE");
    return this.adapter.create(options);
  }
}

/** Lexical containment for a strict descendant; the root itself is not a valid run root. */
export function validateRunRoot(root: string, candidate: string): boolean {
  if (root.includes("\0") || candidate.includes("\0")) return false;
  const base = resolve(root);
  const target = resolve(candidate);
  const rel = relative(base, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && basename(target) !== "";
}
