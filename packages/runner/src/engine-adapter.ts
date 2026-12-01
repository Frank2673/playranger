import * as z from "zod";
import type {
  Action, Observation, Snapshot, Transition,
} from "../../protocol/src/index.ts";

/**
 * 适配层机制验证骨架，非游戏品类、非真实引擎接入。
 *
 * 本模块只定义「引擎适配器」的接入契约、注册表与接地判定，不实现任何具体引擎
 * （Unity / Unreal / Godot 都不实现）。注册一个 descriptor 或 adapter **不代表**
 * 引擎已接入：是否可用由 descriptor.status 与 truthSource 决定，并由
 * groundingAvailability 统一判定，骨架一律不授予任何接地 level。
 *
 * 最小接入面 = GameAdapter(observe/act) + checkpoint/restore。本模块不碰
 * GameStateSchema / oracle / repair / artifact 等判定层。
 */

/** 平台取值与 BuildInfoSchema.platform 保持一致，避免第二套平台词表。 */
export const EnginePlatformSchema = z.enum(["webgl", "windows", "weixin", "editor"]);
export type EnginePlatform = z.infer<typeof EnginePlatformSchema>;

/** 接地三级：T1 稳定对象 ID / T2 屏幕坐标接地 / T3 引擎远端 API。 */
export const EngineGroundingSchema = z.object({
  nameLevel: z.boolean(),
  screenLevel: z.boolean(),
  engineLevel: z.boolean(),
}).strict();
export type EngineGrounding = z.infer<typeof EngineGroundingSchema>;

export const EngineAdapterStatusSchema = z.enum(["skeleton", "available"]);
export type EngineAdapterStatus = z.infer<typeof EngineAdapterStatusSchema>;

/**
 * 适配器声明（不是实现证据）。
 * truthSource 必填：没有该引擎资产引用真值口径来源，不准进入可用状态。
 */
export const EngineAdapterDescriptorSchema = z.object({
  id: z.string().min(1).max(80),
  engine: z.string().min(1).max(80),
  platform: EnginePlatformSchema,
  grounding: EngineGroundingSchema,
  /** 该引擎资产引用真值口径来源（如 Unity .meta-GUID / Unreal Redirector+cook / Godot .import-uid）。 */
  truthSource: z.string().min(1).max(600),
  status: EngineAdapterStatusSchema,
}).strict();
export type EngineAdapterDescriptor = z.infer<typeof EngineAdapterDescriptorSchema>;

/**
 * 引擎适配器接入契约（骨架）。
 *
 * observe/act 允许同步或 Promise：夹具是同步的，真实引擎桥多为异步；
 * checkpoint/restore 是确定性闭合的最小面，没有它 replay/oracle/repair 无法复现。
 *
 * 注意：实现并注册本接口 ≠ 引擎已接入。本接口不提供任何自证可用性的入口。
 */
export interface EngineAdapter {
  readonly descriptor: EngineAdapterDescriptor;
  observe(): Observation | Promise<Observation>;
  act(action: Action): Transition | Promise<Transition>;
  checkpoint(): Snapshot;
  restore(snapshot: Snapshot): void;
}

export interface GroundingAvailability {
  granted: { nameLevel: boolean; screenLevel: boolean; engineLevel: boolean };
  blocked: string[];
}

const registry = new Map<string, EngineAdapter>();

/**
 * 注册适配器。重复 id 拒绝，descriptor 重新过 schema（防止绕过校验手写对象）。
 * 注册 skeleton 适配器是允许的——它仍不会被授予任何接地 level。
 */
export function registerEngineAdapter(adapter: EngineAdapter): EngineAdapterDescriptor {
  const descriptor = EngineAdapterDescriptorSchema.parse(adapter.descriptor);
  // 复用既有合法错误码表，避免引入未登记的新码触发错误码漂移校验。
  if (registry.has(descriptor.id)) {
    throw new Error(`INVALID_ARGUMENT: engine adapter id already registered: ${descriptor.id}`);
  }
  registry.set(descriptor.id, adapter);
  return descriptor;
}

export function getEngineAdapter(id: string): EngineAdapter | undefined {
  return registry.get(id);
}

/** 返回声明快照（拷贝），不返回实现，避免把「有声明」误读成「已接入」。 */
export function listEngineAdapters(): EngineAdapterDescriptor[] {
  return [...registry.values()].map(adapter => structuredClone(adapter.descriptor));
}

/**
 * 仅供测试隔离：清空注册表。生产路径不调用。
 * 每次测试从空表开始，避免注册状态跨用例泄漏。
 */
export function resetEngineAdapters(): void {
  registry.clear();
}

/**
 * 接地可用性判定（preflight / 资产真值层可复用的单一事实源）。
 *
 * 规则：
 * - 某 level 声明为 true，但适配器 status !== "available" → blocked（骨架一律不授予）。
 * - status === "available" 且 truthSource 非空 → 声明为 true 的 level 才 granted。
 * - 声明为 false 的 level 既不 granted 也不 blocked。
 * - 无真值口径（truthSource 空白）时，即便标称 available 也不授予，并把已声明 level 列 blocked。
 */
export function groundingAvailability(descriptor: EngineAdapterDescriptor): GroundingAvailability {
  const parsed = EngineAdapterDescriptorSchema.parse(descriptor);
  const granted = { nameLevel: false, screenLevel: false, engineLevel: false };
  const blocked: string[] = [];
  const eligible = parsed.status === "available" && parsed.truthSource.trim().length > 0;
  for (const level of ["nameLevel", "screenLevel", "engineLevel"] as const) {
    if (!parsed.grounding[level]) continue;
    if (eligible) granted[level] = true;
    else blocked.push(level);
  }
  return { granted, blocked };
}
