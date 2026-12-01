import type { Chest } from "../../../../packages/protocol/src/index.ts";

export function awardChest(chest: Chest): number {
  if (chest.opened) return 0;
  return chest.reward;
}
