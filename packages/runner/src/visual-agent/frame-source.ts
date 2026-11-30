import { createHash } from "node:crypto";
import type { VisualFrame } from "../../../protocol/src/visual-agent.ts";

export interface FrameCapture {
  png: Uint8Array;
  width: number;
  height: number;
}

export interface FrameSourceOptions {
  binding: string;
  capture(timeoutMs: number): Promise<FrameCapture>;
  hz?: number;
  fastHz?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class FrameSampler {
  private readonly binding: string;
  private readonly capture: (timeoutMs: number) => Promise<FrameCapture>;
  private readonly hz: number;
  private readonly fastHz: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private sequence = 0;
  private nextAt = 0;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: FrameSourceOptions) {
    this.binding = options.binding;
    this.capture = options.capture;
    this.hz = options.hz ?? 4;
    this.fastHz = options.fastHz ?? 8;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    if (!Number.isFinite(this.hz) || this.hz <= 0 || this.hz > 20 || this.fastHz < this.hz || this.fastHz > 40) {
      throw new Error("FRAME_RATE_INVALID");
    }
  }

  async captureFresh(timeoutMs = 2000, fast = false, signal?: AbortSignal): Promise<VisualFrame> {
    if (signal?.aborted) throw new Error("FRAME_CAPTURE_ABORTED");
    const operation = this.tail.then(() => this.captureOne(timeoutMs, fast, signal));
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  assertFresh(frame: VisualFrame, now = this.now(), maxAgeMs = 750): void {
    const age = now - frame.capturedAtMs;
    if (frame.binding !== this.binding || age < 0 || age > maxAgeMs) throw new Error("FRAME_STALE");
  }

  private async captureOne(timeoutMs: number, fast: boolean, signal?: AbortSignal): Promise<VisualFrame> {
    const rate = fast ? this.fastHz : this.hz;
    const wait = this.nextAt - this.now();
    if (wait > 0) await this.sleep(wait);
    if (signal?.aborted) throw new Error("FRAME_CAPTURE_ABORTED");
    const startedAt = this.now();
    this.nextAt = startedAt + Math.ceil(1000 / rate);
    const captured = await this.capture(timeoutMs);
    if (signal?.aborted) throw new Error("FRAME_CAPTURE_ABORTED");
    const id = `frame-${String(++this.sequence).padStart(6, "0")}`;
    return {
      id, binding: this.binding, capturedAtMs: this.now(), width: captured.width, height: captured.height,
      sha256: createHash("sha256").update(captured.png).digest("hex"), png: new Uint8Array(captured.png),
    };
  }
}
