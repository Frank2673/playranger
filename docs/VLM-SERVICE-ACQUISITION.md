# 获取可用的 SGLang / VLM 服务

编写日期：2026-11-10。目的：把「本机为什么跑不起来」和「怎么弄一个能用的」一次说清，附命令、预期输出与回滚方式。

结论先说：**本机跑不了 SGLang，硬阻断是显卡，不是配置问题。** 有三条路可选，按「能不能过 PlayRaanger 的 preflight」分成两类；只有 B / C 能过。

---

## 1. 本机实测事实（全部为实测，非估算）

复核命令与输出（2026-11-10）：

```powershell
python --version                                  # Python 3.13.11
Get-CimInstance Win32_VideoController | % Name     # AMD Radeon(TM) 880M Graphics
Get-Command nvidia-smi -ErrorAction SilentlyContinue # 不存在
python -c "import torch; print(torch.__version__)"  # ModuleNotFoundError: No module named 'torch'
(Get-CimInstance Win32_OperatingSystem).Caption     # Microsoft Windows 11 家庭中文版
```

| 事实 | 值 | 对 SGLang 的影响 |
|---|---|---|
| GPU | AMD Radeon 880M（核显） | **硬阻断**。SGLang 要 NVIDIA CUDA GPU；没有 `nvidia-smi` 就没有 CUDA |
| PyTorch | 未安装 | SGLang 依赖与 CUDA 严格对应的 torch，无 CUDA 则无从装起 |
| Python | 3.13.11 | 文档给出的可用区间是 3.10 起（部分指南上限 3.11/3.12）；3.13 不在已测区间 |
| 操作系统 | Windows 11 | SGLang 在 Windows 上只**部分支持**，需要 WSL2 |
| D: 盘 | 452G 总 / 剩 10.36 GiB | 装不下 CUDA + torch + 模型权重 |
| E: 盘 | 剩 1,749.53 GiB | 模型库已复制到这里（14 文件 / 8.27 GiB，源与目标一致） |
| 现有 Ollama 模型 | qwen3:4b、qwen3:8b、bge-m3 | **没有一个带 vision 能力** |

`OLLAMA_MODELS` 是用户级环境变量，当前指向 `D:\ai_project\Ollama\models`（机器级为空，进程级同用户级）。`OLLAMA_IGPU_ENABLE=0`，即 CPU 推理。Ollama 服务在 `127.0.0.1:11434` 正常响应。

---

## 2. 为什么 preflight 会拒绝 Ollama

`npm run cli -- preflight` 打的是 SGLang 原生接口 `/get_model_info`，并要求响应里 `is_generation === true` 且 `model_path` 是字符串（`packages/runner/src/preflight.ts:65-75`）。Ollama 不提供这个端点，所以 preflight 判 `backend: "unverified"`。

按 2026-11-10 的决定：**不放宽这道门**。理由是 preflight 的价值就在于「确认对面真的是 SGLang 原生服务」，一旦允许兼容接口冒充，`SGLANG_NATIVE_INFO_INVALID` 这条码就失去意义，后面所有「AI 实测成绩」都无法归因。

所以：

- 想拿到**真实 AI 实测成绩** → 必须走 B 或 C。
- 只想验证 **X3 视觉互证的机制**（结论必须被工具级证据佐证才立项） → A 就够，且机制验证本来就该用测试替身跑，见 `docs/ASSET-TRUTH.md` 同类纪律。

---

## 3. 路径 A：本机 Ollama 拉一个 VLM（最省事，过不了 preflight）

先把模型库迁到 E:（D: 只剩 10.36 GiB，`qwen2.5vl:3b` 主层 3,200,614,720 B ≈ 2.98 GiB，取自 registry.ollama.ai 清单）。脚本已就位：`scripts/migrate-ollama-models.ps1`。

**copy 阶段已由 Agent 完成并核验**（14 文件 / 8.27 GiB，源与目标字节数一致，D: 原库未动）。`switch` / `pull` / `prune` 会改用户级环境变量并重启服务，按本工作区规则由人执行。

一次性给全（PowerShell，仓库根目录下）：

```powershell
# 1) 切库：停服务 → 记录原值 → 改 OLLAMA_MODELS(用户级+进程级) → 重启
#    预期：打印原值已写入 E:\AI_Project\ollama\migrate-state\previous-ollama-models.txt，
#          重启后 /api/tags 模型数不少于切换前（3 个），OLLAMA_MODELS 用户级 = E:\AI_Project\ollama\models
powershell -ExecutionPolicy Bypass -File scripts\migrate-ollama-models.ps1 -Stage switch

# 2) 拉视觉模型（脚本会先断言 OLLAMA_MODELS 已指向 E:，避免又把 D: 填满）
#    预期：下载约 2.98 GiB；结束后 ollama list 里 qwen2.5vl:3b 的 capabilities 含 vision
powershell -ExecutionPolicy Bypass -File scripts\migrate-ollama-models.ps1 -Stage pull

# 3) 自己核一遍（不要只信脚本）
#    预期：OLLAMA_MODELS(User) = E:\AI_Project\ollama\models；qwen2.5vl:3b 在列表里且带 vision
powershell -ExecutionPolicy Bypass -File scripts\migrate-ollama-models.ps1 -Stage status
curl.exe -s http://127.0.0.1:11434/api/tags

# 4) 确认 1-3 都正常、且 Ollama 能正常回答一次视觉请求之后，才腾 D: 空间
#    预期：要求你手打 yes；脚本会先断言服务在线且 qwen2.5vl:3b 在列表里，否则拒绝删
#    这一步删的是 D:\ai_project\Ollama\models（8.27 GiB），删完 D: 才有余量
powershell -ExecutionPolicy Bypass -File scripts\migrate-ollama-models.ps1 -Stage prune
```

回滚（任何一步出问题都能退回来；`prune` 之后就不能退了，因为源库已删）：

```powershell
# 预期：OLLAMA_MODELS 用户级改回 D:\ai_project\Ollama\models 并重启服务
powershell -ExecutionPolicy Bypass -File scripts\migrate-ollama-models.ps1 -Stage rollback
```

接进 PlayRaanger（Ollama 走 OpenAI 兼容端点，base URL 必须以 `/v1` 结尾）：

```powershell
$env:PLAYRANGER_VISION_MODEL_URL = 'http://127.0.0.1:11434/v1'
$env:PLAYRANGER_VISION_MODEL     = 'qwen2.5vl:3b'
npm run cli -- doctor
```

预期：`doctor` 报出视觉模型已配置；`preflight` 仍然判 `backend: "unverified"`（这是设计如此，不是故障）。

注意：`qwen2.5vl:3b` 在 CPU 上推理会很慢，880M 核显不被 Ollama 用于推理（`OLLAMA_IGPU_ENABLE=0`）。够验证链路，不够做性能结论。

---

## 4. 路径 B：租一台 NVIDIA GPU 跑真 SGLang（能过 preflight，推荐做真实实测）

这是唯一能拿到「AI 实测成绩」并且成本可控的路。按小时租，用完即停。

选机器：单卡 ≥24GB 显存（4090 / A10 / L20 一档）可跑 7B 级视觉模型；跑 3B 级 12GB 也够。国内常用 AutoDL、揽睿星舟；海外用 RunPod、Vast.ai。选带 CUDA 12.x/13.x 驱动的基础镜像。

```bash
# 方式一：Docker（最稳，省掉全部依赖地狱）
# 生产请锁定版本标签并用 -runtime 变体；latest/dev 是可变标签，会被覆盖
docker run --gpus all --shm-size 32g --ipc=host -p 30000:30000 \
  -v ~/.cache/huggingface:/root/.cache/huggingface \
  lmsysorg/sglang:latest \
  python3 -m sglang.launch_server \
    --model-path Qwen/Qwen2.5-VL-7B-Instruct \
    --host 0.0.0.0 --port 30000

# 方式二：pip / uv（要改代码或调内核时用）
# --prerelease=allow 不是装饰：部分依赖只在 PyPI 发预发布版，不带它会静默装到旧版 SGLang
pip install --upgrade pip && pip install uv
uv pip install --prerelease=allow "sglang[all]"
python3 -m sglang.launch_server --model-path Qwen/Qwen2.5-VL-7B-Instruct --host 0.0.0.0 --port 30000

# 单卡放不下时用张量并行切分
python3 -m sglang.launch_server --model-path <hf-id> --tp 4 --host 0.0.0.0 --port 30000
```

就绪信号：终端打印 `The server is fired up and ready to roll!`；浏览器开 `http://<机器>:30000/docs` 能看到 Swagger UI。

自检一条请求：

```bash
curl http://localhost:30000/get_model_info
# 预期：JSON 里 is_generation=true 且 model_path 是字符串 —— 这正是 preflight 要核的字段

curl http://localhost:30000/v1/chat/completions -H "Content-Type: application/json" \
  -d '{"model":"Qwen/Qwen2.5-VL-7B-Instruct","messages":[{"role":"user","content":"ping"}]}'
```

`--shm-size` / `--ipc=host` 最容易漏：共享内存不够会在进程间通信处崩，报错和模型本身无关。若报 `OSError: CUDA_HOME environment variable is not set`，`export CUDA_HOME=/usr/local/cuda-<版本>` 即可。其余调优参数（分块预填充、显存占比等）见官方 Server Arguments 文档，本文只列已核实的启动参数。

接进 PlayRaanger：租的机器通常是公网地址，**属于远程模式**，必须显式授权 + 强制 TLS：

```powershell
$env:PLAYRANGER_VISION_MODEL_URL = 'https://<你的域名>/v1'   # 必须以 /v1 结尾
$env:PLAYRANGER_VISION_MODEL     = 'Qwen/Qwen2.5-VL-7B-Instruct'
$env:PLAYRANGER_VISION_API_KEY   = '<只走环境变量，不写进配置文件>'
$env:PLAYRANGER_ALLOW_REMOTE     = '1'                       # 不设这个会抛 REMOTE_MODEL_REQUIRES_EXPLICIT_CONSENT
npm run cli -- preflight
```

预期：`preflight` 报 `backend: "sglang-native-api-reported"`。缺任何一项会分别抛 `REMOTE_MODEL_REQUIRES_TLS`（非 https）、`MODEL_BASE_MUST_END_WITH_V1`（路径不是 `/v1`）、`REQUESTED_MODEL_NOT_SERVED`（model id 与服务加载的不一致）。

回滚：`Remove-Item Env:PLAYRANGER_ALLOW_REMOTE` 等即可；关机即停止计费。**记得关机**——按小时计费最容易忘。

---

## 5. 路径 C：云端 OpenAI 兼容服务（最省事，但不是 SGLang）

魔搭 / 硅基流动 / OpenRouter 等提供 OpenAI 兼容的视觉模型端点。接线方式与路径 B 的「接进 PlayRaanger」完全一致（https + `/v1` + `PLAYRANGER_ALLOW_REMOTE=1`）。

代价：`preflight` 会判 `backend: "unverified"`，因为它核的是 SGLang 原生 `/get_model_info`。这类成绩只能记为「OpenAI 兼容端点实测」，不能记为「SGLang 实测」——归因不同，不许混写。

---

## 6. 数据授权红线（三条路都适用）

一旦配上远程视觉模型，**截图与游戏状态会离开本机**。所以：

- `PLAYRANGER_ALLOW_REMOTE=1` 是显式授权开关，默认不设；不设就抛 `REMOTE_MODEL_REQUIRES_EXPLICIT_CONSENT`，不会静默上传。
- 密钥只经环境变量，不写进 `.playrangerrc.json`、不进浏览器、不进证据包。
- 被测项目的截图可能包含未公开的美术、关卡与 UI。上远程之前先确认你有权把这些内容发给该服务商。
- 巡检默认无账号浏览器上下文、同源网络策略、阻止 WebSocket，不读取或修改外部游戏源码、素材、存档。
- 哈希不是访问控制。

---

## 7. 来源分级

- **A 级（本机实测）**：第 1 节全部数字、Ollama 模型清单、磁盘余量、preflight 判定字段（读自 `packages/runner/src/preflight.ts`）、环境变量名（读自 `packages/runner/src/model-client.ts`）、错误码（读自 `packages/runner/src/errors.ts`）。
- **B 级（官方/多方一致的公开文档）**：SGLang 在 Windows 需 WSL2、Python 3.10+、需 NVIDIA CUDA GPU；`lmsysorg/sglang` 镜像与 `--gpus all --shm-size --ipc=host` 启动方式；`python3 -m sglang.launch_server --model-path --host --port --tp`；就绪信号 `The server is fired up and ready to roll!`；`--prerelease=allow` 的必要性；`latest`/`dev` 是可变标签、生产用 `-runtime` 并锁版本。
- **C 级（单一来源或推断，未复核）**：具体 CUDA 版本门槛（有来源称需 CUDA 13、CUDA 12.9 wheel 已退役，另有来源称 11.8/12.1 即可 —— 版本区间随 SGLang 发布变化，装之前请查当时的官方 Installation 页）；Python 上限；各家 GPU 租赁商的实时价格与显存档位。
- **未验证**：本文没有跑通过任何一次真 SGLang 服务，全部 B/C 级内容来自公开文档，不是本机实测。`qwen2.5vl:3b` 的实际推理质量与 X3 互证效果尚未测。

### Sources

- [SGLang 大模型推理服务快速上手：新手完整入门指南与避坑清单](https://m.blog.csdn.net/gitblog_00606/article/details/155341924)
- [如何快速上手 SGLang：从安装到跑通服务的完整指南](https://blog.csdn.net/gitblog_01060/article/details/160068798)
- [SGLang 部署实操指南：从单卡启动到高并发调优](https://blog.csdn.net/gitblog_00343/article/details/156411746)
- [SGLang 部署 OpenAI 兼容服务：启动参数与并发调优｜力达云](https://lidayun.com/article/compute-sglang-serve)
- [SGLang 本地模型部署实战：从加载到接入聊天应用的完整指南](https://blog.csdn.net/weixin_28729331/article/details/165690579)
- [【AI模型】部署-SGLang（含平台支持表：Windows 需 WSL2）](https://blog.csdn.net/chenghai37/article/details/159730885)
- [Installation - SGLang 官方文档](https://sgl-project-sglang-93.mintlify.app/installation)
- [SGLang 大模型部署指南（OpenCloudOS 容器部署实例）](https://docs.opencloudos.org/OC9/ai-deployment/ai-application-practice/sglang-model-deployment/)
