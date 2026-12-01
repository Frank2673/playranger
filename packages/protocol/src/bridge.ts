/**
 * WebGL 状态桥的单一事实源。
 *
 * 注入方（apps/grid-game/src/main.ts）与消费方（runner/src/webgl-adapter.ts）
 * 都引用本文件的 key 与形状，避免「桥名漂移」和「契约形状漂移」各自各写一份。
 */
import type { Action, Observation, Snapshot, Transition } from "./index.ts";

/** window 上挂载状态桥的键。改名只需动这里。 */
export const PLAYRANGER_BRIDGE_KEY = "playranger" as const;

/**
 * 注入方发布、消费方读取的桥契约。
 * `observe()` 是活性 getter：每次调用取当前 Observation，不是一次性快照，
 * 因此消费方每次观察都能拿到最新状态。
 */
export interface PlayrangerBridge {
  observe(): Observation;
  act(action: Action): Transition;
  checkpoint(): Snapshot;
  restore(snapshot: unknown): void;
}

/** 页面宿主的最小形状；测试里用轻量假对象即可验证读取路径。 */
export interface BridgeHost {
  [PLAYRANGER_BRIDGE_KEY]?: PlayrangerBridge;
}

declare global {
  interface Window {
    /** 注入方在 main.ts 发布的状态桥；就绪与否由 waitForFunction / readBridge 判定。 */
    playranger: PlayrangerBridge;
  }
}

/**
 * 按单一 key 从宿主取桥；形状不完整（缺 observe/act）视为不可用。
 * 供测试与任何 Node 侧宿主校验使用；浏览器页面内的调用方直接用全局 `window.playranger`。
 */
export function readBridge(host: BridgeHost): PlayrangerBridge | null {
  const bridge = host[PLAYRANGER_BRIDGE_KEY];
  if (!bridge || typeof bridge.observe !== "function" || typeof bridge.act !== "function") return null;
  return bridge;
}
