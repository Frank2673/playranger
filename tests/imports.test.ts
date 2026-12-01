import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = join(projectRoot, "packages", "runner", "src", "cli.ts");

interface Edge { from: string; spec: string; typeOnly: boolean; dynamic: boolean }

/** 粗粒度但够用的导入扫描：静态（含 type-only）与 `await import("x")`。 */
function scanImports(file: string): Edge[] {
  const text = readFileSync(file, "utf8");
  const edges: Edge[] = [];
  const stat = /(?:^|\n)\s*(import|export)\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/g;
  for (const match of text.matchAll(stat)) {
    edges.push({ from: file, spec: match[3]!, typeOnly: Boolean(match[2]), dynamic: false });
  }
  const bare = /(?:^|\n)\s*import\s+["']([^"']+)["']/g;
  for (const match of text.matchAll(bare)) {
    edges.push({ from: file, spec: match[1]!, typeOnly: false, dynamic: false });
  }
  const dyn = /await\s+import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(dyn)) {
    edges.push({ from: file, spec: match[1]!, typeOnly: false, dynamic: true });
  }
  return edges;
}

function resolveSpecifier(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(from), spec);
  const candidates = [base, `${base}.ts`, join(base, "index.ts")];
  for (const candidate of candidates) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      // 继续试下一个候选
    }
  }
  return null;
}

/** 从 cli.ts 出发做传递闭包，收集运行时（非 type-only）外部包名。 */
function runtimePackages(): { visited: string[]; packages: Set<string>; dynamic: Set<string> } {
  const visited = new Set<string>();
  const packages = new Set<string>();
  const dynamic = new Set<string>();
  const queue = [cliPath];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    for (const edge of scanImports(file)) {
      if (!edge.spec.startsWith(".")) {
        if (edge.dynamic) dynamic.add(edge.spec);
        else if (!edge.typeOnly) packages.add(edge.spec);
        continue;
      }
      if (edge.typeOnly) continue; // type-only 导入在运行期被擦除
      const target = resolveSpecifier(file, edge.spec);
      if (target) queue.push(target);
    }
  }
  return { visited: [...visited], packages, dynamic };
}

describe("CLI 启动图（11-23）", () => {
  const graph = runtimePackages();

  test("扫描确实走完了 CLI 依赖（不是空图）", () => {
    expect(graph.visited.length).toBeGreaterThan(15);
    expect(graph.visited.some(file => file.endsWith("cli.ts"))).toBe(true);
    expect(graph.visited.some(file => file.endsWith("oracle.ts"))).toBe(true);
  });

  test("运行时依赖图里没有 Phaser / Vite / Lucide", () => {
    const forbidden = [...graph.packages].filter(spec =>
      spec === "phaser" || spec === "vite" || spec === "lucide" || spec.startsWith("phaser/"));
    expect(forbidden).toEqual([]);
  });

  test("Playwright 只允许动态导入，不允许静态 value 导入", () => {
    expect([...graph.packages].some(spec => spec.startsWith("@playwright/test"))).toBe(false);
    expect([...graph.dynamic]).toContain("@playwright/test");
  });
});
