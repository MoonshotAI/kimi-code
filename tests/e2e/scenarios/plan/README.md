# 计划

计划模式里，模型把计划写进计划文件，再交给用户审阅。用户批准，模型拿到的就是这份计划，计划模式随之结束；用户带意见要求修改，模型收到原样的意见，计划模式继续生效，再审阅时看到的是改过的计划；用户拒绝并退出，回合立刻结束，不再请求模型，计划模式也结束；模型给出几个方案时，模型收到的是用户选的那一个。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `approved-plan-is-what-the-model-builds` | 批准前，审阅里看得到计划内容。批准后，模型收到 `## Approved Plan:` 和计划原文，同一次请求里带着 `Plan mode is no longer active` 的提醒；模型接着写工作区里的文件，走的是普通审批，文件落到磁盘；之后用户能重新打开计划模式，说明界面上计划模式已经关了 | #6012 | 契约：工具结果里的 `## Approved Plan:` 和计划原文、退出计划模式的提醒，都是发给模型的文字。造景：计划内容和 `greeting.txt` |
| `revised-plan-carries-the-feedback` | 用户带意见要求修改，模型收到 `User rejected the plan. Feedback:` 加意见原文。修改期间计划模式仍然生效：模型写计划文件以外的文件被拦下，工具结果是 `Plan mode is active. You may only write to the current plan file…`，工作区没有变化。再审阅时显示的是改过的计划，批准后模型收到的也是改过的那份 | #6012 | 契约：意见原文进了工具结果；计划模式下只能写计划文件。ACP 不跑：权限选项只带编号，编辑器能选 Revise 但发不了意见 |
| `rejected-plan-ends-the-turn-and-plan-mode` | 用户拒绝并退出：回合立刻结束，不再请求模型，工作区不动。下一条消息的请求里带着 `Plan rejected by user. Plan mode deactivated.`，没有计划模式的提醒；模型写文件走普通审批；用户能重新打开计划模式 | #6012 | 契约：拒绝后本回合不再请求模型，计划模式结束。现状：TUI 的计划审阅只有 Approve、Reject、Revise，没有「拒绝并退出」，它的 Reject 保留计划模式，`except` 理由以 `Product gap` 开头 |
| `chosen-approach-reaches-the-model` | 模型给出两个方案，用户选第二个，模型收到 `Selected approach: Approach B` 和 `Execute ONLY the selected approach`，没有另一个方案的名字 | #6012 | 契约：工具结果里的方案名和只执行所选方案的要求，都是发给模型的文字。造景：方案名和说明 |

## 不在这里

- 计划模式的开关、开关前后请求里的提醒：`set-plan-mode` 的自测；切换计划模式不破坏缓存前缀：`cache/plan-mode-keeps-the-prefix`。
- 工具结果的各种措辞、不带意见的修改、Esc 取消审阅、计划文件为空时的报错：引擎的单元测试（`packages/agent-core-v2/test/features/plan/`）。
- TUI 的 Reject（拒绝但留在计划模式）：只有 TUI 有，没有场景。
- 审阅还没回答时重启产品：没有场景。

## 红了先看

- 只有 TUI 的 `approvePlan()` 等不到 `Current plan · Approved`：全屏模式下这一行是原地改的，驱动看的是最新一个 `Current plan` 标题；先看标题文字有没有变（`apps/kimi-code/src/tui/components/messages/tool-call.ts`）。
- 剧本里的 `writePlan()` 报找不到 `Plan file:`：先看场景有没有先打开计划模式，再看计划模式提醒的格式有没有变（`packages/agent-core-v2/src/features/plan/injection/planModeInjection.ts`）。
- 拒绝之后请求数比预期多：先看引擎在拒绝后还停不停回合（`planService.ts` 里的 `plan-rejection-stop`），再看剧本有没有把 `exitPlanMode()` 和别的工具放在同一次回复里。
