# Spec-Goal 持久化运行、预审与独立验收 — Requirements

## Goal

Spec 模式在文档审批通过后不再结束，而是进入一个持久化的 **spec-goal** 运行：实现阶段自动跨 turn、跨会话恢复地推进，直到一个全新上下文的独立验收子代理确认 `requirements.md` 与 `tasks.md` 的全部要求都有直接证据。验收通过即结束，不设人工最终验收。审批之前，spec 与 plan 都必须先通过独立子代理的预审，避免未经核对的计划直接摆到用户面前。

## Users

- 用 spec 模式做中大型改动、希望“批准一次后自动跑到验收通过”的开发者。
- 需要审计“验收看了哪些条目、跑了哪些命令、为什么通过”的维护者。
- 希望 spec 运行与 `/goal` 完全分开、互不影响状态与显示的用户。

## Product decisions

1. 实现阶段自动续跑，不逐 turn 询问用户是否继续。
2. 最终门槛是 AI 独立验收通过，不再要求人工确认实现结果。
3. `spec-goal` 是独立状态和独立显示，不复用 `/goal` 的 state、命令或 footer 徽标。
4. 已批准的 spec 是冻结契约，实现阶段不得改写 `requirements.md` / `design.md` / `tasks.md`。
5. 验收标准必须能被独立验证；允许 `manual:`，但必须指向可检查的产物。

## Requirements

### R1 — 审批即启动，契约冻结

- `ExitSpecMode` 获得用户批准后，spec 保持 active，进入 `implementing`；不再调用 `spec.exit()`。
- 批准路径统一走 `AgentSpecService.approve()`：先校验预审结论（draft hash + ok）与任务验收结构，再确认三份文件的 revision hash 与审批展示时一致，最后派发 `SpecRunStarted`。任何一步失败都不启动运行。
- 展示审批前必须成功记录一次 revision 快照；批准时重新校验快照，失败或不一致则拒绝启动并告知原因。
- 运行开始时记录 revision key 与 sha256；`requirements.md`、`design.md`、`tasks.md` 冻结，实现阶段不可写。
- 允许写 `progress.md`；`verification.md`、`acceptance-report.md` 只由运行时写入；`spec-review.md` 只由预审写入。
- `auto` 权限模式同样自动批准并启动运行，冻结规则不变。
- 驳回 / Reject and Exit 的行为保持现状：留在 authoring 或取消；不启动运行。

### R2 — 自动续跑

- 批准后，运行时持续驱动实现，直到进入 `complete`、`blocked` 或 `cancelled`。
- 每个实现 turn 结束后，只要运行仍在 `implementing` 且没有已排队的续跑，就自动启动下一个 turn。
- 续跑提示包含：spec 目录、冻结契约提醒、上一轮验收缺失项、以及“完成后调用 `SpecSubmitForReview`”。
- 不要求用户确认继续；用户可通过 `/spec off`、取消或进程退出中断。
- 续跑不得与正在运行的 turn 或已排队的续跑重复。
- 运行期间由 `SpecRunInjection` 提供提醒；现有 `SpecModeInjection` 在 `implementing` / `verifying` 阶段必须让位，不得再注入“写三份文档 / 调用 ExitSpecMode”的 authoring 提醒。

### R3 — 提交门槛

- 新增 `SpecSubmitForReview` 工具；仅主 agent、仅在 `implementing` 阶段有效。
- 调用时必须提交一份实现方验收报告（`acceptanceReport`），逐 task 写清：做了什么、对应哪条 requirement、用什么命令/步骤验证、实际结果和证据。缺少任一 task、或只有空泛描述时，工具拒绝提交并列出缺项。
- 实现方报告是**待核查的声明**，不是验收证据；验收子代理必须独立复现每条声明。
- 调用即触发独立验收；实现 agent 不能自行标记完成。
- 验收通过：运行进入 `complete`，退出 spec 模式，返回最终摘要。
- 验收不通过：运行回到 `implementing`，把逐条缺失项返回给实现 agent；它可以继续当前 turn，turn 结束后由 R2 继续。
- 验收因基础设施失败（子代理启动失败、超时、输出不可解析）不得视为通过；有限重试后进入 `blocked`。

### R4 — 独立验收

- 验收由**全新上下文的子代理**执行，不复用实现 agent 的会话，也不复用上一轮的验收子代理。
- 验收子代理可读文件、搜索代码、运行命令；不得修改源码、测试或 spec 文档。
- 验收对象是冻结后的 `requirements.md`、`design.md`、`tasks.md`。
- 必须逐条检查每个 requirement、每个 task 的 `Acceptance:`；只有全部条目都有直接证据才通过。
- 必须逐条核对实现方 `acceptanceReport` 中的声明：能独立复现的才算数；无法复现、证据不足或与代码不符的，按未完成处理。
- 证据只能来自工具结果、命令输出（含 exit code）、文件内容或可检查的产物；实现 agent 的自述、`progress.md`、计划、承诺都不算证据。
- 验收必须检查测试是否被削弱、跳过或删除；发现则失败并指出具体位置。
- 验收必须报告未被任何 task 覆盖的 requirement；存在未覆盖项则失败。
- 验收输出结构化 verdict；格式不合法时重试一次，仍不合法则失败（fail closed）。
- 验收期间工作区的 tracked diff 不得变化；变化则本轮验收无效。
- 验收子代理不得复用实现 agent 的模型上下文；默认使用子代理模型池，允许后续配置单独模型。

### R5 — 验收标准与验收报告要求（写 spec 时就要写清楚）

- `tasks.md` 中每个 task 必须包含 `Covers:` 和 `Acceptance:`，且必须写清：
  - `Covers:` 覆盖的 requirement 编号；不覆盖任何 requirement 的基础设施任务写 `Covers: none` 并说明原因。
  - `Verify:` 怎么验（命令、步骤、文件/接口、`manual:` 的检查方式）。
  - `Pass:` 什么算通过（退出码、返回值、可观察状态、允许的误差）。
  - `Evidence:` 验收报告里必须出现的证据（命令 + 输出摘录、`file:line`、截图/产物路径）。
  - `Report:` 该 task 在 `verification.md` 中对应的报告小节要写什么。
- 允许 `manual:`，但必须给出可检查的产物路径或明确的人工检查步骤；不能只写“看起来正确”。
- `ExitSpecMode` 审批前校验每个 task 都有上述 `Covers:` + `Acceptance:` 结构；缺失或只有空泛描述时拒绝审批，并列出缺失的 task。
- 只写 “handles errors”、“works correctly” 这类不可验证的描述不算满足要求。
- 验收子代理遇到无法验证的条目不通过，并在 verdict 中指出该条与原因。
- 如果 spec 本身矛盾、缺少判据或无法验证，验收返回 `specDefect`，运行进入 `blocked`，等待用户处理。
- `requirements.md` 必须给每条 requirement 稳定编号（R1、R2…），`tasks.md` 的每个 task 必须用 `Covers:` 标明覆盖的 requirement；验收报告按编号逐条对应。

### R6 — 独立显示

- TUI 在运行期间单独显示 `spec-goal`，与 `[goal ...]` 徽标分开。
- authoring 阶段继续显示现有 `spec:<stage>`。
- 运行阶段显示 phase 与 round，例如 `spec-goal:implementing`、`spec-goal:verifying 2`、`spec-goal:blocked`。
- `/goal` 列表、`/goal` 命令、goal 徽标不受 spec-goal 影响；spec-goal 不出现在 goal 状态里。
- `/spec` 状态接口返回 run 信息；`/status` 面板显示 spec-goal 行。
- 完成或阻塞时给用户明确的最终消息/通知。

### R7 — 持久化与恢复

- 运行状态持久化：phase、specId、revision key/sha256、round、turns、最后一次 verdict、预算、blocked 原因。
- 进程重启或会话 resume 后：
  - `implementing`：自动恢复续跑。
  - `verifying`：不信任中断前的半截结果；回到 `implementing`，要求重新提交并验收。
  - `complete` / `blocked` / `cancelled`：不自动续跑。
- fork 出去的会话不得与原会话同时运行同一 spec；fork 时取消 fork 内的运行并提示。
- undo 不得留下没有 owner 的运行；撤销审批前必须先取消运行。

### R8 — 控制与边界

- `/spec off` 取消运行并退出 spec 模式；spec 文档与 `verification.md` 保留。运行处于 `blocked` 时，`/spec off` 丢弃该 blocked 运行（记录为 `cancelled`），之后可新建 spec；丢弃后不能再 resume。
- spec-goal 与 goal 互斥：
  - 进入 spec 时若有 active goal，暂停 goal（与 tower 一致）。
  - spec-goal 运行期间创建或恢复 goal 被拒绝，并提示先完成或取消 spec-goal。
- 运行期间进入 plan / tower / swarm / hello-world / superagent 被拒绝；先完成或取消 spec-goal。
- `TaskStop` 在 implementing 阶段可用；`CronCreate` / `CronDelete` 暂不开放。
- 预算：最大实现 turn 数、最大验收轮数、验收超时；`0` 表示不限。
- `maxVerificationRounds` 默认 `12`；第 12 轮仍未通过则进入 `blocked`，不再自动跑。把它设为 `0` 可取消轮数上限，由用户自行承担成本风险。
- 达到预算时进入 `blocked`，不得默认通过；说明最后一次失败原因。
- 验收连续基础设施失败达到阈值时进入 `blocked`，并说明最后一次失败原因。
- `/spec resume`：
  - 只对 `blocked` 的 spec-goal 有效；`complete` 或 `cancelled` 一律拒绝。
  - 重新进入同一个 spec 的 spec 模式，phase 回到 `implementing`；保留 round/turns/preflight，清空 `blockedReason` 和连续 verifier 错误计数。
  - 因预算 blocked：只有把对应上限调大（或设为 `0`）后才允许 resume，否则拒绝并说明当前值还差多少。
  - 因冻结文档被改写 blocked：只有三份文件恢复到批准的 revision hash 后才允许 resume。
  - 因 `specDefect` blocked：拒绝 resume，要求取消并新建 spec。因 `impossible` blocked：允许 resume（外部条件可能已变化）。
  - resume 不重新预审、不重新审批；它是对已批准契约的显式续跑，用户必须手动触发。

### R9 — 审计产物（验收报告要写细）

- 每轮验收写入 `verification.md`，由运行时生成，至少包含：
  - 元数据：spec id、revision sha256、轮次、验收子代理 id/模型、时间。
  - requirement 覆盖表：每条 requirement 的编号、原文摘要、覆盖它的 task、结论、证据。
  - task 验收表：每个 task 的编号、`Verify:`、`Pass:`、实际结果、证据、结论。
  - 命令表：完整命令、工作目录、exit code、输出摘录。
  - 实现方 `acceptanceReport` 原文，标记为“声明，未独立验证”。
  - 测试削弱检查：删除了什么、跳过了什么、断言是否被放宽。
  - 设计与实现偏差、无法验证项、未覆盖项。
  - 总体 verdict 与逐条缺失原因。
- `verification.md` 同时以 blob 快照保存，key 类似 `spec/<id>/verify/v<N>.md`。
- 实现 agent 不能修改 `verification.md`。
- 最终摘要引用该报告；用户可事后检查“为什么通过”。

### R10 — 兼容与门禁

- authoring 阶段行为保持不变；`ExitSpecMode` 的 review/options 形状保持兼容。
- REST/WS/状态事件新增字段可选，旧客户端可忽略。
- 双语文档、i18n、单测、类型检查、lint、no-comments、prompt-ownership 门禁全部通过。
- 不修改上游版本与发布流程。

### R11 — 计划/规格预审（先审后出）

- `ExitSpecMode` 在向用户展示审批之前，必须由独立子代理预审 spec；`ExitPlanMode` 在展示计划审批之前，必须用同一套机制预审 plan。
- 预审要检查：目标与用户请求是否一致、是否夹带未请求的需求、范围和边界、requirement 覆盖、task 的可验证性、设计具体性、依赖顺序、风险与未知项。
- 预审必须核对草稿中关于现有代码、接口、测试的断言；无法在仓库中验证的假设是 blocking finding，不能靠“应该没问题”带过。
- 草稿必须写出调查依据：涉及现有代码的地方给出文件/符号/当前行为；没有调查依据就下结论的，视为“脑子一热”，预审直接 blocking。
- 预审输出 `blocking` / `suggestion` 两类 findings。存在 `blocking` 时，不得展示用户审批，也不得在 `auto` 模式下自动批准；findings 返回给 agent 修订后重新预审。
- 预审通过后，用户审批界面附带预审摘要；用户仍可驳回。`auto` 模式也必须先通过预审才能自动批准。
- 预审结果绑定 draft hash（spec 的三份文档 / plan 的正文）；任何修改都会让旧预审失效，必须重审。
- 预审子代理必须是全新上下文、只读；启动失败、超时或输出不可解析时 fail closed，不得跳过预审直接批准。
- spec 的预审结论以 durable event（`SpecPreflightReviewed`）记录，报告文件（`spec-review.md`）写入 spec 目录供审计；文件不能单独解锁审批。
- plan 的预审报告随审批展示，不落仓库。
- 预审只审“计划/规格是否值得批准”，不替代实现后的独立验收（R4）。

## Non-goals

- 人工最终验收。
- 同一 spec 的并行多 agent 实现。
- 保证 AI 验收绝对正确；只保证独立性、证据标准和 fail-closed。
- 修改已批准的 spec；需要改时取消并新建 spec。
- 多 session 并发运行同一 spec。
- 自动提交、开 PR 或合并。
- 改变 `/goal` 的语义、状态或显示。

## Acceptance

- 假 loop + 假验收服务：approve → implementing → 验收失败 → 带缺失项续跑 → 验收通过 → complete；全程无需用户确认。
- 真实子代理验收路径：在一个小 spec 上完整跑通，`verification.md` 含逐 requirement/task 证据、命令与 exit code、实现方声明对照。
- 提交时缺少某个 task 的 `acceptanceReport` 条目会被拒绝；`tasks.md` 缺少 `Verify/Pass/Evidence/Report` 的 task 会在 `ExitSpecMode` 被拒绝审批。
- 重启/恢复：implementing 自动续跑；verifying 中断后重新提交并验收；不重复已完成工作。
- 验收超时、崩溃、输出乱码均不会进入 complete；重试后进入 blocked。
- 默认第 12 轮验收仍未通过 → blocked；`maxVerificationRounds = 0` 时不因轮数停止。
- `/spec resume`：预算 blocked 在调大上限后恢复并继续；上限未变、文档被改、`specDefect`、`complete`、`cancelled` 均拒绝；round/turns 保留；恢复后自动续跑。
- 冻结文档在实现阶段被工具或 Bash 改写后，下一轮验收前 hash 校验失败并 blocked。
- TUI 只显示 `spec-goal`；`/goal` 命令和徽标不受影响。
- 预审拦截：spec/plan 有 blocking finding 时不出现用户审批；修订后重审通过才出现；auto 模式同样不能绕过。
- 预审 hash 绑定：审批前修改 spec/plan 会使预审失效并触发重审。
- 现有 spec authoring / ExitSpecMode 测试不回归。