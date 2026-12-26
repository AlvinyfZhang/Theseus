# 从 Theseus 向 Harbor 提交改进

截至 2026-12-26，上游为 [harbor-framework/harbor](https://github.com/harbor-framework/harbor)。以下是可复核的调研和行动建议。Theseus 独立发布，尚未代表任何人向上游提交 Issue、评论或 PR。

## 哪些成果能被公开查询

| 想证明的事情 | 公开证据 | 计数口径 |
| --- | --- | --- |
| 做了什么，如何验证 | 已合并 PR、评审记录、测试、合并后的代码链接 | 按具体改进说明，便于同行复核 |
| 在上游的提交量 | [Harbor Contributors](https://github.com/harbor-framework/harbor/graphs/contributors) | GitHub 显示前 100 名，合并提交和空提交不计。检查默认分支及提交邮箱归属 |
| 在 API 可见账号中的位置 | [REST 贡献者列表](https://api.github.com/repos/harbor-framework/harbor/contributors?per_page=100) 和本项目 rank 命令 | 分页汇总 contributions；相同数量显示并列区间。此为自行计算的快照 |
| 协助了讨论、设计、复现或评审 | 对应 Issue、RFC 或 review 永久链接 | 有公开价值，通常不会自动形成代码提交记录 |

GitHub 的[贡献图规则](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-a-projects-contributors)与 [REST 接口说明](https://docs.github.com/en/rest/repos/repos#list-repository-contributors)分别解释网页和 API 的统计限制。API 会缓存结果，并且只有前 500 个作者邮箱会关联到 GitHub 用户。脚本默认不请求匿名记录，保留返回的机器人账号，并单列其数量。网页排序、缓存时间、作者映射和并列处理都会造成差异。合并 PR 的数量也不能直接当成提交数量。

### 一条命令查询

在 Theseus 根目录运行，替换登录名即可。优先使用已授权的 gh CLI，否则查询公开 API。

```bash
./theseusctl rank YOUR_GITHUB_LOGIN
./theseusctl rank YOUR_GITHUB_LOGIN --repo harbor-framework/harbor
```

`records` 为本次取回的记录数，`bots` 为其中标成 Bot 的记录数。若用户对应的提交数为 c，则 `positions` 左端为「提交数大于 c 的账号数 + 1」，右端为「提交数大于等于 c 的账号数」。没有匹配记录时返回 null，应描述为“本次未在该接口找到”，不要写成排名第 0。

2026-12-26 02:30 UTC 实查共 414 条记录，含 2 个 Bot。第 100 个位置的计数为 3。共有 34 个账号同为 3 次，覆盖第 73–106 位。因此 3 次并不保证进入网页前 100。该快照会变化。对外展示时应附仓库、时间、查询口径和已合并 PR 链接。

## 最适合从评测平台切入的三条线

### 1. 比较两次运行时，列出哪些任务没有有效分数

[Issue #4425](https://github.com/harbor-framework/harbor/issues/4425) 指出，部分完成或重跑的基准只给一个分数容易误读。已有 [RFC #4522](https://github.com/harbor-framework/harbor/pull/4522)，优先跟进该讨论，确认维护者是否希望其他人提供测试数据或协助实现。

可以用 Theseus 的 engine.coverage 和 tests/test_workbench.py 的 test_latest_coverage 复现四题。A 得 1，B 得有效的 0，C 首次成功但最后一次没有有效分数，D 从未执行。预期显示 2/4 已评分、1 异常、1 缺失。再测试未知分母、重复试验与任务版本变更。Theseus 的分母取单次运行的任务快照。向上游贡献时，必须另行核实其数据集版本和跨运行重试语义。

### 2. 同名异版任务不能混算

[Issue #4852](https://github.com/harbor-framework/harbor/issues/4852) 已有 [PR #4856](https://github.com/harbor-framework/harbor/pull/4856)。先读已有测试，再尝试找到尚未覆盖的跨版本导入情况。把同名的两份任务设为不同的判分脚本，一个通过、一个不通过，检查 Viewer 是否错误地给出 0.5。必要时补充内容摘要缺失或旧结果迁移的最小样例。Theseus 的本地文件摘要与 Harbor 原生锁文件摘要用途不同，迁移时不要假定两者相等。

### 3. 终端超时的行为一致性

[Issue #4984](https://github.com/harbor-framework/harbor/issues/4984) 讨论不同执行环境的超时类型。可先整理 Docker 的最小超时案例、返回值和日志，记录上游当前分支、Harbor 版本与沙箱版本。超时统一涉及接口设计，待维护者确认期望行为后再改。若希望从小补丁开始，可参考已合并的 [Viewer 修复 #4942](https://github.com/harbor-framework/harbor/pull/4942)，它列出了输入文件组合、前后差异和边界行为。

## 提交顺序

1. **先复核当前进展。** 在 [Issues](https://github.com/harbor-framework/harbor/issues) 和 [PR](https://github.com/harbor-framework/harbor/pulls) 搜索问题编号、报错与关键函数。即使 Issue 未分配，也要搜索未关联的在途 PR。选择真实、可复现、维护者愿意合入的改进。
2. **按上游规则沟通。** [CONTRIBUTING.md](https://github.com/harbor-framework/harbor/blob/main/CONTRIBUTING.md) 要求贡献者理解改动，Issue、评论、文档和 PR 描述由人撰写首稿与终稿，并披露使用了哪些 AI 工具及范围。新 Agent 或沙箱集成需要用户需求证据。核心逻辑或格式变化先提简短 RFC 到 rfcs/。不要直接把整个 Theseus 作为上游补丁。
3. **让贡献归属正确。** Fork 后克隆自己的分支，在本地仓库核对 git config user.email。使用 [GitHub 邮箱设置](https://github.com/settings/emails) 中绑定的邮箱或页面提供的 noreply 地址，避免公开私人邮箱。检查实际提交的 author 后再推送。
4. **提供可复核的小改动。** 调研时上游要求 uv 0.13.5 或更新版本，在仓库根目录执行 uv sync --locked。先写一个能复现现象的测试，在当前主分支看到失败，再修复并跑相关测试。UI 改动附脱敏前后截图。按最新上游 CI 和目录说明补全检查。只有重大功能或破坏性改动才按该指南更新 CHANGELOG。
5. **从 fork 提 PR**，开启 Allow edits by maintainers。说明现象、复现、范围、取舍、测试和 AI 协助。评审中优先回应行为和证据。不要拆分无意义提交、重复提案或为排名制造改动。
6. **合并后验收。** 确认提交进入默认分支，查看合并提交的作者映射，保留 PR、合入后的永久链接和贡献图。统计有延迟，可以次日复查。必要时检查是否使用了未关联邮箱，或多个提交在 squash 合并时被归成一次。

只在自己的仓库、fork 或本地提交不会自动记作 Harbor 上游贡献。更有解释力的公开成果是某个已合并修复解决了什么实际问题、补充了哪些回归测试，以及在明确日期和口径下的贡献记录。
