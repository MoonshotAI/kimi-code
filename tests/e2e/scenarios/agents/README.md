# 子 agent

模型派出的子 agent 在后台各干各的，需要审批时照样问用户，干完了把结果交回父 agent，并且一个子 agent 的结果不会混进另一个的通知里。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `extra-agent-directory-selects-the-helper` | 额外目录中的助手优先于同名个人助手，读取文件后将结果交还主模型。移除目录并重开，新会话改用个人助手 | #1735 · [自定义 Agent](../../../../docs/zh/customization/agents.md) | 契约：核对主模型可选类型、实际子 agent 的指令和工具、父模型收到的结果。造景：两份同名定义分别只允许 Read 和 Glob，首轮回复中的码头号取自文件 |
| `background-agents-run-side-by-side-and-report-back` | 两个后台子 agent 并行；一个等审批时另一个照常跑完，审批上写明是哪个子 agent 在问；各自完成时父 agent 收到一条只属于它的 `task.completed` 通知 | #5623，迁自旧 Desktop journey | 契约：审批前不写文件；每条通知只含自己那个任务。通知的 XML 形状是发给模型的文字，改了要同步。ACP 排除是协议如此：编辑器看不到 agent 自己开的回合，送达由 `turn/background-task-reply-reaches-acp-editor` 守 |
| `background-agent-conversations-open-from-the-dock-and-after-restart` | 两个后台子 agent 在输入框上方的后台 agent 列表里各自显示状态：都在跑时两条都是 `running`，先完成的那个变成 `Done`、另一个仍在跑；从列表打开先完成的那个，详情面板里只有它自己的回复；重启后从对话里的子 agent 卡片还能打开另一个的对话，会话照常继续 | #5079，迁自旧 Desktop 用例 `agents-subagents` | 契约：每个子 agent 的状态各自对，打开的对话只有这个子 agent 的回复，不混进另一个子 agent 或父 agent 的。现状：重启后列表里没有已经结束的子 agent（`expectSubagents([])`），原因和任务列表一样：Desktop、Web 重启后只拿到还在跑的任务；产品改成保留已结束的之后，这一步改成查 `done`。只在 Desktop、Web：TUI 和 ACP 没有后台 agent 列表和子 agent 对话视图 |
| `refused-subagent-tells-the-model-why` | 模型服务或网关拒绝子 agent 的请求时，主模型收到能读的原因 | 守 #6752、#6760 | 契约：工具结果里有报错原文或状态，没有 `[object Object]` |
| `editor-stops-parallel-agents` | 编辑器一次停止两个并行的前台子任务，两条模型请求都中止，后续提问不带入未完成的结果 | #6448 中 ACP 的 `session/cancel` 对照 | 契约要求核对取消回执和两个实际请求。仅 ACP 有编辑器的取消回执，不涉及后台任务或 Swarm |
| `swarm-card-shows-each-member-while-it-runs` | 开着 Swarm 模式时模型调 `AgentSwarm` 派出两个成员，对话里的 Swarm 卡片在 Swarm 结束之前就逐个列出成员和状态：两个都在跑时两行都是 `Running`、计数 `0 / 2`；先完成的那个变成 `Finished`、计数 `1 / 2`，另一个仍在跑；全部结束后主 agent 收到两个成员各自的报告 | #4922 | 契约：成员行和计数在 Swarm 结束前就随服务端推来的任务事件变化，不是等工具结束后从结果文字回填（#4922 的回归就是一直显示「Waiting for subagents…」和 `0 / 2`）。只在 Desktop、Web：它们的 Swarm 卡片靠服务端推送的任务事件；TUI 的 Swarm 进度网格不走这条推送，驱动也还不读它，ACP 没有打开 Swarm 模式的请求 |
| `terminal-swarm-reports-every-member-back` | 在终端里还没发第一条消息就用 `/swarm on` 打开 Swarm 模式，随后模型按条目派出两个成员，对话里出现 Agent Swarm 进度，全部结束后主 agent 收到两个成员各自的报告并作答 | #6603 | 契约：`/swarm on` 之后 `AgentSwarm` 真的派出成员，而不是报模式关着；两份报告都进了汇总前的那次请求。现状：默认权限下 `/swarm on` 会先问要不要换权限，驱动选保持不变。成员在动画网格里显示，逐个状态由 `apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts` 守 |

## 不在这里

- 子 agent 的超时配置：`config/subagent-runs-with-its-timeout-turned-off`。
- 子 agent 的请求能否延续自己的缓存前缀：`cache/subagent-requests-extend-each-other`。
- 后台子 agent 的通知不挤掉上一回合的回复：`turn/background-subagent-notification-keeps-the-earlier-reply`。
- 重启时还有后台任务在跑：`conversation/reopening-with-an-unfinished-background-task-waits-for-the-user`。
- 子 agent 的请求走自己的通道、后台子 agent 的任务帧和完成通知：`tests/scenarios/conversation.test.ts`。同一个文件的 `points each background subagent completion notice at a file with that subagent's own report and gives each subagent only its own prompt` 查两个后台子 agent 各自的完成通知指向的输出文件里是它自己的报告，每个子 agent 收到的用户消息只有自己的委派提示词。
- 审批标明来源的细节：Desktop 和 Web 的卡片在 `apps/desktop/tests/renderer/chat-dock-approval.test.ts`，TUI 的名字清理和退路在 `apps/kimi-code/test/tui/reverse-rpc/approval.test.ts`，ACP 并行子 agent 和重新载入会话在 `packages/acp-server/test/e2e-turn.test.ts`。

## 红了先看

- 卡在 `model.hold(...).reached()`：子 agent 的请求没发出来，或者被串行化了，先看子 agent 的调度。
- 通知内容断言失败：先看两条通知是不是合并了或者串了。
