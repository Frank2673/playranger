import { describe, expect, test, vi } from "vitest";
import { reviewImages, visualMarkdown, type VisualReview, type ReviewImage } from "../packages/runner/src/visual-review.ts";
import { LocalModelClient } from "../packages/runner/src/model-client.ts";
import type { DesignContract } from "../packages/runner/src/design-contract.ts";
import { localGameUrl } from "../packages/runner/src/visual-evidence.ts";

const contract: DesignContract = {
  version: "0.1", gameId: "authorized-game", target: "real-game", intentStatus: "needs-user-confirmation",
  desiredExperience: "不要把已生成的场景替换成方块；正向风格待确认。",
  forbiddenChanges: ["不得替换地图", "不得擅加风格"], preserve: ["角色轮廓", "输入行为"],
  references: [], changeBudget: { allowedFiles: ["render/material.ts"], maxFiles: 1, maxChangedLines: 80,
    protectedFiles: ["gameplay/input.ts"], requiredChecks: ["original", "input", "visual-preservation"] },
};
const images: ReviewImage[] = [{ id: "frame-000", sha256: "a".repeat(64),
  dataUrl: "data:image/png;base64,aGVsbG8=", role: "observation" }];
const fixture = (): VisualReview => ({
  scenes: [{ frameId: "frame-000", description: "测试替身描述：角色和场景轮廓为简单几何外观。",
    visibleElements: ["角色轮廓", "场景表面"], limitations: "单帧无法证明资产加载根因，未进行真实模型观察。" }],
  findings: [{
    id: "finding-1", category: "design-mismatch", frameIds: ["frame-000"], subjectIds: [],
    observed: "测试替身：可见几何外观。", expectedFromContract: contract.desiredExperience,
    bounds: { x: .1, y: .1, width: .5, height: .5 },
    hypothesis: "材质或资产加载可能不匹配，需查资源映射，不能凭截图确认。",
    recommendation: {
      scope: "single-component", allowedFiles: ["render/material.ts"],
      minimalChange: "先核对导入映射和占位标记，仅修失效映射，不重建地图。",
      whyBestFit: "保留已有设计，不引入新风格。", smallerAlternative: "先记录缺失资源，确认后再修。",
      preserve: contract.preserve, verification: ["同视角截图对照", "输入行为回归"],
      uncertainty: "没有获准参考图，也没有源码定位；需要用户确认。",
    },
  }],
  untested: ["存档、战斗和其他关卡未测试。"],
});
function client(review: VisualReview) {
  return { provider: { mode: "local-model" as const, model: "vision-test-double" }, structured: vi.fn().mockResolvedValue(review) };
}
describe("视觉报告：真实证据契约（模型使用替身）", () => {
  test("包含观察、位置、假设、改法、范围、契合理由和未知，不执行修改", async () => {
    const stub = client(fixture());
    const result = await reviewImages(stub as unknown as LocalModelClient, contract, images);
    expect(result.confirmedDefects).toBe(0);
    expect(result.automaticChanges).toBe(false);
    const md = visualMarkdown(result);
    for (const text of ["实际看到了什么", "frame-000", "建议怎么改", "改到多大", "为何契合", "必须保持", "不确定性", "未测"]) {
      expect(md).toContain(text);
    }
    const messages = stub.structured.mock.calls[0]![2];
    expect(messages[1].content.some((part: { type: string }) => part.type === "image_url")).toBe(true);
  });
  test("没有截图就不允许宣称看见了具体内容", async () => {
    const stub = client(fixture());
    await expect(reviewImages(stub as unknown as LocalModelClient, contract, [])).rejects.toThrow("FRAME_COUNT");
    expect(stub.structured).not.toHaveBeenCalled();
  });
  test("幻觉帧引用、漏帧、越界区域和越权修改文件被拒绝", async () => {
    const badFrame = fixture(); badFrame.findings[0]!.frameIds = ["invented-frame"];
    await expect(reviewImages(client(badFrame) as unknown as LocalModelClient, contract, images)).rejects.toThrow("EVIDENCE_MISMATCH");
    const badFile = fixture(); badFile.findings[0]!.recommendation.allowedFiles = ["gameplay/input.ts"];
    await expect(reviewImages(client(badFile) as unknown as LocalModelClient, contract, images)).rejects.toThrow("OUT_OF_SCOPE");
    const badBox = fixture(); badBox.findings[0]!.bounds!.width = .99;
    await expect(reviewImages(client(badBox) as unknown as LocalModelClient, contract, images)).rejects.toThrow();
  });
  test("修复建议不能丢掉用户指定的保留项", async () => {
    const bad = fixture(); bad.findings[0]!.recommendation.preserve = ["角色轮廓"];
    await expect(reviewImages(client(bad) as unknown as LocalModelClient, contract, images)).rejects.toThrow("PRESERVATION_MISSING");
  });
  test("封闭词表进提示，点名对象进报告；没有词表就写「未点名」", async () => {
    const named = fixture(); named.findings[0]!.subjectIds = ["hero"];
    const stub = client(named);
    const result = await reviewImages(stub as unknown as LocalModelClient, contract, images, ["hero", "exit"]);
    const prompt = JSON.parse((stub.structured.mock.calls[0]![2][1].content as { text: string }[])[0]!.text) as
      { objectVocabulary: string[] };
    expect(prompt.objectVocabulary).toEqual(["hero", "exit"]);
    expect(visualMarkdown(result)).toContain("点名对象：`hero`");
    const anonymous = await reviewImages(client(fixture()) as unknown as LocalModelClient, contract, images);
    expect(visualMarkdown(anonymous)).toContain("未点名");
  });
  test("参考图必须匹配已登记哈希，不能偷偷替换参考风格", async () => {
    await expect(reviewImages(client(fixture()) as unknown as LocalModelClient, contract, [
      ...images, { ...images[0]!, id: "unapproved", role: "approved-reference" },
    ])).rejects.toThrow("REFERENCE_NOT_APPROVED");
  });
  test("对象词表不只是提示：模型虚构对象必须被硬校验拒绝", async () => {
    const invented = fixture(); invented.findings[0]!.subjectIds = ["invented-hero"];
    await expect(reviewImages(client(invented) as unknown as LocalModelClient, contract, images, ["hero"]))
      .rejects.toThrow("VISUAL_SUBJECT_NOT_GROUNDED");
    await expect(reviewImages(client(invented) as unknown as LocalModelClient, contract, images))
      .rejects.toThrow("VISUAL_SUBJECT_NOT_GROUNDED");
  });
  test("文件均在白名单也不能超出用户批准的文件数", async () => {
    const budget = structuredClone(contract);
    budget.changeBudget.allowedFiles.push("render/mesh.ts");
    const excessive = fixture();
    excessive.findings[0]!.recommendation.allowedFiles.push("render/mesh.ts");
    await expect(reviewImages(client(excessive) as unknown as LocalModelClient, budget, images))
      .rejects.toThrow("VISUAL_RECOMMENDATION_FILE_LIMIT");
  });
  test("采集仅访问显式本机游戏，拒绝凭据、查询参数和外部地址", () => {
    expect(localGameUrl("http://127.0.0.1:4317/").hostname).toBe("127.0.0.1");
    expect(() => localGameUrl("https://example.com")).toThrow();
    expect(() => localGameUrl("http://u:p@localhost:8000")).toThrow();
    expect(() => localGameUrl("http://localhost:8000/?token=example")).toThrow();
  });
});
