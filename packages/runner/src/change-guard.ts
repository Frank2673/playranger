import { createHash } from "node:crypto";
import { canonical } from "../../protocol/src/index.ts";
import { DesignContractSchema, type DesignContract } from "./design-contract.ts";

export interface FileChange { path: string; before: string; after: string }
export interface RegressionCheck { id: string; before: "pass" | "fail" | "not-run"; after: "pass" | "fail" | "not-run" }
export interface ChangeGuardResult {
  status: "blocked" | "checks-passed-pending-human-review";
  blockers: string[];
  changedFiles: number;
  conservativeChangedLines: number;
  contractSha256: string;
  changeSha256: string;
  executionAuthorized: false;
}
// 只检查提案，不提供真实项目写入工具；用户审批不能由模型字符串替代。
export function assessChange(
  raw: DesignContract, changes: FileChange[], checks: RegressionCheck[],
): ChangeGuardResult {
  const contract = DesignContractSchema.parse(raw);
  const blockers: string[] = [];
  if (contract.intentStatus !== "user-approved") blockers.push("DESIGN_INTENT_NOT_APPROVED");
  const uniquePaths = new Set<string>();
  let lines = 0;
  for (const change of changes) {
    if (change.before === change.after) continue;
    if (uniquePaths.has(change.path)) blockers.push("DUPLICATE_CHANGE_PATH");
    uniquePaths.add(change.path);
    if (!contract.changeBudget.allowedFiles.includes(change.path)) blockers.push(`OUT_OF_SCOPE:${change.path}`);
    if (contract.changeBudget.protectedFiles.includes(change.path)) blockers.push(`PROTECTED_FILE:${change.path}`);
    lines += change.before.split(/\r?\n/).length + change.after.split(/\r?\n/).length;
  }
  if (!uniquePaths.size) blockers.push("NO_CHANGE");
  if (uniquePaths.size > contract.changeBudget.maxFiles) blockers.push("FILE_BUDGET_EXCEEDED");
  if (lines > contract.changeBudget.maxChangedLines) blockers.push("LINE_BUDGET_EXCEEDED");
  const seen = new Set<string>();
  for (const check of checks) {
    if (seen.has(check.id)) blockers.push(`DUPLICATE_CHECK:${check.id}`);
    seen.add(check.id);
    if (check.before === "pass" && check.after !== "pass") blockers.push(`REGRESSION:${check.id}`);
  }
  for (const id of contract.changeBudget.requiredChecks) {
    const check = checks.find(item => item.id === id);
    if (!check || check.after !== "pass") blockers.push(`REQUIRED_CHECK_NOT_PASSED:${id}`);
  }
  const hash = (input: unknown) => createHash("sha256").update(canonical(input)).digest("hex");
  return {
    status: blockers.length ? "blocked" : "checks-passed-pending-human-review",
    blockers: [...new Set(blockers)], changedFiles: uniquePaths.size,
    conservativeChangedLines: lines, contractSha256: hash(contract), changeSha256: hash(changes),
    executionAuthorized: false,
  };
}
