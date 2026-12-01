import type { GameId } from "./profile.ts";

const LOCAL_ORIGIN = "http://127.0.0.1:4317";

const DEFAULT_PATHS: Record<GameId, string> = {
  "grid-lab": "/",
  "signal-sort": "/examples/web-onboarding/signal-sort.html",
};

export function defaultTargetUrl(gameId: GameId): string {
  return new URL(DEFAULT_PATHS[gameId], LOCAL_ORIGIN).toString();
}

// origin 只提供协议与主机；每个 Profile 的页面路径仍由 DEFAULT_PATHS 决定，避免把 Signal Sort 打开到起点页。
export function targetUrlFromOrigin(gameId: GameId, origin: string | undefined): string {
  const target = new URL(defaultTargetUrl(gameId));
  if (origin) {
    const source = new URL(origin);
    target.protocol = source.protocol;
    target.host = source.host;
  }
  return target.toString();
}
