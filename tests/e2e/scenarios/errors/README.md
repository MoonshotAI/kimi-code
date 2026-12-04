# 出错与重试

模型服务出错时，回合要么自动重试并完成，要么明确失败、让用户看到原因；失败之后还能接着用，重启之后失败状态也不丢。重试时模型收到的请求和第一次一样，失败的问题在之后的请求里不会重复出现。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `retryable-error-retries-and-completes` | 503 这类暂时性错误自动重试，第二次请求和第一次一样，回合完成 | #5373 | 契约：503 会重试。造景：`retryAfterSeconds: 1` 只为快 |
| `rejected-key-fails-without-retrying` | key 被拒（401）时立即失败，不重试 | #5623，迁自旧 Desktop journey | 契约：只发一次请求 |
| `fatal-error-fails-the-turn-visibly` | 400 让回合失败、界面上看得到原因；下一条消息带着上一句一起发出 | #5373 | 契约：下一次请求的用户消息是失败的那句加新的一句 |
| `cut-reply-fails-after-retrying` | 回复每次都被截断就判失败；下一条消息里原问题只出现一次 | #5623 | 契约：原问题只出现一次。造景：`max_attempts_per_step: 2` 只为缩短场景 |
| `retry-leaves-only-the-final-reply` | 回复流到一半被截断、重试成功后，界面上只留重试后的回复 | 修 bug #5460（TUI 留下了半截回复） | 契约：截断的那段消失。ACP 排除是现状（Product gap）：编辑器把两段收成一条消息，负责人定了 ACP 怎么区分之后，去掉 `except` |
| `retry-progress-is-reported` | ACP 编辑器能看到「第几次重试、状态码」的进度通知 | 修 bug #5417（ACP 不报重试进度） | 契约：通知里有次数和状态码。通知原文是现状，改措辞时同步改 |
| `failed-turn-stays-failed-after-restart` | 重启后，失败的回合仍显示为失败，不会被当成成功或者消失 | 修 bug #5617（恢复会话后看不出之前的回合怎么结束） | 契约。ACP 排除是协议如此：`session/load` 的回放里没有「回合失败」这种消息 |
| `continue-finishes-a-failed-turn` | 在失败的回合上点 Continue，产品接着做，不发一条新的用户消息 | #5373 | 契约：不出现 `Continue` 这条用户消息。提醒原文是提示词，改提示词时同步改这里。只在 Desktop、Web 跑是现状：TUI 和 ACP 没有 Continue |
| `continue-a-failed-turn-after-restart` | 重启之后，失败的回合仍然可以 Continue | #5423，迁自 P0 journey | 同上 |

## 不在这里

- 哪些状态码重试、退避多久、最多试几次：引擎的单元测试（`packages/agent-core-v2/test/agent/stepRetry/`）。E2E 的用例限时 120 秒，而默认重试最多约 128 秒，所以这里每个场景只造一两次可重试的失败。
- 错误文案的分类（例如超限、限流）：`tests/e2e/AGENTS.md` 要求场景里的错误消息用中性文字，避免改变产品的分类。

## 红了先看

- `requests.map((r) => r.state)` 不对：先看错误分类或重试策略有没有改。从「失败」变成「重试」或者反过来，都是行为变化，PR 里要写明。
- 失败的问题在下一次请求里出现两次：这是要防的回归，不要放宽断言。
