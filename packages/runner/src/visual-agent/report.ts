import type { VisualRunReport } from "../../../protocol/src/visual-agent.ts";

const inline = (value: unknown): string => String(value).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");
const frameList = (frameIds: readonly string[]): string => frameIds.length ? frameIds.map(inline).join(", ") : "none";

/** Render only facts present in the report; unavailable execution is never upgraded to success. */
export function renderVisualReport(report: VisualRunReport): string {
  const lines = [
    "# Visual Game Test Report", "",
    "## Verdict", "",
    `- Verdict: ${report.status}`,
    `- Reason: ${inline(report.reason)}`,
    `- Task: ${inline(report.taskId)}`,
    `- Target: ${inline(report.target)}`,
    `- Started: ${report.startedAt}`,
    `- Ended: ${report.endedAt}`,
    `- Elapsed: ${report.elapsedMs} ms`,
    `- Actions: ${report.actions}`,
    `- Model calls: ${report.modelCalls}`,
    `- Provider: ${report.provider.mode} / ${inline(report.provider.model)}`, "",
    "Verdict scope: applies only to the listed visual checks. Missing or unclear evidence is not success.", "",
    "## Evidence Boundary", "",
    "Screen-only: no DOM, structured bridge (`window.playranger`), game API, internal game state, or process memory was used.",
    "Windows native, VLA, and VM execution are not verified by this report. No success is claimed for unavailable or unexercised providers.", "",
    "## Checks", "",
  ];
  if (report.checks.length === 0) lines.push("None recorded; this is not a pass.");
  for (const item of report.checks) {
    lines.push(`- ${inline(item.id)} / ${item.status} / frames: ${frameList(item.frameIds)}`, `  ${inline(item.detail)}`);
  }

  lines.push("", "## Anomalies", "");
  if (report.anomalies.length === 0) lines.push("None recorded; this does not prove anomaly-free behavior.");
  for (const item of report.anomalies) {
    lines.push(`- ${inline(item.id)} / ${inline(item.kind)} / action: ${item.action} / at: ${item.atMs} ms / frame: ${item.frameId ? inline(item.frameId) : "none"}`,
      `  ${inline(item.detail)}`);
  }

  lines.push("", "## Branch Coverage", "");
  if (report.branches.branches.length === 0) lines.push("None recorded; branch coverage is unavailable.");
  for (const branch of report.branches.branches) {
    lines.push(`- ${inline(branch.id)} / ${branch.outcome} / visits: ${branch.visits} / frames: ${frameList(branch.frameIds)}`);
  }

  lines.push("", "## Metrics", "",
    `- perceptionHz: ${report.metrics.perceptionHz}`,
    `- p95ActionLatencyMs: ${report.metrics.p95ActionLatencyMs}`,
    `- loopProbability: ${report.metrics.loopProbability}`,
    `- anomalyRecall: ${report.metrics.anomalyRecall === null ? "unavailable (not measured)" : report.metrics.anomalyRecall}`, "",
    "## Evidence Hashes (SHA-256)", "");
  const evidence = Object.entries(report.evidence);
  if (evidence.length === 0) lines.push("None recorded; no evidence integrity claim can be made.");
  for (const [path, hash] of evidence) lines.push(`- ${inline(path)}: ${hash}`);

  lines.push("", "## Limitations", "");
  if (report.limitations.length === 0) {
    lines.push("None supplied; this does not establish Windows, VLA, or VM availability or success.");
  } else {
    lines.push(...report.limitations.map(item => `- ${inline(item)}`));
  }
  return lines.join("\n") + "\n";
}
