# SuperAgent 协调模式 — Design

## 结论

把 SuperAgent 模式做成**作用在主会话上的一个预设切换**，与 Tower 同构：进入时注册协调工具、收窄会话工具面、装上模式专属执行守卫、注入提醒、发布状态；退出时逐项还原。operator 的请求通过一个新的**显式派单**引擎入口直接变成工单，不经过 Gate 与研判。执行侧（worker 会话、worktree、汇报链路）一行不改。

这与 DSH 的做法一致：根 agent 叫 `lead`，"lead 只协调"靠给它一个只有委派 + 对人交互工具的 preset，子级用独立 preset（[Subagents](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/subagent)）；harness 提供的是委派能力与组装机制，不是内核开关。

## 协调者拓扑（需要选择）

**A. Lead 只管本窗口（本 spec 的默认）**

- 模式内的主智能体只处理 operator 在窗口里发起的显式派单。
- 远端来源（inbox / GitHub / 飞书）的候选仍由 `superagent-router-*` 会话研判。
- 引擎不需要改造 `SuperAgentSessionHost`；两个协调者作用域不重叠，不会重复研判。

**B. 单一协调者**

- 模式开启时，引擎的 `ensureRouter` / `submit` / `notify` 指向模式所在的会话，`superagent-router-*` 退役。
- 所有来源的候选都进入窗口，由主智能体研判。
- 代价：`SuperAgentSessionHost` 需要一个"模式会话"实现；远端候选会与 operator 的对话流混在同一个会话里；模式退出时必须把 router 交还给独立会话，否则无人研判。

## 架构

```
主会话（模式开启）
  └─ AgentSuperAgentModeService（Agent scope）
       ├─ enter/exit：守卫 → 注册协调工具 → 会话工具允许清单 → 执行守卫 → 提醒 → 状态帧
       └─ 协调工具：SuperAgentDispatch / SuperAgentRead / SuperAgentAnswer
                    SuperAgentStopTicket / SuperAgentModeExit
                    + AskUserQuestion / NotifyUser（保留）

SuperAgentService（App scope，不变）
  └─ SuperAgentEngine（单写者）
       ├─ dispatch()  ← 新增：显式工单，不建 evaluation
       ├─ intake()    ← 不变：三个事件源
       └─ superagent-router-* ← 不变（拓扑 A）

superagent-worker-<ticket>（不变）：worker profile + 独立 worktree
```

## 具体改动

### 1. 引擎：显式派单入口

`packages/agent-core-v2/src/features/superAgent/engine/engine.ts`

新增 `dispatch(input)`，复用 `acceptUnlocked`（`:1268`）已经验证过的建单路径：构造 `Mandate`（`strength: 'explicit'`、`basis: { via: 'addressed', addressed: 'direct', sender }`）、`Ticket`、一个 `pending` assignment 与 `launchEffect`，提交 `ticket.accepted` 事件（不带 `evaluationId`）。不创建 `Evaluation`，不写 `assess` effect，不触碰任何 source cursor。

`engine/runtime.ts` 与 `execution/superAgentService.ts` 透传 `dispatch()`；`ISuperAgentService` 增加该方法。

`configSection.ts` 增加 `SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID = 'operator'`（与现有 `inbox` / `github` / `feishu` 常量并列）。每次派单使用独立线程键 `operator:<actorId>:<id>`，避免同线程的活跃工单把新请求吸收成 follow-up。

mandate basis 新增 `via: 'operator'`（`core/model.ts`、`core/policy.ts`、`engine/support.ts`、`store/state.ts` 四处枚举同步），`revalidate()` 对该种类直接放行：operator 的授权来自键盘前的人，不来自 `policy.sources`，因此既保持"恢复前重新校验"的引擎不变量，又不把 operator 写进策略（否则 `empty_allowlist` 的 setup 语义会被永久满足）。

结果契约：

```ts
type SuperAgentDispatchResult =
  | { readonly status: 'dispatched'; readonly ticketId: string; readonly stage: TicketStage }
  | { readonly status: 'refused'; readonly reason: 'paused' | 'not_started' | 'invalid' };
```

### 2. 模式服务

`packages/agent-core-v2/src/features/superAgent/mode/`

- `superAgentModeOps.ts`：`superAgentModeKey = defineState('superagentMode', () => false)`；`SuperAgentModeEnter` / `SuperAgentModeExit` 事件（与 `towerOps.ts` 同构）。
- `superAgentModeService.ts`：`IAgentSuperAgentModeService`，Agent scope，`enter()` / `exit(reason)` / `isActive`。守卫顺序与返回原因：`not-main-agent`、`experiment-off`、`feature-not-assembled`、`tools-disabled`、`mode-conflict`、`runtime-unavailable`。
- `superAgentModeInjection.ts` + `superagent-mode-{full,sparse,exit}-reminder.md`：照 `towerModeInjection.ts` 的形状注册一个 reminder 变体，退出时发一次 exit 提醒。
- 进入时 `toolRegistry.register(tool, …)` 注册协调工具并记下 `ToolRegistration`；退出时逐个 `dispose()`（`towerService.ts:949` 的形状）。
- 进入时发布 `AgentStatusUpdated({ agentId, superagentMode: true })`，退出时发 `false`。

模式只对 `agentId === MAIN_AGENT_ID` 生效；router / worker 会话不受影响。

### 3. 只能协调：披露 + 执行两侧

**披露侧（新增会话允许清单）**

`packages/agent-core-v2/src/agent/toolPolicy/evaluate.ts` 的 `ToolPolicyLayers` 增加 `sessionAllowedTools?: readonly string[]`，语义与现有 `sessionDisabledTools` 对称：非空时，不在清单里的工具一律不活跃。`toolPolicyService.ts` 的 `isToolActive` 与 `isToolActiveForDisclosure` 都读这一层，`getPolicyFingerprint()` 把它算进指纹，保证请求侧的工具快照会失效重算。

会话允许清单由 `ISessionToolPolicy` 持久化（`setSessionAllowedTools` / `allowedTools()`），模式退出时清空。

**执行侧（模式专属守卫）**

模式服务在 `IAgentToolExecutorService` 上注册一个 `registerToolCallGuard(({ name, source }) => string | undefined)`：清单外的工具返回拒绝原因。理由是双保险——即便某个后注册的动态工具（MCP、延迟披露）没被清单覆盖，执行仍然被拒。

拒绝原因是协议数据，不做本地化，形状固定：`Tool "<name>" is not available in SuperAgent mode; only coordination tools are allowed. Ask the person to exit SuperAgent mode to run it.`

**允许清单内容**

`SuperAgentDispatch`、`SuperAgentRead`、`SuperAgentAnswer`、`SuperAgentStopTicket`、`SuperAgentModeExit`、`AskUserQuestion`、`NotifyUser`。

### 4. 协调工具

`packages/agent-core-v2/src/features/superAgent/tools/`

| 工具 | 输入 | 行为 |
| --- | --- | --- |
| `SuperAgentDispatch`（新） | `{ title, scope, instruction }` | 调 `service.dispatch()`，返回 `ticketId` 与阶段 |
| `SuperAgentRead`（已有） | `{ ticketId? }` | `when` 扩展为 router ∪ worker ∪ 模式激活 |
| `SuperAgentAnswer`（新） | `{ ticketId, answer }` | `service.answerAttention()` |
| `SuperAgentStopTicket`（新） | `{ ticketId, reason? }` | `service.stopTicket()`——**人的权威**，不是 router 的 `stopTicketFromRouter` |
| `SuperAgentModeExit`（新） | `{}` | 退出模式 |

worker 专属的 `SuperAgentReport` / `SuperAgentReply` / `SuperAgentHandback` 的 `when` 不变；router 专属的 `SuperAgentRoute` / `SuperAgentStop` 的 `when` 不变。

新工具在 `superAgentFeature.ts` 里以 `when: modeActive` 贡献，`modeActive` 读 agent state；router / worker 的贡献条件保持原样。

### 5. 客户端表面

- `packages/kap-server`：模式设置路由（与会话作用域一致），返回引擎的权威值；agent 状态帧带 `superagentMode`。
- `packages/node-sdk`：`session.setSuperAgentMode(enabled)`；`status.superagentMode`。
- `apps/kimi-code`：`/superagent mode on|off|status`，实现照 `apps/kimi-code/src/tui/commands/tower.ts`——设置后回读 `getStatus()`，引擎报告值与期望不一致时报错并采用引擎值；文案走 `apps/kimi-code/src/i18n/locales/{en,zh}.ts`。

## 契约

- 模式进入结果是判别联合：`{ entered: true } | { entered: false, reason: SuperAgentModeRefusal }`。
- 派单结果见上；`invalid` 必须在任何状态提交之前返回。
- 显式派单不写 `Evaluation`，不读 `policy.sources`，不受 `acceptMode` 影响；paused 时返回 `paused`。
- 模式不改变策略版本与归属；`resetPolicy()` / `PATCH /policy` 的语义不变。

## 约束

- `packages/agent-core-v2` 是无注释区；`check:no-comments` 是独立门禁。
- 代码比较的字符串（模式名、工具名、拒绝原因码）是协议数据，不本地化。
- `packages/agent-core-v2/src/**/*.md` 下的提示词文本是行为，改一句就是行为变更。
- 不改版本号；本 fork 跟随上游版本。
- 一次只跑一个测试套件；跨包改动按包边界验证。

## 被否决的方案

1. **把 operator 消息走 `intake()` + router 研判。** 用户消息会在同一会话里出现两次（原始输入 + 引擎提交的候选渲染）；operator 会受 allowlist 与 Gate 约束，而键盘前的人本就是授权人；lead 还要回答自己触发的 evaluation。否决。
2. **只做执行守卫，不收窄披露。** 模型仍然看到 Bash / Write / Edit，会反复尝试再被拒，浪费轮次且体验差。否决。
3. **只收窄披露，不做执行守卫。** 动态注册的工具（MCP、延迟披露）可能绕过披露层，约束不成立。否决。
4. **直接改默认主 agent。** 用户明确否决：这是新增模式。
5. **模式接管所有来源的 router（拓扑 B）。** 需要改造 `SuperAgentSessionHost`，远端候选与 operator 对话流混杂，退出时还要交还 router。保留为选项，不作为默认。
