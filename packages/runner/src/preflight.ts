import { createInitialState, observe } from "../../../apps/grid-game/src/game/model.ts";
import { LocalModelClient, safeModelError, validatedModelBase, type ModelOptions } from "./model-client.ts";

export interface SGLangPreflight {
  checkedAt: string;
  status: "ready" | "blocked";
  checks: { id: string; passed: boolean; error: string | null }[];
  requestedModel: string | null;
  servedModels: string[];
  generationModelReported: boolean;
  backend: "sglang-native-api-reported" | "unverified";
  hardware: "not_verified";
  smokeActionValid: boolean;
}
async function getJson(options: ModelOptions, pathname: string, json = true): Promise<unknown> {
  const base = validatedModelBase(options);
  const response = await fetch(new URL(pathname, base.origin), {
    redirect: "error",
    signal: AbortSignal.any([
      AbortSignal.timeout(Math.min(options.timeoutMs ?? 10000, 10000)),
      ...(options.signal ? [options.signal] : []),
    ]),
    headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`PREFLIGHT_HTTP_${response.status}`); }
  if (!json) { await response.body?.cancel(); return null; }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("PREFLIGHT_EMPTY_RESPONSE");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 262144) throw new Error("PREFLIGHT_RESPONSE_TOO_LARGE");
      chunks.push(item.value);
    }
  } finally { await reader.cancel(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export async function checkSGLang(options?: ModelOptions): Promise<SGLangPreflight> {
  const result: SGLangPreflight = {
    checkedAt: new Date().toISOString(), status: "blocked", checks: [],
    requestedModel: options?.model ?? null, servedModels: [],
    generationModelReported: false, backend: "unverified", hardware: "not_verified", smokeActionValid: false,
  };
  const check = async (id: string, action: () => Promise<void>): Promise<boolean> => {
    try { await action(); result.checks.push({ id, passed: true, error: null }); return true; }
    catch (error) { result.checks.push({ id, passed: false, error: safeModelError(error) }); return false; }
  };
  if (!options) {
    result.checks.push({ id: "configuration", passed: false, error: "MODEL_NOT_CONFIGURED" });
    return result;
  }
  if (!await check("endpoint-policy", async () => { validatedModelBase(options); })) return result;
  if (!await check("health", async () => { await getJson(options, "/health", false); })) return result;
  const listed = await check("served-model", async () => {
    const body = await getJson(options, "/v1/models") as { data?: { id?: unknown }[] };
    if (!Array.isArray(body?.data)) throw new Error("MODEL_LIST_INVALID");
    result.servedModels = body.data.flatMap(item =>
      typeof item.id === "string" && /^[\w./:@+-]{1,160}$/.test(item.id) ? [item.id] : []).slice(0, 100);
    if (!result.servedModels.includes(options.model)) throw new Error("REQUESTED_MODEL_NOT_SERVED");
  });
  const native = await check("sglang-native-model-info", async () => {
    let raw: unknown;
    try { raw = await getJson(options, "/get_model_info"); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "PREFLIGHT_HTTP_404") throw error;
      raw = await getJson(options, "/model_info");
    }
    const body = raw as { is_generation?: unknown; model_path?: unknown };
    if (!body || body.is_generation !== true || typeof body.model_path !== "string") throw new Error("SGLANG_NATIVE_INFO_INVALID");
    result.generationModelReported = true;
    result.backend = "sglang-native-api-reported";
  });
  if (!listed || !native) return result;
  // 不读取 server_info：该接口可能包含启动参数等非必要敏感信息。
  await check("structured-action-smoke", async () => {
    await new LocalModelClient(options).plan(observe(createInitialState("normal", "preflight")), []);
    result.smokeActionValid = true;
  });
  if (result.checks.every(item => item.passed)) result.status = "ready";
  return result;
}
