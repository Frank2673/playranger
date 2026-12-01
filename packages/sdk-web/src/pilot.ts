import {
  PilotCommandSchema, PilotSnapshotSchema, type PilotSnapshot, type PilotCommand,
} from "../../protocol/src/pilot.ts";

export interface PilotGameHooks {
  observe(): PilotSnapshot | Promise<PilotSnapshot>;
  reset(pathId: string): void | Promise<void>;
  act(command: PilotCommand): void | Promise<void>;
}
export interface PilotBridge {
  observe(): Promise<PilotSnapshot>;
  reset(pathId: string): Promise<PilotSnapshot>;
  act(command: PilotCommand): Promise<PilotSnapshot>;
}

// The game owns checkpoints and simulation pausing. This bridge never invents either.
export function installPilotBridge(host: object, hooks: PilotGameHooks): () => void {
  if ("__playrangerPilot" in host) throw new Error("PILOT_BRIDGE_ALREADY_INSTALLED");
  let busy = false;
  const observe = async () => PilotSnapshotSchema.parse(await hooks.observe());
  async function exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new Error("PILOT_BRIDGE_BUSY");
    busy = true;
    try { return await work(); } finally { busy = false; }
  }
  const bridge: PilotBridge = {
    observe: () => exclusive(observe),
    reset: pathId => exclusive(async () => {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(pathId)) throw new Error("PILOT_PATH_INVALID");
      await hooks.reset(pathId);
      return observe();
    }),
    act: raw => exclusive(async () => {
      const command = PilotCommandSchema.parse(raw);
      const before = await observe();
      if (before.observationId !== command.expectedObservationId) throw new Error("PILOT_STALE_OBSERVATION");
      if (before.terminal || !before.legalActions.some(action => action.id === command.actionId)) throw new Error("PILOT_ACTION_UNAVAILABLE");
      await hooks.act(command);
      const after = await observe();
      if (after.observationId === before.observationId) throw new Error("PILOT_RECEIPT_MISSING");
      return after;
    }),
  };
  Object.defineProperty(host, "__playrangerPilot", { configurable: true, value: bridge });
  return () => {
    if (Object.getOwnPropertyDescriptor(host, "__playrangerPilot")?.value === bridge) Reflect.deleteProperty(host, "__playrangerPilot");
  };
}
