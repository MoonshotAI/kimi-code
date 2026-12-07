# 子 agent

模型派出的子 agent 在后台各干各的，需要审批时照样问用户，干完了把结果交回父 agent，并且一个子 agent 的结果不会混进另一个的通知里。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `background-agents-run-side-by-side-and-report-back` | 两个后台子 agent 并行；一个等审批时另一个照常跑完；各自完成时父 agent 收到一条只属于它的 `task.completed` 通知 | #5623，迁自旧 Desktop journey | 契约：审批前不写文件；每条通知只含自己那个任务。通知的 XML 形状是发给模型的文字，改了要同步。ACP 排除是协议如此：编辑器看不到 agent 自己开的回合，送达由 `turn/background-task-reply-reaches-acp-editor` 守 |

## 不在这里

- 子 agent 的超时配置：`config/subagent-runs-with-its-timeout-turned-off`。
- 子 agent 的请求能否延续自己的缓存前缀：`cache/subagent-requests-extend-each-other`。
- 后台子 agent 的通知不挤掉上一回合的回复：`turn/background-subagent-notification-keeps-the-earlier-reply`。
- 重启时还有后台任务在跑：`conversation/reopening-with-an-unfinished-background-task-waits-for-the-user`。

## 红了先看

- 卡在 `model.hold(...).reached()`：子 agent 的请求没发出来，或者被串行化了，先看子 agent 的调度。
- 通知内容断言失败：先看两条通知是不是合并了或者串了。
