# 待办清单

agent 用 TodoList 记下的待办清单，用户在每个面上看到的就是 agent 最新记下的那一份：回合进行中跟着更新，跨回合、重启之后还在，撤销一个回合会退回这个回合之前的清单，新会话里没有旧会话的清单。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `todo-list-follows-the-agent-across-turns-and-sessions` | 回合进行中（模型还没回下一步时）就看到 agent 刚记下的清单，同一回合里更新后看到新的，下一轮全部完成后看到全部完成；每次更新后模型下一次请求里的工具结果和界面上的清单一致；新建会话后没有清单 | #6091 | 契约：三个节点上界面的清单（标题、顺序、状态）、对应请求里的 `[状态] 标题`、新会话没有清单。现状：Desktop 和 Web 只核对已完成个数和标题（状态图标对辅助技术隐藏，已登记）；TUI 全屏模式要按 ctrl+o 才看得到各项。造景：三项标题和状态 |
| `todo-list-follows-restart-and-undo` | 重启之后清单还是重启前最后那一份；用户撤销一个回合后，清单退回这个回合之前的样子，重新发出后又跟着新回合更新 | #6091 | 契约：重启后、撤销后、重发后的清单，撤销后输入框里是被撤销的那句话。现状：ACP 排除，因为 ACP 没有撤销；重新打开会话后的 `plan` 由 `packages/acp-server/test/protocol-conformance.test.ts` 守着。造景：两份清单，重发时模型给出同样的完成清单 |

## 不在这里

- TodoList 工具本身（参数校验、结果文字、会话里存下的清单、提醒模型更新清单）：`packages/agent-core-v2/test/features/todo/` 下的 `tools/todo-list.test.ts`、`todoListReminder.test.ts`，以及 `packages/agent-core-v2/test/integration/conversation/todo-list.test.ts`。
- TUI 待办卡片的排版和超过三项时的折叠：`apps/kimi-code/test/tui/components/messages/tool-renderers/todo.test.ts`。
- Desktop、Web 待办列表里每一项各自的状态图标（待做、进行中、完成）：`apps/desktop/tests/renderer/features/todoCard.test.ts`。这些图标对辅助技术隐藏，`expectTodos` 在这两个面上只能核对已完成的个数。
