import { defineConfig, type Plugin } from "vite";
import { createInitialState } from "./apps/grid-game/src/game/model.ts";
import { GameSession } from "./packages/sdk-web/src/index.ts";
import { runEpisode } from "./packages/runner/src/episode.ts";
import { LocalModelClient, modelOptionsFromEnv } from "./packages/runner/src/model-client.ts";
import { EpisodeSchema } from "./packages/runner/src/artifact.ts";
import { createControlApi, permittedLocalRequest } from "./packages/runner/src/control-api.ts";
import { join } from "node:path";
import { loadConfig } from "./packages/runner/src/config.ts";
import { runsRoot } from "./packages/runner/src/paths.ts";

function localModelApi(): Plugin {
  let busy = false;
  return {
    name: "playranger-local-model",
    configureServer(server) {
      const root = server.config.root;
      const controls = createControlApi(root, runsRoot(root, loadConfig(root).config.runsDir));
      server.middlewares.use("/api/agent", (req, res) => { void controls.handler(req, res); });
      server.httpServer?.once("close", () => { void controls.visualRuns.close(); void controls.service.close(); });
      server.middlewares.use("/api/model", async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        if (!permittedLocalRequest(req)) {
          res.statusCode = 403; res.end('{"error":"ORIGIN_REJECTED"}'); return;
        }
        if (req.method === "GET") {
          res.end(JSON.stringify({ configured: Boolean(process.env.PLAYRANGER_MODEL_URL && process.env.PLAYRANGER_MODEL) }));
          return;
        }
        if (req.method !== "POST" || req.headers["content-type"] !== "application/json") {
          res.statusCode = 405; res.end('{"error":"POST_JSON_REQUIRED"}'); return;
        }
        if (busy) { res.statusCode = 409; res.end('{"error":"RUN_IN_PROGRESS"}'); return; }
        busy = true;
        const abort = new AbortController();
        let bodyTimer: ReturnType<typeof setTimeout> | undefined;
        res.on("close", () => { if (!res.writableEnded) abort.abort(); });
        try {
          bodyTimer = setTimeout(() => { req.destroy(); }, 5000);
          let body = "";
          for await (const chunk of req) {
            body += chunk.toString();
            if (Buffer.byteLength(body) > 1000) throw new Error("BODY_TOO_LARGE");
          }
          clearTimeout(bodyTimer);
          const input = JSON.parse(body);
          if (!["normal", "duplicate-reward", "blocked-route"].includes(input.scenario)) throw new Error("INVALID_SCENARIO");
          const client = new LocalModelClient({ ...modelOptionsFromEnv(), signal: abort.signal });
          const session = new GameSession(createInitialState(input.scenario));
          const result = await runEpisode(session, client, { recovery: true, signal: abort.signal, maxActions: 30, maxModelCalls: 20, maxMs: 60000 });
          res.end(JSON.stringify(EpisodeSchema.parse(result)));
        } catch {
          res.statusCode = 503;
          res.end('{"error":"MODEL_UNAVAILABLE_OR_INVALID_RESPONSE; check CLI doctor and local service"}');
        } finally { clearTimeout(bodyTimer); busy = false; }
      });
    },
  };
}
export default defineConfig({
  plugins: [localModelApi()],
  server: {
    warmup: { clientFiles: ["index.html", "console.html"] },
    watch: { ignored: ["**/runs/**", "**/test-results/**", "**/playwright-report/**"] },
  },
  build: {
    outDir: "dist", chunkSizeWarningLimit: 1600,
    rolldownOptions: { input: {
      workbench: join(process.cwd(), "index.html"),
      console: join(process.cwd(), "console.html"),
      signalSort: join(process.cwd(), "examples/web-onboarding/signal-sort.html"),
    } },
  },
});
