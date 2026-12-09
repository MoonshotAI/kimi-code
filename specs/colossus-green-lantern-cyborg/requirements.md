# 桌面端 TUI 对齐与规划/执行运行时改造 — Requirements

## Goal

用一个 spec、一个完成门交付：

1. 以 TUI 实际能力为全集，建立可执行的桌面端 parity 账本，补齐全部缺口，验证并构建 TUI 与桌面端。
2. 扩展现有 spec-goal：需求/任务账本、任务 DAG、worker 隔离、证据门禁、`ledger-v1` 格式与 Scope-Matrix、参照矩阵审计、反空壳与覆盖率门禁，不破坏旧 spec。
3. 完成 Windows 安装：运行中的 exe 不能自我替换，因此用 post-run helper 在进程退出后交换，重启后用 `kimi spec-install-check` 验证；该检查是完成门的一部分。

## Users

- 需要桌面端具备 TUI 全部功能的用户。
- 需要审计 spec 运行“验了哪些条目、跑了哪些命令、为什么通过”的维护者。

## Product decisions

1. 单一完成门：T0.1–T2.12 全部完成且独立 verifier 通过才算交付；任务按依赖排序，工作分组（parity / runtime）不是交付阶段。
2. 本 spec 使用 legacy 格式（无 `Spec-Format`），由现有 spec-goal 实现；`ledger-v1` 是新格式，由 fixture 验证，避免自举矛盾。
3. Spec 审批即范围确认：`design.md` 列出已批准的 exclusion 列表；`ledger` 的 excluded 集合只能 ⊆ 该列表；新增 exclusion 必须改 spec 并重新审批。运行期不调用 AskUserQuestion 做范围确认。
4. Windows 安装分两段但同一 spec：T2.10 构建并写 `pending-restart.json`；用户停止旧 session，用 `dist-native/bin/win32-x64/kimi.exe` 重启并 resume；新二进制里 T2.12 以 `install_pending` block；用户跑 `install-local.mjs` 安装并重启，T2.11 `spec-install-check` 验证 `install-result.json` 并完成门。
5. 不升级版本号，不引入新依赖。
6. 旧 spec 的 R1–R11 行为与回归套件保持不变。

## Requirements

### R1 — TUI 能力账本

- 覆盖：`apps/kimi-code/src/tui/commands/registry.ts` 的 55 个命令；`packages/pi-tui/src/keybindings.ts:71` 的 47 个 `TUI_KEYBINDINGS`；`components/dialogs/*`、`components/panes/*`、`components/chrome/status-surface/regions/*`、`components/messages/*`、`components/messages/tool-renderers/*`、`components/markdown/mermaid-block.ts`、`components/markdown/markdown.ts`、`components/media/inline-image.ts`、`components/media/diff-preview.ts`、`components/media/code-highlight.ts`、`controllers/*`、`config.ts`、`theme/`、i18n。
- 每条记录：id、TUI 源路径、预期行为、状态（`parity`/`equivalent`/`todo`/`excluded`）、`desktopChange`、`verificationPlan`、`verificationEvidence`（`{testFile, testName, command, exitCode}`）、`reason`。
- `tuiParityLedger.test.ts` 检查结构/证据：55 命令、每个 dialog/pane/status/transcript 文件、47 键位 id 都有条目；`todo` 有 `verificationPlan`；`parity`/`equivalent` 的 `verificationEvidence` 的 `testFile` 存在、`testName` 在文件中、`exitCode` 为 0；`excluded` 有 reason 且 id ⊆ `APPROVED_EXCLUSIONS`；keybinding excluded id ⊆ `APPROVED_KEYBINDING_EXCLUSIONS`（默认空，新增需 spec revision）。
- `tuiParityFinal.test.ts` 在 T1.8 断言 `todo === 0`。

### R2 — 豁免与等价物

- 复核现有 9 条 `NO_VUE_COMMAND` 豁免；站不住的改成 `todo`（excluded 集合缩小，仍是批准列表的 subset）。
- `equivalent` 必须给出桌面路径或测试；`excluded` 必须是 `design.md` 的 `APPROVED_EXCLUSIONS` 成员；执行期不得新增 exclusion。
- `APPROVED_EXCLUSIONS`：`editor`、`reload-tui`、`web`、`desktop`、`exit`、`clipboard`、`find`、`workspace`、`export-debug-zip`。

### R3 — Parity 验证、构建与安装

- 串行运行：`apps/desktop` 相关 vitest → `bun run test`（root）→ `cd apps/desktop && bun run typecheck` → `bun run check:lint` → 按包 coverage。
- 独立数据流审查输入 = `git diff HEAD` + `git status --porcelain` 的 untracked 文件及内容；逐核心输入追踪到落盘/输出，`file:line` 为证；假实现阻止完成。
- TUI 构建：`cd apps/kimi-code && bun run build:native:bun:release`，产物 `dist-native/bin/win32-x64/kimi.exe`；桌面构建：`cd apps/desktop && bun run dist`，安装器在 `apps/desktop/dist-app`。
- 安装模型：`scripts/install-local.mjs` 备份 `kimi.exe`，写 detached helper，等当前进程退出后交换，对比 built/installed SHA，备份 `%LOCALAPPDATA%\Programs\Kimi Code`，NSIS `/S` 安装桌面，写 `.install/install-result.json`。
- `install-result.json` schema：`{builtSha256, installedSha256, version, desktopBackup, installerExitCode, at}`。
- T1.8/T2.10 跑构建 + `install-local.mjs --plan`；T2.10 写 `pending-restart.json`；用户用新构建的 `kimi.exe` 重启并 resume；T2.12 以 `install_pending` block；用户安装并重启后 `/spec resume`，T2.11 跑 `kimi spec-install-check`，校验 `install-result.json`、SHA、版本、桌面 exe；通过后完成门闭合。

### R4 — 需求/任务账本

- `ledger.json` 仅用于 `ledger-v1` spec，是持久化运行时状态：`tasks[]` 与 `tasks.md` 一一对应，`requirements[]` 与 `requirements.md` 一一对应，task→R 通过 `Covers:` 多对多。
- 状态：`PENDING`/`DONE`/`BLOCKED`/`UNKNOWN`；`BLOCKED` 是运行级 `SpecRunBlocked` 的投影；不提供执行期 per-task 延期。
- `DONE` 在每轮 `SpecSubmitForReview` 的 verifier 返回该 task `ok` 后写入；后续轮失败时受影响 `DONE` 回退 `PENDING`；完成要求所有 task `DONE` 且最后一轮 verifier ok。
- `ledger.json` 加入 `SPEC_GENERATED_FILES`，运行期冻结；`recordVerification` 同时写 `spec/<id>/verify/vN.json`（`{items, evidenceByTask}`）；缺失/损坏时读该 JSON 的结构化证据重建 `DONE`，其余 `UNKNOWN` 并 block，不自动恢复 `PENDING`。

### R5 — 任务 DAG 与 schema

- `tasks.md` 新增字段（`ledger-v1` 必填）：`Target-Files:`、`Target-Tests:`、`Test-Command:`、`Data-Flow:`（`required`/`not-applicable`）、`Target-Symbol:`、`State-Transitions:`、`Edge-Cases:`（至少 2 条）、`Depends:`。
- `specAcceptanceLint` 解析字段、检测依赖环；调度按拓扑序；同层无依赖 task 可批处理（1–4 个/turn）；无 `Depends` 保持现有顺序。
- 旧 spec 不启用新字段，行为不变。

### R6 — 工具策略与 worker 隔离

- `ledger-v1` authoring：不使用 shell；调查用 `Read`/`Grep`/`Glob`；`Write`/`Edit` 仅限 spec 目录。
- `ledger-v1` implementing：主 agent 不用 `Bash`，`Write`/`Edit` 仅限 spec 目录；subagents 只允许 `spec-worker`/`spec-verifier`；`Agent` 传入其他 catalog profile 必须被 veto。
- `spec-worker` 工具只有 `Read`/`Write`/`Edit`；A 相写 `Target-Tests` + `Target-Files` compileable stub，B 相替换 stub；读守卫拒绝 `tasks.md`/`ledger.json`/`verification.md`/`spec-review.md` 及其他 task 卡片；写守卫按相限制。
- verifier 保留 `Read`/`Glob`/`Grep`/`Bash`；`specVerifierCommandGuard` 注册为 `beforeToolExecute` hook，拒绝写命令和绝对路径写入，只允许测试/类型检查命令；`trackedSignature` 包含 tracked + 非 ignored untracked。
- 旧 spec 继续使用现有 `buildSpecRunPrompt` 和主 agent 执行。
- 构建/最终门禁（T1.8/T2.10）在 legacy 构建 spec 的主 agent 流程运行，不属于 ledger-v1 运行时；ledger-v1 运行只做实现任务。

### R7 — 证据门禁与 verifier 结果

- `SpecVerificationResult` 已有 `items`；`SpecRunVerified`/`SpecVerificationInput` 增加 optional `items`/`evidenceByTask`（旧事件 replay 兼容）。
- `SpecVerifierService` 在 `normalizeItems` 前从 `spec.files['tasks.md']` 读取 `Data-Flow`；code task = `ledger-v1` 且 `Data-Flow: required`；legacy task 不要求 trace。
- `SpecVerificationItem` 增加 optional `dataFlow`/`trace`、`command`/`exitCode`/`fileLine`；`SpecVerificationCheck` 增加 optional `taskId`；prompt/normalizeItems 解析这些字段；ledger 只用结构化字段。
- `submitForReview` 不再丢弃 `result.items`；ledger 只对 `ok` 且证据完整的 task 写 `DONE`。`DONE` 要求：`evidence` + `command` + `exitCode` + `fileLine`，`Data-Flow: required` 的 task 还要求非空 `dataFlow`；非代码 task 要求 `evidence` + 产物/`fileLine`。
- 不新增 `acceptance-report.md`；实现方报告已嵌入 `verification.md`。
- `SpecSubmitForReviewTool` 因写 `verification.md`/blob，元数据改为写，并加注册测试。

### R8 — `ledger-v1`、Scope-Matrix 与 spec 审批

- `requirements.md` 顶部 `Spec-Format: ledger-v1`；`specService`/`specAcceptanceLint` 解析；缺失即 legacy。
- `Scope-Matrix` 是 fenced `json` 块：`{"version":1,"dimensions":[{"id":"string","toy":"string","fullProduction":"string","active":true}]}`；`active=true` 采用 Full Production，`false` 表示用户已划掉；`toy` 只作对照。
- 用户通过 reject + feedback 指定划掉的维度，模型修订矩阵并重新审批；审批界面只读；spec 审批即范围确认。
- `prepareApproval`（异步）校验 schema 与 `active` 类型；`approve()` 使用已准备状态。
- `guardToolExecution` 对 `ledger-v1` 的 auto 路径仍调用 `review.requestApproval(event)`；`undefined`/reject 一律 veto；不改 `exitSpecModeTool` 的批准逻辑。
- 旧 spec auto 行为不变。

### R9 — 参照矩阵与预审审计

- preflight 按 `[实体]×[生命周期]×[异常]` 生成矩阵（非 CRUD 允许领域轴），锚定用户原话或对标物清单。
- 输入：本 spec 的 `requirements.md` 实体/操作/边界 + `design.md` 的参考清单；矩阵 JSON `{entities,lifecycles,exceptions,cells:[{entity,lifecycle,exception,taskIds,covered}]}`；审计 diff cells vs `Covers:`；findings 以 `## Reference audit` 合并进 `recordPreflight` 报告。
- 运行期不得写 `spec-review.md`；新漏项走 `SpecRunBlocked`/新 spec。

### R10 — 反空壳、TestBaseline、覆盖率

- 扩展 `scripts/checks/anti-shell.mjs`：`.vue` 用 `vue/compiler-sfc` 的 `parse` 同时解析 `script`/`scriptSetup` 并保留行号偏移；检测空函数、未消费参数/解构/rest；生产文件全文件扫描；测试文件保留结构性豁免但仍扫 SUPPRESSION/TODO。
- baseline：`scripts/checks/anti-shell-baseline.json`，key `relativePath|ruleId|normalizedSnippetHash`，从 `origin/main` 生成；`--write-baseline` 是代码变更步骤，不运行期更新；`--changed` 校验。
- 零参数常量返回由数据流审查与异构测试抓，不做易误报的 AST 规则。
- 每个核心接口（ledger、task graph、tool policy、context pack、verifier data flow、format、code gate）两组异构输入 + 一组非法输入；持久化测试真实写入后重查，不 mock 核心持久化。
- TestBaseline：代码 task 写 `Test-Command:`；A 相测试写完后运行，red = 测试 runner 非零、输出含 `(fail)`/`AssertionError`/`✗`、测试数 >0；module/compile error 不算 red；测试 import `Target-Files` 符号；日志写 `spec/<id>/baseline/<task-id>.log`；`manual:`/非代码 task 不跑 red。
- `specRunService` 在 A/B 相之间调用 `specTestBaseline`；用 `IAgentEnvironmentService.acquireWhenReady()` 的 `EnvironmentLease.environment.process` 执行 `Test-Command`；`process` 缺失、`acquireWhenReady` 抛错或环境不可用时 BLOCKED 并写明原因，测试覆盖这些分支。
- 覆盖率：按包 `bun test --coverage`；desktop 分别记录 Bun/Vitest 报告，不合并；检查行覆盖 + 每个新分支有测试/断言。
- Token 比：output tokens / (declared edge cases * 40)；<0.5 时 warning + 一次重试；不做硬失败。

### R11 — 兼容、最终门禁与安装检查

- 旧 spec 回归文件绿：`specRun.test.ts`、`specGoalGuard.test.ts`、`specGuard.test.ts`、`enterSpecModeTool.test.ts`、`exitSpecModeTool.test.ts`、`injection/specModeInjection.test.ts`、`specOps.test.ts`。
- `ledger-v1` fixture `test/features/spec/ledgerV1Fixture.test.ts` 覆盖 scope/worker/evidence/recovery；`specs/_fixtures/ledger-v1/` 与 `ledger-v1-bad/` 覆盖正常/畸形。
- 仓库硬门禁：`bun scripts/checks/anti-shell.mjs --changed origin/main`、`bun run test:coverage`、`bun run check:lint`（含 no-comments）、`bun run typecheck`、`check:deep-imports`、`check:boundaries`、`check:prompt-ownership`；`packages/agent-core-v2` comment-free。
- TUI/desktop 构建 + `install-local.mjs --plan`；T2.12 `install_pending`；T2.11 `kimi spec-install-check` 校验 `install-result.json`、SHA、版本、桌面 exe 存在；桌面启动用截图作为手动证据。
- 不升级版本号。

## Non-goals

- 不做运行期 per-task 延期 UI。
- 不重写旧 spec 的审批/verifier 行为。
- 不追求 branch coverage 数值；不引入覆盖率合并工具。
- 不改发布流程、不 bump 版本。

## Acceptance

单一完成门：

- T0.1–T2.12 完成；`ledger` 无 todo 且 excluded ⊆ `APPROVED_EXCLUSIONS`；桌面 test/typecheck/lint/coverage 与独立数据流审查通过。
- 旧 spec 回归文件与 `ledgerV1Fixture.test.ts` 绿；`ledger-v1` fixture 覆盖 scope/worker/evidence/recovery。
- TUI/desktop 构建产物与 `install-local.mjs --plan` 验证通过；T2.12 block/安装后，T2.11 在重启的 `kimi` 里跑 `spec-install-check`，`install-result.json` 的 SHA/版本/桌面 exe 通过；桌面启动截图作为手动证据。
- 独立 verifier 逐 R/T 有证据；所有“全绿”结论附命令与 exit code。
