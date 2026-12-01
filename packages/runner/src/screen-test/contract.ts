export const TASK_ID = "grid-lab.reward-once.v1";
export const TASK_TEXT = "拿到钥匙并验证宝箱只发一次奖励";
export const VIEWPORT = { width: 1440, height: 1050 };
export const FIXTURES = ["duplicate-reward", "normal", "blocked-route"] as const;
export type Fixture = typeof FIXTURES[number];
export type ScreenRequest = { taskId: typeof TASK_ID; fixture: Fixture };
export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type ScreenAction =
  | { kind: "key"; key: "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "Enter" | "Escape" }
  | { kind: "click"; control: "interact" | "scenario" | "focus" };
export type Reading = {
  id: number;
  binding: string;
  startedAt: number;
  ready: boolean;
  player: Point | null;
  tick: number | null;
  coins: number | null;
  hasKey: boolean | null;
  controls: Partial<Record<"interact" | "scenario" | "focus", Point>>;
  fixture?: Fixture | null;
  images?: ReadonlyArray<{ region: string; rect: Rect; png: Uint8Array }>;
  masked?: boolean;
};
export interface ScreenTarget {
  binding(): string | null;
  capture(timeoutMs: number, phase: "setup" | "play"): Promise<Reading>;
  dispatch(action: ScreenAction, frame: Reading, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export function parseScreenArgs(args: readonly string[]): ScreenRequest {
  const fields = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    const value = args[index + 1];
    if (!["--task", "--fixture"].includes(flag) || fields.has(flag) || !value || value.startsWith("--"))
      throw new Error("SCREEN_ARGUMENT_INVALID");
    fields.set(flag, value);
  }
  if (fields.get("--task")?.normalize("NFKC").trim() !== TASK_TEXT) throw new Error("SCREEN_TASK_UNKNOWN");
  const fixture = FIXTURES.find(value => value === fields.get("--fixture"));
  if (!fixture) throw new Error("SCREEN_FIXTURE_UNKNOWN");
  return { taskId: TASK_ID, fixture };
}
