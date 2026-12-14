# 测试基建检查

[常规 CI](../../.github/workflows/ci.yml) 在已有的 lint runner 上比较 PR 合并提交和第一父提交。用 Git 读完整文件列表，重命名按删除和新增处理。只在涉及测试、测试数据、测试工具或其工作流时调用 [Test infrastructure](../../.github/workflows/test-infra.yml)，包括草稿。单独修改产品或普通文档不会分配额外 runner。测试目录里由用例目录生成器消费的 README 和夹具文件也算输入。

排队期间主干可能前进。确认合并提交的第二父提交是事件指定的 PR 头提交，再用本次检出的第一父提交计算差异，避免把同期合入的其他测试也选进来。选择结果在 lint 摘要里，检查结论在单独的作业里。选择失败时提示证据不足。检查失败时保留失败状态，不接入其他作业的成功条件。分支保护由仓库管理员维护，现阶段不要求这些新作业通过。

## 如何复核

从仓库根目录运行。选择和报告反例只需仓库指定的 Node 版本，其他命令先运行 `pnpm install --frozen-lockfile`。

| 命令 | 覆盖范围 |
|---|---|
| `node --test scripts/test-infra/*.test.mjs` | 差异选择、缺报、重复、错提交、异常跳过、首跑和重跑 |
| `node scripts/test-infra/check-catalog.mjs` | 通过 Playwright 列出用例，按常规夜跑矩阵统计适用组合，检查正反例。只做发现，不启动产品 |
| `node scripts/test-infra/run-drivers.mjs` | 执行驱动证据、记录和动作登记检查，逐个核对项目和文件确实有通过记录 |
| `pnpm --filter @moonshot-ai/e2e exec playwright test --config=probes/playwright.config.ts` | 用独立构造的 DOM、终端行和 ACP 帧验证五个动作。首次本地运行先执行 `pnpm --filter @moonshot-ai/e2e exec playwright install chromium --only-shell` |
| `pnpm exec vitest run --config scripts/test-infra/fixtures.config.ts` | 双代理日志、假模型额外请求、两种 TUI 渲染模式启动后的进程监听器 |

工作流按改动追加已有的模型回放、证据与回放格式检查、真实 PTY 和 Chromium 探测。纯测试变更仍由原 CI 负责运行对应包的测试。维护路径映射时同时更新 `select.test.mjs`。不要把整组产品场景再跑一次。

## 五个动作的对照检查

[独立 Playwright 配置](../../tests/e2e/probes/playwright.config.ts) 只发现驱动检查。改动驱动、共享支持代码、轮询工具、基建编排或这五个动作的自测时，在一个现有作业里运行。三平台计划复用 Windows 已安装的 Chromium，单平台计划在 Linux 安装无头浏览器。单改普通场景或报表不额外下载浏览器。

- `expectSessions` 区分还没读到、读到了空列表和列表内容不符。真实等待预算不变。只有最后一次读到了列表且内容不符，才能满足检查列表不符的负例。
- `expectTool` 走场景的参数检查入口，再用原始终端行和页面卡片核对输出、路径和状态。
- `expectReply` 和 `expectTranscript` 分别核对当前回合和整个会话，区分用户输入、工具、思考和回复。跨页时同一行只算一次，内容相同但位置不同的两行需要分别计数。
- `waitIdle` 核对排队、流式回复和待处理的用户决定。前台回合失败也可以结束，后台任务继续运行时前台可以空闲。

这些输入不启动产品，无法验证真实滚屏、进程竞态、模型或系统权限。原有真机自测继续运行，独立结果不计入夜跑分母。

## 怎样读夜跑结果

构建时在用例目录中记录本次常规 Playwright 作业计划。每片结果带有本次提交号。汇总时按平台、项目、文件和标题对账，区分用户场景、驱动自测和底层驱动检查。缺少报告、提交不一致、同一组合执行两次或适用用例意外跳过时，在摘要中标明证据不足。首跑失败即使随后复跑成功仍记为失败。没有计划或提交号的旧资料不能证明执行完整。

核对只针对常规产品和驱动项目。重复跑、单测、随机探索、覆盖率、发布产物和性能沿用各自的报告，均不填补常规项目的缺项。原夜跑频率和矩阵保持不变。

增加 Playwright 项目、修改平台排除、分片命名或拆分产物时，请核对 `plan.mjs`、Playwright 配置和工作流三处是否一致。
