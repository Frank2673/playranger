import * as z from "zod";
import { canonical } from "../../protocol/src/index.ts";
import { sha256 } from "./artifact.ts";

/**
 * C8 资产契约（2026-11-10）。
 *
 * 契约由**人**写，工具只执行。这是「我不想做就不要硬改硬加」的技术落点：
 * 如果契约里写「本项目就是方块生态」（requires: primitive-by-design），门就是绿的。
 * 工具永远不裁决美术风格，只裁决「声明与实际接线是否一致」。
 *
 * 契约违反一律 FAIL，不得降级为 WARN——这是产品立场，不是可调参数。
 */

const relativePath = z.string().min(1).max(240).refine(value =>
  !/[\\:*?<>|]/.test(value) && !value.startsWith("/")
  && !value.split("/").some(part => part === ".." || part === "." || part === ""),
"Expected a project-relative file, without wildcards or traversal");

export const AssetRequirementSchema = z.enum([
  /** 必须有真美术；检出图元即 FAIL。 */
  "asset",
  /** 本项目就是要图元——方块是设计意图。记为已声明，不判红。 */
  "primitive-by-design",
  /** 只应出文字，不应有图。 */
  "text-only",
  /** 有就记，没有不判。 */
  "optional",
]);
export type AssetRequirement = z.infer<typeof AssetRequirementSchema>;

export const AssetKindSchema = z.enum([
  "sprite", "texture", "model", "atlas-frame", "font-glyph-set", "audio",
]);

export const AssetObjectSchema = z.object({
  /** 稳定对象名，对齐 observe() 的 targetId 语义。 */
  objectId: z.string().regex(/^[\w.:-]{1,80}$/),
  requires: AssetRequirementSchema,
  kind: AssetKindSchema.optional(),
  /**
   * 源码里定位这个对象绘制区的**字面标识**（如 `state.exitPosition`、`of state.chests`）。
   * 由人声明，工具据此截取窗口再分类；不靠猜。没有命中就报 ANCHOR_NOT_FOUND，
   * 绝不静默通过。
   */
  anchors: z.array(z.string().min(1).max(120)).max(8),
  /** 钉死应该解析到的资产文件（项目内相对路径）。 */
  assetPath: relativePath.optional(),
  /** 钉死内容；给了 sha256 就必须给 assetPath。 */
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  note: z.string().max(300).optional(),
}).strict().superRefine((object, ctx) => {
  // asset / primitive-by-design 都要靠锚点定位才能判；没锚点等于无法验证。
  if ((object.requires === "asset" || object.requires === "primitive-by-design") && object.anchors.length === 0) {
    ctx.addIssue({ code: "custom", message: "requires=asset|primitive-by-design 必须至少给一个 anchor", path: ["anchors"] });
  }
  if (object.sha256 && !object.assetPath) {
    ctx.addIssue({ code: "custom", message: "给了 sha256 就必须给 assetPath", path: ["sha256"] });
  }
});
export type AssetObject = z.infer<typeof AssetObjectSchema>;

export const AssetEngineSchema = z.enum(["phaser", "pixi", "dom", "generic"]);

export const AssetContractSchema = z.object({
  version: z.literal("0.1"),
  targetId: z.string().min(1).max(80),
  targetKind: z.enum(["external-game", "test-fixture", "tool-self-test"]),
  engine: AssetEngineSchema,
  /** 被扫描的渲染源码，显式列出；不递归扫全项目（与文档保护库同一纪律）。 */
  sources: z.array(relativePath).min(1).max(40),
  objects: z.array(AssetObjectSchema).min(1).max(200),
  /** 构建产物目录，用于「源码引用了 / 产物里没有」的清单差分；不给就跳过这一道。 */
  buildOutputDir: relativePath.optional(),
  /** 服务端静态目录：`/assets/x.svg` 映射到 `<publicDir>/assets/x.svg`。 */
  publicDir: relativePath.optional(),
  anchorWindowLines: z.number().int().min(3).max(60).default(12),
  /**
   * 接地能力声明。工具会核实：声明了但本机没有对应适配器的，
   * 报 GROUNDING_UNAVAILABLE 并停止该道，绝不从像素猜对象。
   */
  grounding: z.object({
    /** T1：observe() 会为哪些 objectId 返回稳定 id。 */
    nameLevelIds: z.array(z.string().regex(/^[\w.:-]{1,80}$/)).max(200),
    /** T2：截图坐标 → 对象（需要引擎侧射线/命中钩子适配器）。 */
    screenLevel: z.boolean(),
    /** T3：引擎远端 API（Unity MCP / Unreal Remote Control / Godot remote）。 */
    engineLevel: z.boolean(),
  }).strict(),
}).strict().superRefine((contract, ctx) => {
  const ids = contract.objects.map(object => object.objectId);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: "custom", message: "objectId 重复", path: ["objects"] });
  }
  if (contract.buildOutputDir && !contract.publicDir) {
    ctx.addIssue({
      code: "custom",
      message: "给了 buildOutputDir 就必须给 publicDir：否则无法把 /assets/x.svg 映射到源文件",
      path: ["buildOutputDir"],
    });
  }
  for (const object of contract.objects) {
    if (object.assetPath && !contract.publicDir && contract.engine !== "generic") {
      ctx.addIssue({
        code: "custom", message: `${object.objectId} 给了 assetPath，需要 publicDir 才能定位源文件`, path: ["objects"],
      });
    }
  }
});
export type AssetContract = z.infer<typeof AssetContractSchema>;

/** 契约指纹：契约改了，旧台账就不能当基线。 */
export function assetContractHash(contract: AssetContract): string {
  return sha256(canonical(contract));
}
