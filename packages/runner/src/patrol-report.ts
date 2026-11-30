import type { PatrolFinding, PatrolResult } from "./patrol-schema.ts";

export function remediation(code: PatrolFinding["code"]): PatrolFinding["methods"] {
  if (code === "RESOURCE_HTTP_ERROR" || code === "REQUEST_FAILED") return [
    { title: "先修资源映射或打包清单", change: "核对失败资源的真实路径、大小写、构建清单与响应类型；只修有证据失败的映射，不替换角色或地图为几何占位。",
      scope: "单资源引用或单条打包配置，实际文件需源码定位", verify: "同构建启动并重跑同一路径；资源成功返回且用户批准的外观保持。", rootCauseConfirmed: false },
    { title: "若资源非必需，确认降级边界", change: "先确认是否仅装饰资源；由开发者决定是否补齐或批准降级，不能直接忽略核心模型、材质。",
      scope: "单个获准降级点，不扩大重做", verify: "原任务和已通过交互复跑；获准参考截图人工或 VLM 复核。", rootCauseConfirmed: false },
  ];
  if (code === "REQUIRED_RESOURCE_MISSING") return [
    { title: "先核对声明路径与真实请求路径", change: "核对构建产物里该资源的实际 pathname（大小写、前缀、哈希文件名）与页面真正发起的请求；只修有证据的路径映射，不用占位资源顶替。",
      scope: "一条资源声明或一处打包/引用配置，实际文件需源码定位", verify: "同构建重跑同一计划：该 pathname 出现同源 200 响应，且 MIME 与字节长度通过。", rootCauseConfirmed: false },
    { title: "确认是不是策略阻断而非产品缺失", change: "若该请求被跨源策略拦下，先把依赖部署同源或加入获准白名单；POLICY_RESOURCE_BLOCKED 不能当成游戏缺资源。",
      scope: "测试环境配置，不改游戏内容", verify: "重跑后不再出现策略阻断条目，且该资源真值判定有明确结论。", rootCauseConfirmed: false },
  ];
  if (code === "RESOURCE_TYPE_MISMATCH") return [
    { title: "查 200 回退页与服务端 Content-Type", change: "资源路径可能被 SPA fallback 接成了 HTML 错误页，或静态服务器给了错误 MIME；核对实际响应头与构建清单，别靠放宽巡检预期让结果变绿。",
      scope: "一条资源路由或一处静态服务配置", verify: "同构建重跑：Content-Type 剥离参数后与声明一致，字节数非零。", rootCauseConfirmed: false },
    { title: "再确认声明的 MIME 没写错", change: "若服务端本来就是对的，用设计契约核对计划里的期望值；只有确认声明写错才改计划，并记录改了哪一条。",
      scope: "一条巡检计划字段", verify: "计划哈希变更被显式记录，旧基线不再被用来宣称无回归。", rootCauseConfirmed: false },
  ];
  if (code === "RESOURCE_EMPTY_BODY") return [
    { title: "查资源生成与写入链路", change: "200 但 0 字节通常是构建产物没写完整或回源拿到空文件；核对产物文件实际大小与发布步骤，不要给空文件加白名单。",
      scope: "一条资源生成或发布步骤", verify: "同构建重跑：该资源 200、MIME 相符且字节长度大于 0。", rootCauseConfirmed: false },
    { title: "确认不是缓存或条件请求造成的假空", change: "排除 304/缓存路径与读取时机问题；用一次全新的同源请求复核，避免把采集问题写成产品缺陷。",
      scope: "一次复核运行，不改游戏内容", verify: "两次独立运行都得到相同的非零字节长度或同一异常，结论可复现。", rootCauseConfirmed: false },
  ];
  if (code === "HORIZONTAL_OVERFLOW") return [
    { title: "定位溢出元素再改约束", change: "在相同视口查找超过布局边界的元素；优先调整该元素的 min-width、换行或容器约束，不全局缩放游戏。",
      scope: "一个定位后的布局组件", verify: "同尺寸和相邻尺寸复测，按钮可点击、文本不裁切。", rootCauseConfirmed: false },
    { title: "确认是否是有意滚动", change: "若设计要求横向滚动，先用设计契约确认，再改巡检断言；不要用 overflow:hidden 掩盖未知布局问题。",
      scope: "一条经批准的巡检预期", verify: "滚动可达、焦点正常，保留移动端操作。", rootCauseConfirmed: false },
  ];
  if (code === "POLICY_RESOURCE_BLOCKED") return [{
    title: "先修测试环境，而非游戏", change: "同源策略阻止了资源。先把已授权依赖部署同源，或另行审查资源白名单；不能据此确认游戏缺资源。",
    scope: "测试环境配置；当前不开放任意网络", verify: "重新采集并核对资源和画面；之前结果不外推。", rootCauseConfirmed: false,
  }];
  if (code === "PERF_BUDGET_EXCEEDED" || code === "PERF_REGRESSION") return [
    { title: "先定位最长帧发生的步骤", change: "对照每步截图与卡顿帧计数，找出 p95 恶化集中在那一步；只在该步涉及的对象上做剖析，不整场景重写。",
      scope: "一个已定位的步骤或子系统", verify: "同一计划、同一视口、同一台机器复采，p95 回到预算内且卡顿帧计数下降。", rootCauseConfirmed: false },
    { title: "再核对是不是采集环境变了", change: "确认渲染器仍是同一块真实 GPU、没有其他负载；换机器或换渲染器得到的帧时间不构成回归证据。",
      scope: "测试环境记录，不改游戏", verify: "在可比环境重采并与基线对照，比例回到 1.5× 以内。", rootCauseConfirmed: false },
  ];
  if (code === "WEBGL_CONTEXT_LOST") return [
    { title: "先查资源总量与上下文恢复处理", change: "核对纹理/缓冲总量是否超过该上下文的实际预算，并确认是否实现了 webglcontextrestored 重建；不要靠降低画质掩盖超限。",
      scope: "资源预算或上下文恢复处理其一", verify: "同一任务重跑不再触发 contextlost，且恢复后画面与参考一致。", rootCauseConfirmed: false },
    { title: "确认不是本机驱动导致", change: "在另一台机器或另一驱动上复跑；只有可复现的丢失才算产品问题，单次本机丢失记为环境事件。",
      scope: "一次跨机器对照，不改代码", verify: "两个环境的结论分开记录，产品缺陷需可复现。", rootCauseConfirmed: false },
  ];
  if (code === "CANVAS_MISSING") return [
    { title: "先确认就绪选择器是否指对了节点", change: "就绪选择器可能命中了一个非渲染容器；把它改成真正代表「已进入渲染」的节点，再重跑。",
      scope: "一条巡检计划字段", verify: "同一构建下 canvas 计数大于 0，其余步骤不变。", rootCauseConfirmed: false },
    { title: "再查启动路径是否真的失败", change: "如果选择器本来就对，说明渲染没有启动；按引导失败、资源缺失、脚本异常三条分别核对，不用占位几何顶替。",
      scope: "一个已定位的启动环节", verify: "画布出现且首帧内容与参考一致。", rootCauseConfirmed: false },
  ];
  if (code === "SOFTWARE_RENDERER") return [{
    title: "这是环境事实，不是产品缺陷", change: "本机浏览器没有拿到真实 GPU。要在真 GPU 上采集帧时间，需要有头模式与可用显卡；在此之前不要把帧时间写成性能结论。",
    scope: "测试环境与报告口径，不改游戏", verify: "报告中 renderer 原文与实际采集机器一致，性能判定标记为不可比。", rootCauseConfirmed: false,
  }];
  if (code === "FINDINGS_TRUNCATED") return [{
    title: "缩小任务范围让错误类完整可见", change: "把一次巡检拆成多条更短的计划，或先修掉高频错误类再重跑；不要把被截断的计数当成全部。",
    scope: "巡检计划拆分，不改游戏", verify: "重跑后 findingsTruncated 为 false，错误类数量稳定。", rootCauseConfirmed: false,
  }];
  return [
    { title: "从失败步骤做最小定位", change: "复跑相同前置条件、动作与断言。先分辨时序、定位和产品行为，再检查对应处理器；不放宽断言让结果变绿。",
      scope: "一个已定位的处理器或执行器", verify: "原失败用例通过，并复跑正常输入、场景切换和相关回归。", rootCauseConfirmed: false },
    { title: "对比上一个可用构建", change: "对同一计划和视口比较旧/新构建的证据，缩小首次引入变化；缺少基线就先补录，不假定原因。",
      scope: "单一问题的差异分析，不自动回滚整个项目", verify: "保留旧证据；修复后原缺陷与原正常路径同时检查。", rootCauseConfirmed: false },
  ];
}
export function patrolMarkdown(result: PatrolResult): string {
  const errorClasses = result.errorClasses ?? 0;
  const rawEvents = result.findings.reduce((sum, finding) => sum + finding.occurrences, 0);
  const lines = ["# PlayRaanger 自动巡检报告", "",
    `工具：${result.tool}；被测项目：${result.targetId}（${result.targetKind}）；构建：${result.buildLabel}`,
    `结论：${result.status}；完成断言 ${result.assertionsExecuted} 条；模型调用：0；未修改游戏源码。`,
    `异常条目 ${result.findings.length} 条，其中报错类 ${errorClasses} 类、原始事件 ${rawEvents} 次；`
    + `${result.findings.length} 是问题种类数，${rawEvents} 才是发生次数，两者不能混读。`,
    ...(result.coverage.findingsTruncated
      ? ["注意：异常条目已被截断，上面的种类数是下限而不是全部。"] : []),
    "", "## 具体测了什么", `- 浏览器交互、显式 DOM 断言、脚本/控制台异常、资源响应及页面横向溢出。`,
    ...(result.coverage.frameTiming ? ["- 帧时间采样（requestAnimationFrame 间隔与 longtask）。"] : []),
    "- 这不是画面语义理解；不依据截图编造角色、地图或材质描述。",
    ...result.actions.map(action => `- 步骤 ${action.index + 1}：${action.type} / ${action.location} / ${action.status} / 证据 ${action.screenshot ?? "无"}`),
    ""];
  if (result.runtime) {
    const gpu = result.runtime.gpu;
    lines.push("## 运行期身份",
      `- canvas：${result.runtime.canvas ? "存在" : "不存在"}；WebGL：${result.runtime.webglAvailable ? "可用" : "不可用"}；上下文丢失：${result.runtime.webglContextLost ? "是" : "否"}。`,
      `- 渲染器：${gpu.renderer || "未知"}（vendor：${gpu.vendor || "未知"}）；软件光栅化：${gpu.software ? "是" : "否"}。`,
      gpu.software
        ? "- 软件光栅化下帧时间只反映本机 CPU，不作为硬件性能结论。"
        : "- 帧时间在真实 GPU 上采集，可作为同机器跨构建对照。",
      "");
  }
  if (result.perf) {
    const perf = result.perf;
    lines.push("## 帧时间",
      `- 采样 ${perf.sampledFrames} 帧 / ${perf.sampledMs}ms（全程 ${perf.totalFrames} 帧）；p50=${perf.p50Ms}ms，p95=${perf.p95Ms}ms，max=${perf.maxMs}ms。`,
      `- 卡顿帧 ${perf.stallCount} 条（阈值 ${perf.stallThresholdMs}ms）；长任务 ${perf.longTaskCount} 个、合计 ${perf.longTaskTotalMs}ms。`,
      `- 预算：${perf.frameBudgetMs === null ? "未声明" : `${perf.frameBudgetMs}ms`}；超预算：${perf.overBudget ? "是" : "否"}；硬件可解释：${perf.hardwareRepresentative ? "是" : "否"}。`,
      perf.hardwareRepresentative
        ? "" : "- 本次不是硬件可解释的采样，因此即使数字难看也不判红。",
      "");
  }
  if (result.resourceTruth) {
    const truth = result.resourceTruth;
    lines.push("## 资源真值",
      `- 声明必需资源 ${truth.required} 条；整轮命中（出现同源响应）${truth.observed} 条。命中不等于内容正确。`,
      `- 未请求 ${truth.missing} 条；MIME 不符 ${truth.typeMismatch} 条；200 但空字节 ${truth.emptyBody} 条；字节长度读取失败 ${truth.captureIncomplete} 条。`,
      "- 只比较响应头与字节长度，不解析资源正文，不判断美术是否正确；读取失败记为 CAPTURE_INCOMPLETE，不当作通过。",
      "");
  }
  lines.push("## 检查到了什么");
  if (!result.findings.length) lines.push("已执行检查中未发现异常，不代表整个游戏无缺陷。");
  for (const finding of result.findings) {
    lines.push(`### ${finding.code} / ${finding.severity}`, `位置：${finding.location}；发生 ${finding.occurrences} 次。`,
      `实际：${finding.observed}`, `预期：${finding.expected}`);
    if (finding.signature) lines.push(`错误类指纹：${finding.signature}（同类合并计数，不同类不会互相吞掉）。`);
    if (finding.excerpt) lines.push(`脱敏摘要：${finding.excerpt}`);
    lines.push("原因尚未确认，以下是可验证的候选处理路径：");
    finding.methods.forEach((method, index) => lines.push(`${index + 1}. ${method.title}：${method.change}`,
      `改动范围：${method.scope}。验收：${method.verify}`));
  }
  lines.push("", "## 基线对照",
    `状态：${result.comparison.status}；新增 ${result.comparison.introduced.length}，持续 ${result.comparison.persistent.length}，本次未再观察到 ${result.comparison.notObservedThisRun.length}。`,
    "未再观察到不等于已确认修复；同一任务覆盖之外的功能仍未知。");
  const perfComparison = result.comparison.perf;
  if (perfComparison) {
    lines.push(perfComparison.status === "compared"
      ? `帧时间：p95 由 ${perfComparison.baselineP95Ms}ms 变为 ${perfComparison.currentP95Ms}ms（${perfComparison.ratio}×）。`
      : `帧时间：${perfComparison.status}——${perfComparison.reason ?? "未给出原因"}`);
  }
  lines.push("", "## 未测与限制", ...result.limitations.map(text => `- ${text}`),
    "", "## 证据", ...result.evidence.map(item => `- ${item.file} / SHA-256 ${item.sha256}`));
  return lines.join("\n") + "\n";
}
