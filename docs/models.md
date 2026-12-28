# 模型评测与并行实验

Theseus v0.3 将「Agent 评测」和「模型评测」分开。每个入口都能创建单独的实验，按相同任务 ID 与快照摘要汇总。主服务只绑定本机。

| 要解决的问题 | 入口 | 保持不变的条件 |
|---|---|---|
| 看一个 Agent 的质量、速度和用量 | [单 Agent 能力](http://127.0.0.1:8765/#ability) | 选一份运行。可按用户目标选配综合分 |
| 不同检索、工具或策略的端到端效果 | [多 Agent 横评](http://127.0.0.1:8765/#matrix) | 同一任务集和判分器，每个 Agent 可有自己的模型、指令和工具 |
| 去掉 Agent 控制层后的直接回答 | [基座直测](http://127.0.0.1:8765/#models) | 一次只提交原始题面，没有追加指令、RAG、工具、短期或长期记忆 |
| 同一 Agent 上更换底层模型 | [固定 Agent 换模型](http://127.0.0.1:8765/#fixed) | 同一个控制器、指令、运行方案、题集、重复数和并发设置 |

## 直接测模型

1. 启动 Ollama 或准备已授权的 ChatGPT 直连、兼容 API。点「新建模型评测」，可全选本机模型，也可批量粘贴模型名。
2. 只选择包含完整输入的文本题。模型收到 Case 的 prompt，答案、验收规则与标注只用于本地校验。不会启动 Harbor Agent、Docker、CLI 或调用工具。为便于跨模式对齐，仍保留任务快照和统一格式的试验记录。
3. 常规直测发送单条用户消息。Chat API 仍可能应用模型自身的聊天模板、服务端策略或采样默认值。Ollama 在 [Raw 模式](https://docs.ollama.com/api/generate) 下改用 generate，显式设置 raw=true，不套用聊天模板。题面应适合补全。此模式沿用所选权重，不会把指令微调后的权重变回预训练权重。
4. 本机 Ollama 可指定上下文上限、最大输出、温度与种子。若触发长度限制，按实际收到的回答判分，仪表盘显示截断数量。实验应使用足够的生成预算，并单独记录冷启动。不同服务器在相同参数下仍可能存在差异。

若需要模型自带的工具与分步执行，请选「固定 Agent 换模型」。例如固定 Theseus 控制器、运行方案、指令和相同的资料检索，再切换 Ollama 的两个模型。Codex 套餐 CLI 属于此类。只能在得到独立授权后通过 ChatGPT API 直测；平台不会提取或复用 CLI 凭据代替 OAuth。

## 并行调度和指标

- 每组实验的参测目标数没有上限。并行目标数默认 3（上限 200，填 0 表示同时派发全部）。另有每个目标的任务并发（1–32）和每题采样（1–50），单批最高 2,000 题。基座直测绕开 Docker 锁并共享 Keep-Alive HTTP 连接池，支持跨来源（Ollama / 兼容 API / ChatGPT）同批混测，且全链路透传采样参数。
- 可用环境变量 THESEUS_MAX_TARGETS 限制每批最大目标并发。只要有空位就会继续派发。队列和执行进程独立于浏览器运行。运行停止请求会取消后续派发或中断已在进行的任务，不会退回之前的服务用量。
- 仪表盘展示对齐耗时/绝对时间轴、7 大核心 KPI、交互式多维雷达图、质量与性价比散点图、消耗构成、逐次数据分布与极性感知逐题热力图。横评列表提供 39 项指标、单位、方向标识、样本数和缺失原因。所有横评侧重实测数值，不强加总分。
- 选择已有实验组时，支持按类别过滤，切换相同版本的交集或各自题集。跨组对照需要自行确认采样预算、控制器、模型服务和指令一致。旧记录保留原有分类。
- 计时从客户端发起请求起算，包含加载与提供商排队。首 token 是第一个非空可见文本片段。没有服务端明细时不估算内部推理耗时。资料召回率只对存在检索与相关资料标注的任务定义，禁止把直测模式的缺失项当成零分。

## 接入多个兼容服务

服务启动前可用 THESEUS_API_BASE 和可选的 THESEUS_API_KEY 配置默认模型服务，在本机数据目录的 models.json 登记更多连接。例如：

```json
{
  "local": {"base": "http://127.0.0.1:1234/v1"},
  "remote": {"base": "https://model.example.invalid/v1", "key_env": "MY_MODEL_TOKEN"}
}
```

在兼容 API 页选择连接，输入模型 ID 后点「加入列表」，可切换下一连接继续添加。连接须支持 Chat Completions 的 SSE 文本事件、用量和 [DONE]。HTTPS 地址不得含秘密、查询参数或 URL 凭据。请只连接可信服务，密钥从启动环境读取。

## CLI

```bash
./theseusctl run invoice-net --mode direct --agent ollama --model MODEL_ID --wait
./theseusctl run invoice-net --mode direct --agent ollama --model MODEL_ID --raw --wait
./theseusctl run invoice-net --mode fixed --agent ollama --model MODEL_ID --wait
./theseusctl matrix path/to/experiment.json
./theseusctl metrics RUN_A RUN_B RUN_C
```

下方矩阵可改用真实模型 ID。mode 取 direct、fixed 或 agent，concurrency 对应并行目标数，parallel 对应每组任务并发。fixed 下要求所有配置的入口、指令、运行方案和账号一致。

```json
{
  "mode": "direct",
  "name": "同题模型对照",
  "concurrency": 3,
  "parallel": 1,
  "samples": 1,
  "tasks": ["invoice-net", "meeting-slot"],
  "agents": [
    {"label": "实验 A", "provider": "ollama", "model": "MODEL_A"},
    {"label": "实验 B", "provider": "ollama", "model": "MODEL_B"},
    {"label": "实验 C", "provider": "ollama", "model": "MODEL_C"}
  ]
}
```
