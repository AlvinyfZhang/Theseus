# Theseus

Theseus v0.4 基于 [Harbor](https://github.com/harbor-framework/harbor) 的本地 Agent 评测工作台。可在同一组任务上比较模型、提示词和运行方案，分析回答质量、检索引用、首段延迟和成本。支持从业务反馈生成任务，通过评审后发布到本机版本库。

![多 Agent 横评界面，展示两个 Codex 方案在相同检索题上的实测值](docs/compare.png)

截图来自两道内置合成资料题。两组使用同一个模型、两份指令，样本只用于演示计量流程。新安装默认包含 11 道任务，不附带他人的运行记录、模型授权、外部数据或专家结论。

## 个人评测实验室

[打开实验室](http://127.0.0.1:8765/#studio/judge) · [安装与操作手册](docs/lab.md)

组合评分、脚本和大模型裁判可用于历史记录复评。支持失败自动修复、语义记忆、进程与浏览器状态恢复、Trace 重跑、原生 PPT、OCR、MLX 微调和基准核验。个人使用无需企业认证。对照记录与模型权重仅保存在本机。

**每次启动或打开工作台会检查 Harbor 官方 GitHub 默认分支。** 即使版本号相同，只要提交改变就会安装并验证独立环境。新作业切换到最新可用提交。网络或兼容性异常时保留上一个工作环境，状态可在「模型与环境」查看。

## 选择评测方式

[模型评测与并行实验指南](docs/models.md) 说明如何区分基座直测、固定 Agent 换模型和端到端 Agent 评测。实验支持任意多组目标。默认同时派发 3 组，可自行调整。

| 想做的事 | 页面 | 输出 |
| --- | --- | --- |
| 分析单次评测 | 单 Agent 能力 | 34 项指标、计量范围、样本数和逐题明细。可选权重、目标值和方向 |
| 横向比较模型和 Agent | 多 Agent 横评 | 选择已有运行或任意添加配置。按相同任务版本对齐，导出 HTML、CSV、JSON，不计算综合分或排名 |
| 只测模型回答 | 基座直测 | 仅发送题面，支持本机 Ollama、Raw 无模板补全、ChatGPT 直连与兼容 API |
| 在同一套 Agent 流程中替换模型 | 固定 Agent 换模型 | 模型并行跑相同快照，查看排队、首段延迟、输出分布、消耗构成和逐题热力图 |
| 定位退化 | 逐题对比、失败回流 | 逐题奖励差、缺失项、手工标注与复测 |
| 建设与维护题集 | Benchmark 中心、反馈与验收 | 数据来源、需求、评审分派、仲裁、Git 发布、回滚、固定版本周度回归 |
| 构造专项评测 | 基准与专项接入、PPT 渲染验收 | Hub 导入、授权数据转换、隐藏 SQL 库、代码用例、多轮对话、截图与多模态复核 |
| 还原执行过程 | 运行与沙箱 | 运行策略、Hook、记忆、Git 工作区、Skill、MCP、逐步检查点和分支续跑 |
| 自动质检 | 流程与质检 | 正反对照、阈值门禁、失败收集、双人抽检、本地分类器训练 |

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

「任务库 → 批量导入」支持 JSONL 或 JSON 数组，单批最多 100 题。编号唯一，标准答案使用字符串。示例见 [tasks.jsonl](examples/tasks.jsonl) 和 [导入答案样例](examples/predictions.json)。

```json
{"id":"math-add","title":"加法测试","category":"数学","prompt":"只输出 2 + 3 的和","expected":"5","rule":"number"}
```

- `exact` 仅去除首尾空白，`number` 按有限十进制值相等判分，`json` 忽略对象键顺序并保留数组顺序。JSON 判分拒绝重复键和无效 JSON。另有 contains、keywords 和 set，支持版本化评分模板。
- 已有 Harbor 单步任务可放入 `.theseus/native/<task-id>/`。目录名使用小写字母开头，可含数字和短横线。需有 `task.toml`、`instruction.md`、`tests/test.sh` 和可用的 Docker 环境，运行 Oracle 还需 `solution/solve.sh`。参见 [订单脚本任务](examples/harbor/order-rollup)。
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
