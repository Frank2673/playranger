import { join } from "node:path";
import { verifyFixtureCycle } from "../packages/runner/src/cycle-verification.ts";

const root = process.cwd();
const output = join(root, "runs");
const result = await verifyFixtureCycle(root, output);
console.log(JSON.stringify({ directory: result.directory, ...result.report }, null, 2));
if (!result.report.passed) process.exitCode = 1;
