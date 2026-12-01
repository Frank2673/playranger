import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { request } from "node:https";
import { publicTestUrl } from "../../protocol/src/authorized-batch.ts";

const denied = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) denied.addSubnet(address, prefix, "ipv4");
export function publicIPv4(address: string): boolean {
  return isIP(address) === 4 && !denied.check(address, "ipv4");
}
// IPv6 is deliberately unavailable until equivalent range validation and pinning are covered.
export async function resolvePublicIPv4(hostname: string, signal = AbortSignal.timeout(5000)): Promise<string> {
  signal.throwIfAborted();
  let cancel: (() => void) | undefined;
  const work = lookup(hostname, { all: true });
  const answers = await Promise.race([work, new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("BATCH_CANCELLED_OR_TIMEOUT"));
    if (signal.aborted) cancel(); else signal.addEventListener("abort", cancel, { once: true });
  })]).finally(() => { if (cancel) signal.removeEventListener("abort", cancel); });
  if (!answers.length || answers.some(answer => !publicIPv4(answer.address))) throw new Error("BATCH_ADDRESS_REJECTED");
  return answers[0]!.address;
}
export interface StaticResponse { status: number; mime: string; body: Buffer }
export async function fetchPinnedStatic(raw: string, signal: AbortSignal, maxBytes: number,
  onBytes?: (bytes: number) => void): Promise<StaticResponse> {
  const url = publicTestUrl(raw);
  const address = await resolvePublicIPv4(url.hostname, signal);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    // No browser headers, cookies, authentication, referrer or proxy environment are forwarded.
    const req = request(url, { method: "GET", agent: false, signal, maxHeaderSize: 16384,
      family: 4, servername: url.hostname,
      lookup: (_host, _options, callback) => callback(null, address, 4),
      headers: { Accept: "*/*", "Accept-Encoding": "identity", "User-Agent": "PlayRaanger-Authorized-Test/0.1" },
    }, response => {
      const status = response.statusCode ?? 0;
      const encoding = response.headers["content-encoding"];
      const disposition = response.headers["content-disposition"];
      if (status < 200 || status >= 300 || (encoding && encoding !== "identity") || disposition) {
        response.destroy(); reject(new Error("BATCH_RESPONSE_REJECTED")); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        onBytes?.(chunk.byteLength);
        size += chunk.byteLength;
        if (size > maxBytes) response.destroy(new Error("BATCH_BYTES_EXHAUSTED"));
        else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ status, mime: String(response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase(), body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}
