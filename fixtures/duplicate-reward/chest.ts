import type { Chest } from "../../packages/protocol/src/index.ts";

// 公开披露的预置缺陷：已开启的宝箱仍重复发奖。
export function awardChest(chest: Chest): number {
  return chest.reward;
}
