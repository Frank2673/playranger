import type { RecoveryEvent } from "../../protocol/src/index.ts";

export class RecoveryBudget {
  private counts = { L1: 0, L2: 0, L3: 0 };
  request(level: RecoveryEvent["level"], evidenceId: string, change: string): RecoveryEvent | null {
    if (this.counts[level] >= 1) return null;
    this.counts[level]++;
    return { level, evidenceId, change, strategyVersion: level === "L3" ? 2 : 1 };
  }
}
