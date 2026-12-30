# 出错与重试

模型服务出错时，回合要么自动重试并完成，要么明确失败、让用户看到原因；失败之后还能接着用，重启之后失败状态也不丢。重试时模型收到的请求和第一次一样，失败的问题在之后的请求里不会重复出现。Kimi Code 自己的服务（kimi web）停掉时，发送明确失败、文字留在输入框里，服务回来后页面自己连回去。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `reconnect-keeps-the-draft-and-reads-the-current-file` | Desktop 和 Web 断线后保留未发送草稿。外部修改同名文件之一，恢复后手动提交，模型读到新内容，批准前不落盘。重启后核对两次读取、一次编辑和两份文件 | #6424 | 契约。造景：独立服务在同一端口重启，窗口始终打开。断线期间的修改来自用户 |
| `reopened-retry-keeps-only-the-successful-answer` | 流中断后自动重试成功，重开会话并追问，界面和模型历史都只留成功答复，原问题和追问各一份 | 延伸 #5460 的流式重试 | 先在界面确认半截草稿出现，再断流。主动停止时保留半截的行为由 turn 单独验证。ACP 缺少已传文本的重置信号。 |
| `retryable-error-retries-and-completes` | 503 这类暂时性错误自动重试，第二次请求和第一次一样，回合完成 | #5373 | 契约：503 会重试。造景：`retryAfterSeconds: 1` 只为快 |
| `short-network-loss-does-not-end-the-task` | 任务做到一半断网，网络回来后自己接着做完，已经执行过的命令不再执行 | 修 bug：2.6.0（#4630）起断网几秒就让任务失败 | 契约：命令只留下一行输出，恢复后只请求一次。造景：假服务真的停止监听，再在同一端口回来，产品收到的是真实的「连接被拒绝」。Desktop 排除是驱动的限制，对话页和 Web 是同一份 |
| `stop-while-waiting-for-the-network` | 断网时界面写明正在第几次重试，用户能停下，网络回来后下一条消息正常 | 同上 | 契约：停下之后不再替用户重发。Desktop 排除是驱动的限制，对话页和 Web 是同一份 |
| `model-address-that-never-answered-fails-at-once` | 地址从来没通过时立即失败并写明连不上哪里，不让填错地址的人干等；地址通了之后下一条消息正常 | 守 #4630 的本意 | 契约：不重试。提示的措辞是现状，改了就同步改 |
| `rejected-key-fails-without-retrying` | key 被拒（401）时立即失败，不重试 | #5623，迁自旧 Desktop journey | 契约：只发一次请求 |
| `empty-replies-are-retried` | 模型回了空内容、只有思考，或思考时用完了输出额度，产品各自动重问一次，最后给出答复；重启后历史里没有这些半截内容 | 延伸 #5373 的自动重试 | 契约：重问带着同一个问题，没有正文的回复不进历史。造景：三种空回复排在同一回合 |
| `output-cut-near-the-window-compacts-and-answers` | 上下文快满时模型还没写出正文就用完额度，产品先压缩再回答，不停在失败上 | 修 bug #6707 | 契约：压缩一次，原问题保留一次。造景：模型报告的用量离窗口上限 100 个 token |
| `failed-compaction-keeps-the-conversation` | 对话太长要压缩，压缩又因余额用完失败：写明原因，原来的对话还在；再问一句时压缩成功，两个问题都交给模型 | #5478（压缩失败要显示在对话里）。以前只有重试后成功的场景 | 契约：失败不重试，没得到回答的问题不丢。造景：上一条回复报告用了 18 万 token。报得太小，产品会以为窗口只有那么大，压缩后留不下原来的问题 |
| `reply-cut-by-the-output-limit-leaves-a-usable-conversation` | 工具调用写到一半被输出上限截断后，半截参数不执行、磁盘上没有半截文件，模型得知参数不完整，重新调用并完成；重启后继续对话，请求仍被服务接受。Kimi 和 Anthropic 各一遍 | 延伸 #5288 的坏参数历史 | 契约：第二次写之前文件不存在，每个请求都被接受。造景：参数停在 JSON 字符串中间 |
| `image-the-service-refuses-is-left-out-of-later-requests` | 模型服务一直拒绝某张图片时，产品去掉图片后回答，后面几问和重启之后也不再卡住 | #4863 | 契约：每个问题都得到回答，原问题还在。造景：假服务只要看到图片就拒绝，错误是产品能认出的图片解码失败 |
| `gateway-error-page-shows-its-status` | 中间的网关返回 HTML 错误页时，界面写明状态，不贴网页源码；下一条消息正常。Kimi、Anthropic 和 Google 各一遍 | 守 #6760 | 契约：看得到 `403 Forbidden`，不重试。选 403 是因为 5xx 会重试，跑得久 |
| `rate-limit-waits-as-long-as-the-service-asks` | 服务限流并说明等多久，产品等够时间再问一次，然后回答。Kimi、Anthropic 和 Google 各一遍，Google 的等待时间写在错误正文里 | 守 #1796 | 契约：两次请求至少隔开服务要求的时间。造景：等两秒，比默认的首次退避长 |
| `used-up-quota-fails-at-once` | 余额用完时立即失败并写明原因，不重试；充值后下一条消息正常 | 守 #1860 | 契约：只发一次请求 |
| `reply-broken-off-midway-is-asked-again` | 回复写到一半，服务报过载、连接断开或流直接结束，产品各重问一次；半截内容不留在界面和历史里，重启后也没有。三种协议各一遍 | 延伸 #5460、#3734 | 契约：重试带着同一个问题，历史只留完整答复。ACP 单独一条：协议收不回已经发出的文字，编辑器要到重新打开会话才只剩完整答复 |
| `reply-broken-off-in-a-tool-call-runs-the-tool-once` | 要求执行命令的回复中途断开，重试后命令只执行一次；参数没写完的命令不执行。三种协议各一遍 | 延伸 #5460 | 契约：看磁盘上的文件，追加的内容只有一行。Google 的参数总是整段到达，没有写到一半的情况 |
| `blocked-content-says-so-and-lets-the-conversation-go-on` | 内容被服务拦下时回合失败、写明原因、不重试，下一条消息正常 | 守 #3101、#456 | 契约：只发一次请求。ACP 把 Claude 和 Gemini 的拦截报成停止原因 `refusal`，不是错误，所以单独一条。Gemini 直接拦下提问的那种（`promptFeedback`）产品现在会反复重试，没有收进来 |
| `conversation-too-long-for-the-model-is-compacted` | 服务说对话太长时，产品压缩一次再回答原来的问题。四种协议各用一句真实报错 | 守 #207、#213 | 契约：压缩一次，原问题保留一次 |
| `gateway-failures-are-asked-again` | 网关超时、在成功的响应里返回错误、流到一半报错，产品各重问一次，最后只留完整答复 | 延伸 #6760 的网关错误 | 契约：历史里没有半截内容。ACP 单独一条，不查界面上的半截文字 |
| `fatal-error-fails-the-turn-visibly` | 400 让回合失败、界面上看得到原因；下一条消息带着上一句一起发出 | #5373 | 契约：下一次请求的用户消息是失败的那句加新的一句 |
| `cut-reply-fails-after-retrying` | 回复每次都被截断就判失败；下一条消息里原问题只出现一次 | #5623 | 契约：原问题只出现一次。造景：`max_attempts_per_step: 2` 只为缩短场景 |
| `retry-leaves-only-the-final-reply` | 回复流到一半被截断、重试成功后，界面上只留重试后的回复 | 修 bug #5460（TUI 留下了半截回复） | 契约：截断的那段消失。ACP 排除是现状（Product gap）：编辑器把两段收成一条消息，负责人定了 ACP 怎么区分之后，去掉 `except` |
| `retry-progress-is-reported` | ACP 编辑器能看到「第几次重试、状态码」的进度通知 | 修 bug #5417（ACP 不报重试进度） | 契约：通知里有次数和状态码。通知原文是现状，改措辞时同步改 |
| `failed-turn-stays-failed-after-restart` | 重启后，失败的回合仍显示为失败，不会被当成成功或者消失 | 修 bug #5617（恢复会话后看不出之前的回合怎么结束） | 契约。ACP 排除是协议如此：`session/load` 的回放里没有「回合失败」这种消息 |
| `continue-finishes-a-failed-turn` | 在失败的回合上点 Continue，产品接着做，不发一条新的用户消息 | #5373 | 契约：不出现 `Continue` 这条用户消息。提醒原文是提示词，改提示词时同步改这里。只在 Desktop、Web 跑是现状：TUI 和 ACP 没有 Continue |
| `continue-a-failed-turn-after-restart` | 重启之后，失败的回合仍然可以 Continue | #5423，迁自 P0 journey | 同上 |
| `message-sent-while-kimi-web-is-stopped-goes-out-once-it-is-back` | kimi web 停着时发送：提示「Cannot connect」，消息不显示成已发出，文字回到输入框，模型什么也没收到；在同一端口重新启动后，开着的页面不刷新就自己连回去，再发一次只发出一次；重启后模型收到的历史里这句也只有一次 | #5981，迁自旧 Desktop journey `lifecycle-connection`（#5079 带进仓库） | 契约：失败的那次不进历史。只在 Web 跑是产品如此：只有 kimi web 的服务是用户能单独停、起的进程，Desktop 的服务在应用里面 |

## 不在这里

- 哪些状态码重试、退避多久、最多试几次：引擎的单元测试（`packages/agent-core-v2/test/agent/stepRetry/`）。E2E 的用例限时 120 秒，而默认重试最多约 128 秒，所以这里每个场景只造一两次可重试的失败。
- 错误文案的分类（例如超限、限流）：`tests/e2e/AGENTS.md` 要求场景里的错误消息用中性文字，避免改变产品的分类。
- 发送失败提示的详情（操作名、会话 ID、连接状态、失败阶段）：`apps/desktop/tests/renderer/client/warnings-store.test.ts`。「Copy diagnostics」复制出的文字要读剪贴板，E2E 读不到。
- 页面在服务停着时刷新，启动画面上的「Connecting…」和「(retry N)」：组件测试 `apps/desktop/tests/renderer/features/globalLoading.test.ts` 和启动流程的单元测试 `apps/desktop/tests/renderer/client/workspace-boot.test.ts`。刷新时 kimi web 停着，浏览器连页面都打不开，E2E 走不到这个画面。
- Desktop 菜单里的「Retry Connection」：主进程单元测试 `apps/desktop/tests/main/shell/menu.test.ts`。它是 Electron 原生菜单，E2E 点不到。

## 红了先看

- `requests.map((r) => r.state)` 不对：先看错误分类或重试策略有没有改。从「失败」变成「重试」或者反过来，都是行为变化，PR 里要写明。
- 失败的问题在下一次请求里出现两次：这是要防的回归，不要放宽断言。
- `startServer()` 报「the open page did not reconnect」：页面的实时连接按 1、2、4、8、16、30 秒退避重连，先看重连的退避有没有改；服务停得越久，等得越久。
