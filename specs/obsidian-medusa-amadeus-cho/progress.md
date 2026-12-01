# SuperAgent 协调模式 — Progress

## Phase 1 — 引擎显式派单（完成）

改动：

- `features/superAgent/configSection.ts`：`SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID`、`SUPERAGENT_OPERATOR_ACTOR_ID`。
- `features/superAgent/engine/ports.ts`：`SuperAgentDispatchInput`、`SuperAgentDispatchRequest`、`SuperAgentDispatchResult`。
- `features/superAgent/engine/engine.ts`：`dispatch()` / `dispatchUnlocked()`，复用 `acceptUnlocked`；不建 evaluation，不读 policy，不受 `acceptMode` 与 allowlist 约束。
- `features/superAgent/engine/runtime.ts`、`execution/superAgentService.ts`：透传 `dispatch()`；service 注入 operator actor。
- `core/model.ts`、`core/policy.ts`、`engine/support.ts`、`store/state.ts`：mandate basis 新增 `via: 'operator'`。
- 新测试 `test/features/superAgent/engine/dispatch.test.ts`（6 例）。

相对 spec 的两处收紧（spec 已同步）：

1. **每次派单使用独立线程键** `operator:<actorId>:<id>`。spec 初稿的"同窗口共用线程键"会让 `acceptUnlocked` 把第二次派单投递进已有工单，与"恰好新建一张工单"的验收冲突。
2. **新增 `via: 'operator'`**。launch 前的 `revalidate()` 要求发送者在策略 allowlist 中；给 basis 增加 operator 种类并让 `revalidate` 直接放行，既保持"恢复前重新校验"的引擎不变量，又不把 operator 写进 `policy.sources`（否则 `empty_allowlist` 的 setup 语义会被永久满足）。

## Phase 2 — 工具策略会话允许清单（完成）

- `agent/toolPolicy/evaluate.ts`：`ToolPolicyLayers` 增加 `sessionAllowedTools`。
- `agent/toolPolicy/toolPolicyService.ts`：`isToolActive` / `isToolActiveForDisclosure` / `isToolActiveForProfile` / `isToolDenied` / `getPolicyFingerprint` 读该层；新增 `setSessionAllowedTools`。
- `session/sessionToolPolicy/*`：持久化 `allowedTools`（旧状态缺字段按空数组读）。
- 四个 `ISessionToolPolicy` 测试替身补上新方法。

## Phase 3 — 模式服务（完成）

- `mode/superAgentModeOps.ts`：`superagentMode` 状态键 + 进入/退出事件，折叠时发 `AgentStatusUpdated({ superagentMode })`。
- `mode/superAgentMode.ts`：接口与拒绝原因。
- `mode/superAgentModeService.ts`：Agent scope 服务；守卫 `not-main-agent` → `experiment-off` → `feature-not-assembled` → `tools-disabled` → `runtime-unavailable`；进入注册协调工具、装执行守卫、写会话允许清单；退出逐项还原；`onDidRestore` 重新应用。
- `mode/superAgentModeAssembled.ts`：feature 组装标记（独立模块，避免与 feature 形成导入环）。
- `mode/superAgentModeInjection.ts` + 三份提醒 md。
- `mode/superAgentModeTools.ts`：协调工具贡献表、允许清单、拒绝原因。
- `agent/usage/usageEvents.ts`：`superagentMode` 字段。
- `agent/modeMutex/*`：superagent 加入既有模式互斥。
- `test/state/builtinReplayableKeys.ts`：登记新的 replayable 状态键。

相对 spec 的两处设计变更（spec 已同步）：

1. **模式互斥交给既有 `IAgentModeMutexService`**（进入时驱逐冲突模式、被别的模式驱逐），不在模式服务里新增并行的"拒绝进入"判定——互斥只有一个所有者。
2. **`ISuperAgentService` 改为进入时惰性解析**（`instantiation.invokeFunction` + try/catch）。它是 flag 门控的 App-scope 贡献，构造期硬依赖会让任何未组装 superagent 的夹具在严格 DI 下失败。

## Phase 4 — 协调工具（完成）

新增四个工具（schema/装饰器 + 工具类 + 模型侧描述 md）：`SuperAgentDispatch`、`SuperAgentAnswer`、`SuperAgentStopTicket`（人的权威）、`SuperAgentModeExit`。`tools/index.ts` 导出；feature 以 `when: modeOnly` 贡献；模式贡献表与允许清单同步。工具输入类型改名 `SuperAgentDispatchToolInput`，避免与引擎端口重名。

## Phase 5 — 只能协调的约束（部分完成）

已验证：会话允许清单让策略层对清单外工具返回 false；模式写入的允许清单恰好是协调集合；执行守卫拒绝清单外的任何工具名（含进入后才出现的 `mcp__*`、`Agent`）；退出后全部还原。

未验证（需要完整 loop 夹具）：对"准备好的出站模型请求"断言工具名集合；在真实执行器里断言 `Bash` / `Write` 被拒且无副作用。

## Phase 6 — 客户端表面（完成）

- `packages/agent-core-v2/src/features/superAgent/index.ts` 导出模式接口。
- `packages/node-sdk`：`rpc.ts` 增加 `SetSessionSuperAgentModeRpcInput` / `SessionSuperAgentModeResult` 与抽象方法；`sdk-rpc-client-v2.ts` 通过 agent scope 实现 `setSuperAgentMode`（返回引擎的权威结果，不抛新错误码），`getStatus` 增加 `superagentMode`；`types.ts` 与 `session.ts` 同步。
- `apps/kimi-code`：`/superagent mode on|off|status`（设置后回读引擎报告值，不一致时报错），en/zh 文案与用法串同步；对应测试的用法断言已更新。

## Phase 7 — 文档、changeset 与验证

- `docs/{en,zh}/guides/superagent.md` 新增"协调模式"章节；`docs/{en,zh}/reference/slash-commands.md` 增加 `mode` 行。
- `.changeset/superagent-coordination-mode.md`（`@moonshot-ai/kimi-code`，minor）。按 gen-changesets 规范，提交前需向请求者展示文本并确认。

验证结果：

- `packages/agent-core-v2`：`test/features/superAgent` + `test/agent/toolPolicy` + `test/agent/modeMutex` → 549 pass / 0 fail；typecheck 干净。
- `packages/node-sdk`：`test/sdk-rpc-client-v2.test.ts` → 101 pass / 11 skip / 0 fail；typecheck 干净。
- `apps/kimi-code`：`test/tui/commands/superagent.test.ts` → 53 pass / 0 fail；typecheck 干净。
- `bun run check:no-comments` → OK（2584 文件）。
- `check-import-boundaries` → OK（2212 文件）。
- `check-locale-keys`、`check-t-call-coverage` → OK。
- `check-deep-imports` → 1 处违规，位于**未跟踪的既有文件** `apps/kimi-code/src/cli/sub/superagent/host.ts:156`（本次未触碰），未处理。

未做的验证：真实窗口端到端演练（进入模式 → 派单 → worker 执行 → 主 agent 无法运行 Bash → 退出恢复）。
