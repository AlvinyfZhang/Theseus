<p>
  <img src="docs/logo.png" alt="Theseus Logo" width="128" height="128" />
</p>

# Theseus

Theseus 基于 [Harbor](https://github.com/harbor-framework/harbor) 的本地 Agent 与大模型评测工作台，完整打通 Harbor 全部 **51 个内置 Agent** 与 **41 种沙箱环境**。支持将 **Agent 评测**（单 Agent 能力加权、多 Agent 无打分横评）与 **模型评测**（跨来源基座直测、固定 Agent 换模型）清晰分离，提供 **39 项实测指标**、多维雷达图、质量与性价比散点图、极性感知热力图、对齐耗时时间轴，以及从线上 Badcase 回流、动态 LLM 用户模拟到本机 Git Benchmark 发布的完整闭环。

![多 Agent 横评界面，展示 7 大核心 KPI、交互式多维雷达图、质量与性价比散点图、消耗构成与逐次数据分布](docs/compare.png)

![评测总览界面，展示极简编辑级暖瓷灰配色、忒修斯之船分段迭代徽标与顶部 Agent/模型切换条](docs/dashboard.png)

截图来自内置评测样本。新安装默认包含内置示例任务，不附带他人的运行记录、模型授权、外部数据或专家结论。

## 个人评测实验室

[打开实验室](http://127.0.0.1:8765/#studio/judge) · [安装与操作手册](docs/lab.md)

组合评分、容器脚本和大模型裁判可用于历史记录复评。支持失败自动修复、动态 LLM 用户模拟器、语义记忆、进程与浏览器状态恢复、Trace 失败分类与重跑、原生 PPT 溢出与视觉验收、OCR、MLX 微调和含 `nop` 负对照的基准核验。个人使用无需企业认证，对照记录与模型权重仅保存在本机。

**每次启动、打开或刷新工作台都会自动后台检测 Harbor 官方 GitHub 默认分支。** 只要提交变更就会在独立虚拟环境中安装、执行多维兼容性冒烟测试并原子切换，同时自动清理历史冗余缓存与压缩包（`prune()` 仅保留当前与上一回滚版本）。网络或兼容性异常、中断重启时自动自愈并保留上一个工作环境，状态实时显示在「模型与环境」。

## 选择评测方式

[模型评测与并行实验指南](docs/models.md) 说明如何区分基座直测、固定 Agent 换模型和端到端 Agent 评测。顶部导航栏提供 **Agent 评测 / 模型评测 / 基准与回流 / 实验室** 一键切换。实验支持任意多组目标（批并发最高 200、单组任务并发 1–32、每题采样 1–50、单批最高 2,000 题）。

| 想做的事 | 页面 | 输出 |
| --- | --- | --- |
| 分析单次 Agent 评测 | 单 Agent 能力 | **39 项指标**（含消除幸存者偏差的综合准确率、纯解码速度 `decode_tps` 与 `tpot`）、7 大核心 KPI、雷达图/散点图与逐题明细；可选权重与目标打分并始终保留原值 |
| 横向比较多个 Agent | 多 Agent 横评 | 任意添加 N 组配置（支持 Harbor 原生 51 个 Agent 与 41 种环境），按相同任务版本对齐，展示雷达图、散点图、极性热力图与 39 项对比清单，导出 HTML/CSV/JSON，不强行打分或排名 |
| 只测基座模型能力 | 基座直测 | 仅发送原始题面，绕开 Docker 锁并共享 HTTP 连接池，支持本机 Ollama（含 Raw 无模板）、ChatGPT 直连与兼容 API **跨来源同批混测**，全链路透传采样参数 |
| 在同一套 Agent 流程中换模型 | 固定 Agent 换模型 | 锁定同一控制器、指令与运行方案并行对比任意多模型，支持对齐耗时时间轴、消耗构成、分布图与逐题热力图 |
| 定位退化与 Badcase 回流 | 逐题对比、失败回流 | 逐题奖励差、Trace 失败分类学（超时/工具错误/连续重复/空回复）、手工标注与复测 |
| 建设与维护题集 | Benchmark 中心、反馈与验收 | 最高 2,000 题单集管理、专家评审与仲裁、Git 发布与自动回滚保护、固定版本周度回归、保留 `<evidence>` 上下文与去污染开关的 SFT/DPO 导出 |
| 构造专项评测 | 基准与专项接入、PPT 渲染验收 | 任意 Harbor Hub 数据集（含多步骤任务）、授权数据转换、SQL 浮点容差与防 OOM 隐藏库、资源隔离代码评测、PPT 换行溢出/浏览器渲染/多模态复核、Skyline 多轮任务 |
| 还原执行过程 | 运行与沙箱 | 运行策略、安全转义 Hook、动态 LLM User Simulator、记忆、Git 工作区、Skill、MCP、逐步检查点和分支续跑 |
| 自动质检 | 流程与质检 | 正反对照、阈值门禁、自动分块入库、双人抽检与 **Cohen's Kappa** 一致性、固定种子分层本地分类器训练 |

详见 [操作手册与边界](docs/workflows.md)、[指标说明](docs/metrics.md) 和 [开源贡献指南](docs/contributing-to-harbor.md)。

## 在 Mac 上打开

已部署的工作区可直接双击 **启动 Theseus.command**。服务只监听 [127.0.0.1:8765](http://127.0.0.1:8765/)。窗口打开期间请保留启动它的终端，按 Ctrl+C 可关闭服务。再次双击会复用已启动的服务。运行中的评测有独立进程，需要中止时先在详情页点「停止评测」。

新安装需要 Git、uv、Node.js 22.12+、npm、Docker 和 Docker Compose。PPT 浏览器渲染还需 Google Chrome。可使用 Docker Desktop 或 Colima。启动脚本通过 uv 准备 Python 3.12 并按锁文件安装依赖。首次安装和获取容器镜像需要联网。单独做模型直测无需 Docker。

```bash
git clone https://github.com/AlvinyfZhang/Theseus.git
cd Theseus
./theseusctl serve --open
```

本机环境可在「模型与环境」检查。默认端口被占用时用 `./theseusctl serve --port 8767 --open`。用 Colima 时可通过 `THESEUS_COLIMA=my-profile` 指定已有配置。Docker 未运行时，准备环境会尝试启动现有 Colima 配置或创建 theseus 实例。应用不会修改 Docker 的全局默认上下文。

## 5 分钟跑通

1. 在「任务库」选中「发票净额核对」，点「评测所选」。选择 **Oracle 参考解** 检查环境和判分器，预期奖励为 1。
2. 在结果页点「重新评测」，将执行方式改为 **Nop 空操作**，预期奖励为 0。两次都不需要模型。
3. 在「模型与环境」确认 **Codex CLI** 显示可用。选择「编写订单汇总脚本」运行一次，可在试验详情展开多轮命令、容器反馈和判分输出。
4. 在「失败回流」为未通过样本记录原因。单题复测或只复测失败题时，可更换 Agent 或模型。原记录保持不变。
5. 在「逐题对比」选 A/B 两次运行，查看可比题数、各题奖励差和未覆盖任务。运行详情可下载 CSV、完整 JSON、失败集 JSONL 和标准 Harbor 任务包。**任务包含答案**，导出报告可能包含题面和模型输出，请按数据权限分享。

## 登录和用量

| 执行方式 | 连接方式 | 何时使用 |
| --- | --- | --- |
| Harbor 原生 Agent | 动态接入上游 Harbor 全部 51 个内置 Agent 与 41 种沙箱环境（支持 `--harbor-agent` / `--harbor-env`） | 完整复现 `claude-code`、`codex`、`openhands`、`aider`、`terminus-2`、`gemini-cli`、`acp:*` 等官方 Agent 与云端/本地容器评测 |
| Ollama 本机 | 读取本机 11434 端口的已安装模型列表 | 支持模型直测、固定 Agent 与多 Agent 实验 |
| Codex 流式 | 官方 Codex App Server，使用当前 ChatGPT 登录，优先选择账号默认可用模型 | 首段可见文本计时、用量及模型信息 |
| Codex CLI | 终端执行 `codex login` 选择 ChatGPT。每次通过官方 `codex exec` 发起独立请求 | 沿用本机 ChatGPT 登录。忽略用户配置并移除子进程的 API key 覆盖项 |
| ChatGPT 直连 | 在「模型与环境」点击 **Continue with ChatGPT**，在官方页面同意 Theseus 使用套餐，再选可用模型 | 适用于有资格的本地个人项目用户。使用独立的 OAuth 授权和 Responses API |
| Codex · CC Switch / Claude Code | 先在 CC Switch 切换对应 CLI 的供应商，再回到 Theseus 选择对应入口 | 由 CLI 自行读取当前配置。可能按供应商 API 计费 |
| 兼容 API | 启动服务前通过环境变量设置 THESEUS_API_BASE 和可选的 THESEUS_API_KEY | 支持 Chat Completions 流式事件与用量上报的服务。地址以 /v1 结尾 |
| 外部 Agent 服务 | 在本地 endpoints.json 注册服务，选择其 ID | 评测真实业务服务的回答、检索、工具与用量，支持 JSON 和 SSE |
| 本地分类器 | 输入「流程与质检」中通过验收的模型版本编号 | 本地分类标签预测 |
| 导入答案 | 直接粘贴结果，或导入任务编号到字符串答案的 JSON 对象 | 比较已有模型输出，无需重复推理 |
| Oracle / Nop | Harbor 内置执行器 | 校验任务与判分器 |

CLI 模式调用本机工具，凭据由 CLI 管理，Theseus 不复制其登录文件。直连模式的令牌仅保存在本机用户的 `~/.config/theseus/`，凭据文件使用 0600 权限。应用使用官方授权页、PKCE、身份校验和独立套餐使用权限，只有在授权后才请求模型列表。请在 [ChatGPT 用量设置](https://chatgpt.com/settings/usage) 管理用量或权限。可用性因账号和工作区而异。请在切换供应商前等当前评测完成，重跑时注意确认登录账号。

题面和必要的终端反馈会发送给所选模型服务。默认单轮文本题每次试验发起一次模型请求，默认终端题最多 6 轮。自定义运行方案和模拟用户可增加轮次与重试。页面的 token 数来自服务返回的用量，包含输入缓存，无法直接据此换算套餐余额或费用。

## 命令行

```bash
./theseusctl update
./theseusctl doctor
./theseusctl prepare
./theseusctl tasks
./theseusctl run all --agent oracle -n 4 --wait
./theseusctl run invoice-net --agent nop -k 2 --wait
./theseusctl run invoice-net ticket-route clean-tags meeting-slot trace-percentile \
  --agent submit --answers examples/predictions.json --wait
# 下两条会调用当前 Codex 套餐
./theseusctl run atlas-expense --agent codex-stream --runtime debug --wait
./theseusctl matrix examples/comparison.json
./theseusctl metrics RUN_ID_A RUN_ID_B
./theseusctl history
./theseusctl show RUN_ID
./theseusctl rank YOUR_GITHUB_LOGIN
```

`-n` 指定单次运行内的并发数，`-k` 指定每题试验次数。单独提交的运行按后端排队。矩阵实验按指定的并发目标数派发。省略 `--wait` 后返回运行编号。使用 `--wait` 时进程退出码反映执行是否完整，通过率看输出中的 pass 和 fail。

## 接入任务

「任务库 → 批量导入」支持 JSONL 或 JSON 数组，单批最多 **2,000 题**。编号唯一，标准答案使用字符串。示例见 [tasks.jsonl](examples/tasks.jsonl) 和 [导入答案样例](examples/predictions.json)。

```json
{"id":"math-add","title":"加法测试","category":"数学","prompt":"只输出 2 + 3 的和","expected":"5","rule":"number"}
```

- `exact` 仅去除首尾空白，`number` 按有限十进制值相等判分（支持规范千分位如 `1,795`），`json` 忽略对象键顺序并保留数组顺序（支持自动剥离纯 Markdown 代码围栏，拒绝重复键和无效数值）。另有 contains、keywords 和 set，支持版本化评分模板。
- 已有 Harbor 单步及多步骤任务可放入 `.theseus/native/<task-id>/`。目录名使用小写字母开头，可含数字和短横线。需有 `task.toml`、`instruction.md`、`tests/test.sh`（或多步 `steps`）和可用的容器环境，运行 Oracle 还需 `solution/solve.sh`。参见 [订单脚本任务](examples/harbor/order-rollup)。
- 命令行导入用 `./theseusctl import path/to/tasks.jsonl`。自定义任务、快照和原始结果保存在 `.theseus/`，可通过 `THESEUS_HOME` 分离工作区。每次运行的 `dataset/` 可用原生 Harbor 重跑，`jobs/` 可用 `harbor view` 查看。

**只执行可信任务。** 原生任务能提供 Compose 文件、脚本和容器配置，运行前需人工检查外部挂载、网络和资源。内置任务关闭容器网络。宿主机 CLI 和模型连接仍需联网。不要将本机服务暴露到公网。

## 实现与验证

- [设计、计分口径和测试说明](docs/design.md)
- [如何参与 Harbor 上游及查询公开贡献排名](docs/contributing-to-harbor.md)
- 单元测试与前端构建可通过下列命令复现。

```bash
uv sync --locked --python 3.12 --extra cloud
.venv/bin/pytest -q
.venv/bin/ruff check theseus tests
cd web && npm ci && npm run build
```
