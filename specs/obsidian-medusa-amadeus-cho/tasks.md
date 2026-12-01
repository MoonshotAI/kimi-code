# SuperAgent 协调模式 — Tasks

每个任务独立可验。先跑最窄的测试，再按包边界扩大。命令与门禁以 `DEVELOP.md` / `CONVENTIONS.md` 为准。

## Phase 1 — 引擎：显式派单

### T1.1 operator 源常量与派单结果类型

- `configSection.ts` 增加 `SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID = 'operator'`；`engine/ports.ts` 增加 `SuperAgentDispatchInput` / `SuperAgentDispatchResult`。
- Acceptance：类型通过 `agent-core-v2` typecheck；常量与 `inbox` / `github` / `feishu` 并列导出；无 I/O 依赖。

### T1.2 `engine.dispatch()`

- `engine/engine.ts` 新增 `dispatch(input)`，复用 `acceptUnlocked` 的建单与 `launchEffect`；`engine/runtime.ts` 与 `ISuperAgentService` 透传。
- Acceptance（`test/features/superAgent/engine/dispatch.test.ts`）：
  - 成功派单后 `state.tickets` 恰好多一张：`mandate.strength === 'explicit'`、`mandate.basis.via === 'operator'`、`mandate.basis.addressed === 'direct'`、`mandate.source === 'operator'`、`assignment.state === 'pending'`，且存在一个 `launch` effect。
  - `state.evaluations` 在派单前后完全相同（不建 evaluation）。
  - `acceptMode: 'off'` 与空 `policy.sources` 下派单仍然成功。
  - `title` / `scope` / `instruction` 任一为空时返回 `{ status: 'refused', reason: 'invalid' }`，且状态事件序号不变（无提交）。
  - 引擎 paused 时返回 `{ status: 'refused', reason: 'paused' }`，无新工单。
  - `drain()` 之后 `sessions.ensureWorker` 以该 `ticketId` 被调用一次，worker 会话 id 等于 `superagent-worker-<slug(ticketId)>`。

## Phase 2 — 工具策略：会话允许清单

### T2.1 合成层

- `agent/toolPolicy/evaluate.ts`：`ToolPolicyLayers` 增加 `sessionAllowedTools`；`toolPolicyService.ts` 的 `isToolActive` / `isToolActiveForDisclosure` / `getPolicyFingerprint` 读该层；`ISessionToolPolicy` 增加 `allowedTools()` / `setAllowedTools()`。
- Acceptance（`test/agent/toolPolicy/toolPolicyService.test.ts` 扩展）：
  - `sessionAllowedTools: ['A']` 时 `isToolActiveComposed` 对 `'B'` 返回 `false`；`undefined` 时行为与改动前一致。
  - `setSessionAllowedTools(['AskUserQuestion'])` 之后 `isToolActive('Bash') === false` 且 `isToolActiveForDisclosure('Bash') === false`。
  - 工具调用守卫对清单外的工具返回拒绝字符串；清单内的工具返回 `undefined`。
  - 清空清单后 `getPolicyFingerprint()` 与设置前逐字节相同。

## Phase 3 — 模式服务

### T3.1 状态、事件与生命周期

- `features/superAgent/mode/superAgentModeOps.ts`、`superAgentModeService.ts`；`superAgentFeature.ts` 以 Agent scope 贡献。
- Acceptance（`test/features/superAgent/mode/mode.test.ts`）：
  - 子 agent 作用域调用 `enter()` → `{ entered: false, reason: 'not-main-agent' }`。
  - 开关关闭 → `experiment-off`；feature 未组装 → `feature-not-assembled`；协调工具被策略禁用 → `tools-disabled`；运行时无法解析工作区 → `runtime-unavailable`。
  - plan 模式激活时 `enter()` → `{ entered: false, reason: 'mode-conflict' }`。
  - 连续两次 `enter()` 都返回 `{ entered: true }`，工具注册表 `revision` 不变（无重复注册）。

### T3.2 还原

- `exit()` 注销协调工具、清空会话允许清单、移除模式守卫、发 `SuperAgentModeExit`、发布 `superagentMode: false`。
- Acceptance：
  - 进入前后的工具列表快照逐项相等（`toolRegistry.list()` 名称集合相同）。
  - 退出后对 `Bash` 的调用不再被模式守卫拒绝。
  - 退出不改变工单数量、worker 会话与运行时 `started` 状态。

### T3.3 提醒与状态帧

- `mode/superAgentModeInjection.ts` + 三份提醒 md。
- Acceptance：
  - 进入后第一轮注入 full 变体恰好一次；没有新的用户消息时不重复注入 full。
  - 退出后注入一次 exit 变体；再次进入时重新注入 full。
  - agent 状态帧在进入后报告 `superagentMode: true`，退出后报告 `false`。

## Phase 4 — 协调工具

### T4.1 五个工具

- `tools/dispatch/`、`tools/answer/`、`tools/stopTicket/`、`tools/modeExit/`；`SuperAgentRead` 的 `when` 扩展为包含模式激活。
- Acceptance（`test/features/superAgent/mode/tools.test.ts`）：
  - 模式激活时五个工具出现在注册表；模式未激活时均不可用。
  - `SuperAgentDispatch` 返回 `ticketId` 与阶段，且引擎里恰好多一张工单。
  - `SuperAgentAnswer` 对有 pending attention 的工单返回成功且 attention 状态变为 `answered`；无 attention 时返回 `no-attention` 且状态不变。
  - `SuperAgentStopTicket` 让一张 working 工单变为 `ended.outcome === 'stopped'`。
  - `SuperAgentModeExit` 之后 `isActive === false`。
  - router 与 worker 会话的工具面快照与改动前相同。

## Phase 5 — 只能协调的端到端约束

### T5.1 披露与执行

- Acceptance（`test/features/superAgent/mode/enforcement.test.ts`）：
  - 模式激活时，出站模型请求的工具名集合**恰好等于**协调清单（对准备好的请求断言，不是对注册表）。
  - 模式激活时调用 `Bash`、`Write`、`Edit` 被拒：返回模式拒绝原因，且没有进程启动、没有文件被创建或修改。
  - 同一会话里 `AskUserQuestion`、`NotifyUser` 与五个协调工具正常执行。
  - 退出后同样的 `Write` 调用成功。

### T5.2 reload 一致性

- Acceptance：模式激活时重载会话，工具面与守卫仍然生效；模式未激活时重载不出现协调工具。

## Phase 6 — 客户端表面

### T6.1 KAP 与 SDK

- `packages/kap-server` 模式设置路由 + 状态字段；`packages/node-sdk` `setSuperAgentMode` / `status.superagentMode`。
- Acceptance（`packages/kap-server/test/superagent.test.ts` 扩展、`node-sdk` 对应套件）：
  - 设置 `enabled: true` 后响应带回引擎的权威值；引擎拒绝时响应表明未进入且不抛 5xx。
  - 状态帧字段在 enter / exit 后分别报告 `true` / `false`。
  - 实验开关关闭时路由返回既有的 `40423` 语义。

### T6.2 TUI

- `apps/kimi-code/src/tui/commands/superagent.ts` 增加 `mode on|off|status`；`i18n/locales/{en,zh}.ts` 补键。
- Acceptance（`apps/kimi-code/test/tui/commands/superagent.test.ts` 扩展）：
  - `mode on` 后回读状态，引擎报告不一致时显示错误并采用引擎值。
  - `mode status` 显示当前模式与工单计数。
  - 未知子命令显示用法，不改变任何状态。
  - `check:locale-keys` 与 `check:no-hardcoded-prose` 通过。

## Phase 7 — 文档与验证

### T7.1 文档与 changeset

- `docs/{en,zh}/guides/superagent.md`、`docs/{en,zh}/reference/slash-commands.md` 增补模式章节；写一个 changeset。
- Acceptance：两种语言的章节结构一致；slash 命令文档列出 `mode on|off|status`；changeset 列出受影响包。

### T7.2 验证

- Acceptance：
  - `packages/agent-core-v2` 的 superAgent 与 toolPolicy 相关套件全绿；`packages/kap-server`、`packages/node-sdk`、`apps/kimi-code` 对应套件全绿。
  - 四个包的 typecheck 通过；`bun run check:no-comments`、`lint:imports`、deep-imports 门禁通过。
  - 真实窗口演练：进入模式 → 提一个改动请求 → 面板出现工单、worker 在 worktree 中执行、主 agent 无法运行 Bash；退出模式 → 主 agent 恢复执行能力。
  - 已发布的 `specs/superagent-mode/` 未被修改。
