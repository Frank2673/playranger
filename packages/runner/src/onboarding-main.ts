import { mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { hintFor } from "./errors.ts";
import { makeStarter, runOnboarding } from "./onboarding-run.ts";
import { assertInside, runsRoot } from "./paths.ts";
import { resolveRoot } from "./root.ts";

const help = `PlayRaanger Web developer onboarding
  npm run onboarding -- starter --kit <new-directory>
  npm run onboarding -- doctor --kit <directory> [--grant <file.json>]
  npm run onboarding -- capture --kit <directory> [--grant <file.json>]
  npm run onboarding -- replay --kit <directory> --bundle <evidence.json> [--grant <file.json>]

  Use PLAYRANGER_BROWSER_CHANNEL=msedge for an existing Edge installation.
  Only self-contained local test builds. No model or upload.`;

const controller = new AbortController();
const stop = () => controller.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  const [mode, ...args] = process.argv.slice(2);
  if (!mode || mode === "--help") {
    console.log(help);
  } else {
    const { values, tokens } = parseArgs({ args, strict: true, tokens: true, options: {
      kit: { type: "string" }, grant: { type: "string" }, bundle: { type: "string" },
    } });
    const names = tokens.flatMap(token => token.kind === "option" ? [token.name] : []);
    if (names.length !== new Set(names).size || !values.kit || values.kit.startsWith("-")) {
      throw new Error("ONBOARDING_ARGUMENTS_INVALID");
    }
    if (mode === "starter" && !values.grant && !values.bundle) {
      console.log(JSON.stringify(await makeStarter(values.kit)));
    } else if ((mode === "doctor" || mode === "capture" || mode === "replay") && (mode === "replay") === !!values.bundle) {
      const root = await realpath(resolveRoot());
      const output = runsRoot(root);
      await mkdir(output, { recursive: true });
      const actualOutput = await realpath(output);
      assertInside(root, actualOutput);
      if (resolve(output) !== actualOutput) throw new Error("ONBOARDING_OUTPUT_REJECTED");
      const result = await runOnboarding(mode, values.kit, actualOutput, {
        grant: values.grant, bundle: values.bundle, signal: controller.signal,
      });
      console.log(JSON.stringify(result));
      if (result.status === "blocked" || result.status === "unverified") process.exitCode = 2;
    } else {
      throw new Error("ONBOARDING_ARGUMENTS_INVALID");
    }
  }
} catch (error) {
  const ownCode = error instanceof Error && /^ONBOARDING_[A-Z_]+$/.test(error.message) ? error.message : undefined;
  const code = controller.signal.aborted ? "ONBOARDING_CANCELED" : ownCode ?? "ONBOARDING_EXECUTION_FAILED";
  console.error(JSON.stringify({ status: "error", code, next: hintFor(code) }));
  process.exitCode = 1;
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
}
