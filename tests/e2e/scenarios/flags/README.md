# 启动参数

用户在 shell 里给 `kimi` 的参数，在打开的会话里真的生效：`-m` 选的模型答复每一条消息，重新打开会话后还是它；`--agent-file` 给的 agent 从第一条消息起就在答；`--yolo` 让常规命令直接跑、危险操作照样问；`--plan` 让第一条消息就在计划模式里。只在 TUI 上跑：只有 TUI 是用户从 shell 带着参数启动的，`kimi web`、Desktop、`kimi acp` 不接受这些参数。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `model-flag-picks-the-model` | `kimi -m <别名>` 打开的会话每次请求都用这个模型，`kimi --continue` 重新打开后还是它 | #6012 | 契约：请求里的模型名。造景：第二个模型的别名和名字取成一样，驱动按它认状态栏 |
| `agent-file-flag-answers-as-that-agent` | `kimi --agent-file <文件>` 打开的会话每次请求都带这个文件里的指令、只给它允许的工具，`kimi --continue` 重新打开后还是它 | #3857 | 契约：请求里的系统提示词和工具。造景：agent 文件的内容 |
| `yolo-flag-asks-only-for-risky-actions` | `kimi --yolo` 打开的会话不问常规命令、照样问 `rm -rf`；拒绝之后目录还在 | #6012 | 契约：Ask When Needed 的分界（常规命令不问、危险命令问）。造景：两条命令和文件名 |
| `plan-flag-starts-in-plan-mode` | `kimi --plan` 打开的会话，第一次请求的提醒里就有 `Plan mode is active` | #6012 | 契约：提醒里的计划模式 |

## 不在这里

- 参数解析：`-y`、`--yolo` 和隐藏别名都解析成 yolo，`--yolo`、`--plan` 和 `-p` 一起用时报错，和 `--continue`、`--session` 一起用时放行：`apps/kimi-code/test/cli/options.test.ts`。
- `--agent <名字>`：和 `--agent-file` 走同一处绑定，按名字选和名字写错时的报错在 `packages/node-sdk/test/startup-agent.test.ts`。
- `--auto`：和 `--yolo` 走同一处新建会话的参数（`kimi-tui.ts` 的 `createSessionOptions`），这里只放 `--yolo` 一条代表。恢复会话时（`--continue`）给 `--auto`、`--yolo`、`--plan`：`apps/kimi-code/test/tui/kimi-tui-startup.test.ts`。
- 会话进行中切换权限模式和计划模式：`approval/permission-mode-changes-what-asks`、`cache/plan-mode-keeps-the-prefix`。

## 红了先看

- 几条一起红，并且都像「参数没生效」：先查驱动有没有把 `args` 传给第一次启动（`surfaces/tui.ts` 的 `startTui`）。
- 只有 `model-flag-picks-the-model` 在启动时超时：状态栏显示的模型名变了，驱动按 `-m` 的值认状态栏。
