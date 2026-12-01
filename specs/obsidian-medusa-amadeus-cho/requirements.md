# SuperAgent 协调模式 — Requirements

## Goal

新增一个**会话级模式**（SuperAgent 模式）。模式开启后，当前窗口的主智能体**只能协调**：把人的请求转成工单交给 worker、跟进工单、回答工单提问、停止工单；它不再自己读代码、改文件、跑命令。模式关闭时，主智能体的行为与今天完全一致。

这是一个新增模式，不是对现有主 agent 的改造：默认模式保留全部工具与行为，SuperAgent 模式是一个显式进入、显式退出的姿态。

## Users

- 坐在窗口前的 operator：想让"自己只做决定，执行全部交给工单 + worker"，并且在同一个窗口里直接对协调者说话。
- 想看清"谁授权了什么、worker 做了什么、为什么停下"的仓库负责人：模式内每一件事都留下工单与授权记录。

## 已确认的代码事实

这些是本 spec 的出发点，来自当前代码而非文档：

- SuperAgent 运行时已存在：`SuperAgentService`（App scope）+ `SuperAgentEngine`（单写者）+ `superagent-router-*` / `superagent-worker-*` 会话（`packages/agent-core-v2/src/features/superAgent/execution/sessionHost.ts:20`）。
- `intake()` 只由三个事件源驱动：local inbox、GitHub、飞书 webhook（`packages/agent-core-v2/src/features/superAgent/sources/`，`packages/kap-server/src/routes/feishu.ts:290`）。窗口聊天不是事件源。
- 协调者预设已经存在：`ROUTER_PROFILE` 的工具面只有 `SuperAgentRoute`、`SuperAgentStop`、`SuperAgentRead`、`TaskList`、`NotifyUser`，注释写明它是"自己会话里的主 agent"（`packages/agent-core-v2/src/features/superAgent/profiles/routerProfile.ts:15`）。
- 模式机制有先例：Tower 的 `enter()`/`exit()` 做主 agent 守卫、工具注册/注销、事件与提醒（`packages/agent-core-v2/src/features/tower/towerService.ts:424`、`:949`；`injection/towerModeInjection.ts`）。
- 工具策略是四层合成：workspace / profile / global / session，并且同时作用于**披露**与**执行守卫**（`packages/agent-core-v2/src/agent/toolPolicy/toolPolicyService.ts:57`、`:107`）。

## Requirements

### R1 — 模式生命周期

- 模式只能由主 agent 进入；子 agent、worker、router 会话进入时必须被拒绝并给出原因。
- 进入前必须满足：SuperAgent 实验开关开启、feature 已组装、协调工具在当前工具策略下可用、SuperAgent 运行时可启动并能解析出工作区。任一不满足时拒绝进入并返回具体原因。
- 模式与 plan / spec / swarm / tower 这类互斥模式冲突：已有互斥模式激活时拒绝进入。
- `enter()` 幂等：重复进入不产生重复的工具注册或重复的提醒。
- `exit()` 必须把工具面、执行守卫、提醒与状态帧**完全还原**到进入前的状态；退出不停止运行时，也不影响在跑的工单与 worker。
- 引擎是唯一权威：客户端设置后必须回读引擎报告的值，引擎拒绝时以引擎为准。

### R2 — 只能协调

- 模式内，主智能体可用的工具只有协调集合：派单、读工单、回答工单提问、停止工单、退出模式，以及对人交互（`AskUserQuestion`、`NotifyUser`）。
- 约束必须同时落在两处：**披露**（模型看到的工具列表里不出现执行工具）与**执行**（即便被调用也被拒绝，且不产生任何副作用）。
- 被拒绝时返回可读的原因，说明这是 SuperAgent 模式的约束以及如何退出。
- 退出后，同一批工具调用必须不再被模式拒绝。

### R3 — 派单

- 协调者把 operator 的请求转成一张**显式工单**：mandate 强度为 `explicit`，来源是新的本地 operator 源。
- 显式派单**不经过** Gate、**不经过**模型研判、**不受** `accept_mode` 与 `superagent.allowed` 约束——键盘前的人就是授权人。
- 派单不创建 evaluation 记录。
- 输入非法（标题、范围、指令为空）时在写入任何状态之前失败。
- 运行时处于 paused 时拒绝派单并给出原因；不排队。

### R4 — 工单跟进

- 协调者能读取工单（阶段、最新汇报、待答问题、PR、结束状态）。
- 协调者能回答工单提出的待答问题（attention），并能以**人的权威**停止一张工单。
- 协调者不能代替 worker 汇报、回复或交接——这些仍然是 worker 专属能力。

### R5 — 执行不变

- 执行仍然发生在 `superagent-worker-*` 会话与各自的 git worktree 中；worker profile、工具面、汇报/回复/交接工具不变。
- 模式只改变主智能体在这个会话里的姿态，不改变工单生命周期、策略版本、事件源与 cursor。

### R6 — 可见与可控

- agent 状态帧必须暴露模式是否激活，客户端可读。
- TUI 提供 `/superagent mode on|off|status`；设置后回读引擎报告值，不一致时报错并以引擎值为准（与 `/tower` 同构）。
- 模式状态跨 reload 保持一致：重新加载会话后，模式激活则工具面与守卫仍生效。

### R7 — 远端来源不受影响

- 本地 inbox、GitHub、飞书的候选仍由 `superagent-router-*` 会话研判，allowlist、admission、`accept_mode` 对它们的行为不变。
- 模式内的协调者不接管远端来源的研判，也不因为模式开启而改变策略归属（`config@` / `api@`）。

### R8 — 验证

- 每一项要求都有可运行的验收：引擎层单测（派单、工单、守卫）、模式层单测（生命周期、还原）、披露层断言（出站请求的工具列表）、KAP/SDK/TUI 契约测试，以及一次真实窗口的端到端演练。

## Scope and exclusions

Included：`packages/agent-core-v2`（模式服务、协调工具、引擎派单入口、工具策略会话允许清单、提醒、状态帧）、`packages/kap-server`（模式设置路由与状态字段）、`packages/node-sdk`（`setSuperAgentMode` 与状态字段）、`apps/kimi-code`（`/superagent mode` 与文案）、`docs/{en,zh}` 对应章节、一个 changeset。

Excluded：

- 修改默认模式下主智能体的任何行为或工具面。
- 改变远端事件源语义、allowlist / admission / `accept_mode` 的含义、策略归属规则。
- 替换 worker 会话、worktree、汇报/回复/交接工具。
- 让窗口聊天成为事件源（不把 operator 消息写进 inbox / outbox）。
- 桌面端与 Web 面板的 UI 改动。
- 自动合并、发布、版本号变更、迁移或删除用户状态。
- 修改已发布的 `specs/superagent-mode/`。

## Open decision

协调者拓扑有两个可选形态，见 `design.md` 的"协调者拓扑"一节；本 spec 按 **Lead 只管本窗口** 编写，另一形态作为选项在审批时选择。
