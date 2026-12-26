# 操作手册与验收边界

## 选择测量对象

| 问题 | 保持不变 | 改变 | 结果如何解释 |
| --- | --- | --- | --- |
| 哪个模型在本场景更合适 | 任务快照、工具权限、指令、检索器、采样次数、并发与控制程序 | 模型 ID | 在这套条件下的模型差异，包含客户端及服务延迟 |
| 哪套策略有效 | 模型、题集及环境版本 | 一项提示、记忆、Skill 或工具策略 | 该策略与当前模型配合时的效果 |
| 哪个 Agent 更适合上线 | 业务目标、输入、验收器、预算 | 整套 Agent 及其工具、检索和记忆 | 系统端到端效果。各模块可能共同影响结果 |

「单 Agent 能力」选一次运行，按需打开加权分。「多 Agent 横评」用同一份快照创建多组，或选择历史运行，逐项读取全部可用值。使用「成本设置」时，确认价格单位和缓存折扣一致。示例 [comparison.json](../examples/comparison.json) 用同一模型的两套指令演示策略实验，命令为 `./theseusctl matrix examples/comparison.json`，会调用当前登录的 Codex 套餐。

[Codex App Server](https://developers.openai.com/codex/app-server/) 流式入口和传统 Codex CLI 的文本任务在宿主机请求回答，平台将产物送入 Docker 判分。终端任务由 Theseus 的外部 Agent 控制器调用模型和容器，适合测试带工具执行的系统。两者均限制宿主机工具。若目标是已部署的业务 Agent，优先接其真实服务或实测日志。

### 外部 Agent 服务

将操作员信任的地址登记在数据目录下的 `endpoints.json`，默认位于 `.theseus/endpoints.json`。每个服务使用独立 ID。可使用本机 HTTP 或远端 HTTPS，禁止 URL 携带令牌或查询参数。可选鉴权字段指向环境变量名，值由服务启动者提供。应用不会把密钥存进任务文件。

```json
{
  "support-a": {
    "url": "http://127.0.0.1:9009/evaluate",
    "send_documents": true
  },
  "support-b": {
    "url": "https://agent.example.invalid/evaluate",
    "token_env": "SUPPORT_B_TOKEN",
    "send_documents": false
  }
}
```

在「新建横评」中选择「外部 Agent 服务」，填写服务 ID，或用 `./theseusctl run atlas-expense --agent service --model support-a --wait`。请先确认题面、资料与执行权限允许发送。端点独立执行任务，适用于一次请求完成的回答类评测。需要操纵容器时使用原生运行方案。

服务接收 JSON POST，包含 trial、question、instruction，以及显式允许时的 documents。平台不发送参考答案、相关资料标注或内置检索排名。下方是一份接口响应示例。

```json
{
  "answer": "7",
  "model": "deployment-v2",
  "retrieved": ["HR-02", "HR-01"],
  "citations": ["HR-02"],
  "tools": ["search", "lookup"],
  "model_calls": 1,
  "input_tokens": 910,
  "cached_tokens": 200,
  "output_tokens": 12,
  "first_token_ms": 390,
  "cost_usd": 0.003
}
```

仅 answer 必需。tools 为实际调用的工具名列表。模型与用量、检索、引用由服务报告，未报告的检索不会自动用本地 BM25 填充。耗时用客户端计时。若响应是 `text/event-stream`，可用以下事件让 Theseus 直接计量首个非空文本片段。final 事件必须存在。

```text
data: {"type":"delta","text":"7"}

data: {"type":"final","result":{"retrieved":["HR-02"],"citations":["HR-02"],"tools":["search"]}}
```

## 保存反馈、建集和发布

1. 从「运行记录」打开试验，查看答案、耗时、调用、ATIF、测试输出和版本。标注事实依据后，人工核定幻觉率只计入已核验的回答。
2. 点击「转入验收」。也可在「反馈与验收」导入历史失败集 JSONL、含 role/content 的对话或 ATIF 记录。系统提取文本并提示工具失败特征。工具命令不会因导入而执行。
3. 在「流程与质检」查看本机接收目录。由生产系统的采集进程写好 JSON/JSONL 后再原子移入，也可使用 `./theseusctl feedback feedback.jsonl`。Web API 位于 `POST /api/feedback/import`，请求体为数组，附带 `Content-Type: application/json` 和 `X-Theseus: 1`。服务只监听本机。每批不超过 100 条。
4. 补齐用户期望、环境说明、评分规则、质量等级和评审人。文本问题可先点击「沙箱复验原答案」，在隔离容器内按当前验收标准重测原输出。原生任务可从源试验打开检查点。没有历史镜像、文件或业务依赖时，单凭日志不能恢复原现场。
5. 多人分派、双人抽检和仲裁均记录在本地。存在分歧时由其他评审人仲裁。通过后将候选题加入目标 Benchmark。每个题集可维护来源、需求、负责人、评审名单和验收标准。单个任务可同时属于多个题集。
6. 在「Benchmark 中心」发起 Oracle 验收或使用覆盖同一题集且全部通过的运行。核对验收依据，完成专家审批，再填写唯一版本号和变更说明。发布过程会重新计算任务摘要，并提交到本机独立 Git 仓库 `.theseus/bench/library/<id>/`。不会向公开 GitHub 推送私有数据。
7. 在版本历史中切换当前版本，重新评测、发起横评或下载任务快照。可按指定版本设置每周回归、阈值和执行模板。主服务需运行，错过的周期会在下次启动时补一次。涉及模型或云端费用时必须显式允许。切换当前版本不会改写已有计划。

## 运行、调试与资源

- 「运行与沙箱」支持项目、执行身份、容器 UID、CPU、内存、重试、并发、上下文策略、记忆、断点、模拟用户和事件 Hook。模拟用户可指定 Persona 与逐轮追问。Hook 可设置变量、插入提示、要求或拒绝内容、停止、记录记忆或在容器内执行命令。预设 Oracle 与 Nop 不运行自定义模型交互。
- Git 工作区来自 `.theseus/lab/repos/<repo>` 下的可信本机仓库。选定版本会导出已跟踪文件并保存提交 ID。Skill 内容写入容器，也会作为提示提供。MCP 使用 `.theseus/lab/mcp/<名字>/server.py` 的 stdio 服务，工具列表及调用由容器内客户端完成。所需依赖须在镜像中可用。请审核代码和敏感文件。
- 运行方案的短期对话、压缩历史、跨次记忆分别保存在试验状态、上下文和按身份分隔的记忆库里。跨次记忆需开启召回并用 remember 动作写入。仅对正文做字数控制，不等价于供应商 token 上限。
- 选择「本地逐步检查点」等带快照的方案后，支持在主容器可写层和 Agent 状态上分支。暂停时可补充指令，等待窗口 100 秒。通过「沙箱回放」打开无网络的临时容器，查看文件、执行命令、复核奖励或从该状态继续。载入测试后禁止续跑，以免泄露答案。会话在约 15 分钟后到期。旧记录需确认后才能尝试执行已有命令重建。
- 检查点是 Docker 镜像加运行状态。不会恢复进程内存、挂载卷、其他容器、浏览器存活会话、远端服务或网络响应。检查点在 Docker 中保留，会占用磁盘，不能无审查地分享。
- 单独运行按执行后端分队列，批量实验按目标并发分发，组内任务由 Harbor 或直测执行器处理。在当前数据目录的 `access.json` 可设置 actors（项目/身份到容器 UID 的映射）、providers、backends、max_parallel、max_trials、max_cpus 和 max_memory_mb。建议独立工作区使用不同的系统账号、Docker 上下文和 THESEUS_HOME。评审人姓名属于本地操作记录，不提供企业账号认证。

```json
{"actors":{"eval/runner":1001},"providers":["codex-stream","oracle","nop"],"backends":["docker"],"max_parallel":2,"max_trials":50,"max_cpus":2,"max_memory_mb":2048}
```

### 云沙箱

启动器安装 Harbor 的 Modal、Daytona、E2B 与 GKE 可选依赖。运行方案选择云端后须关闭本地检查点和断点。运行监控只检查 SDK 与配置存在性。云端需要自己的账号、资源、网络、镜像和数据许可，任务文件与选择的注入资产会传至相应提供商。

- Modal 使用本机配置或 MODAL_TOKEN_ID 和 MODAL_TOKEN_SECRET。Daytona 使用 DAYTONA_API_KEY 等配置。E2B 使用 E2B_API_KEY。
- GKE 需要 gcloud、可访问集群的 kubeconfig、镜像仓库，以及 THESEUS_GKE_CLUSTER_NAME、THESEUS_GKE_REGION、THESEUS_GKE_NAMESPACE、THESEUS_GKE_REGISTRY_LOCATION、THESEUS_GKE_REGISTRY_NAME。项目可用 THESEUS_GKE_PROJECT_ID 指定。
- 本版的云端选项针对沙箱执行。调度和 UI 仍在本机。交付测试未开通或计费运行任何云资源。

## 基准转换与专项任务

「基准与专项接入」提供三个入口。转换先生成候选文件，需要查看原始文件、脚本和镜像并确认信任后才会加入任务库。按任务目录摘要与外部参考分检查一致性。

| 来源 | 支持的范围 |
| --- | --- |
| Harbor Hub | SWE-bench Verified 与 Pro、Terminal-Bench 2.1、SkillsBench、NL2Repo-Bench、DeepSWE 1.1、PhysicianBench 的单步 Harbor 封装。支持 revision、偏移、数量与 ZIP。每个来源已抽取一题校验，未完成全量官方跑分。PhysicianBench 是社区封装，执行涉及额外数据与镜像权限 |
| X-Bench / ClinEnv | [X-Bench](https://huggingface.co/datasets/xbench/DeepSearch) 使用有权读取的明文记录。[ClinEnv](https://github.com/ylin766/ClinEnv) 接收去标识分阶段记录，提供标签集合 F1。可导入已准备的 Harbor ZIP。这两种本地转换不复刻原官方在线检索、多角色或医学本体评判 |
| 业务题 | 有内置样例与字段映射。Text2SQL 用公开库和隐藏库分别比对查询结果，代码使用隔离标准输入输出，文本校正按字符编辑距离评估，合同证据题支持资料与引用，Skyline 按 Persona、初始问题与最多三个等级生成多轮任务 |
| PPT | 结构化布局任务由脚本核验关键词、页数、位置和层级。PPT 验收另可选择试验、JSON 或 PPTX，Chrome 离线渲染单页并检查边界、溢出、重叠和字号。多模态复核在明确同意后将该页截图和要求交给 Codex。PPTX 投影不保证还原所有字体、母版、组合、动画与图表 |

## 质检与后训练

工作流可串联 Oracle 正对照、Nop 负对照、按模板评测、多个指标阈值与反馈回流。缺少指定指标或试验不完整时不放行。控制步骤只在评测服务运行时推进。批次可随机抽检并指定双人比例，展示双评一致率。

已审批且标记授权、满足质量条件的样本可去重导出为 SFT、DPO 或任务 JSONL。导出前请自行复核脱敏与数据权利。内置训练器面向多项式朴素贝叶斯文本分类，按标签留出验证，展示混淆矩阵和准入门槛。可将通过验证的版本编号填入「本地分类器」参加评测。大模型微调与生产发布由外部训练系统负责。
