# 账号

用户用 Kimi 账号登录之后，产品用账号给的模型和这次登录发的令牌跟模型服务对话：重启后不用再登录；令牌过期了自己续上，不打扰用户；退出再登录后接着原来的对话，用的是新登录的令牌。

场景用 `kimiAccount: 'only'` 起一个没有登录、也没配任何模型的新安装，登录走的是 testkit 的 Kimi 服务替身（设备授权、刷新令牌、模型目录都在本机，模型请求转给场景的假模型）。三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `signs-in-and-chats-with-the-account-model` | 新安装登录之后发消息，请求用的是账号给的模型和这次登录发的令牌；重启后不用再登录，接着聊，历史还在 | #6012 | 契约：请求里的模型名是账号目录里的那个，所有模型请求只带这次登录的令牌，整个场景只登录一次。现状：各面的登录入口不同（TUI 是 `/login`，Desktop 和 Web 是首次启动的欢迎向导，ACP 是编辑器在 `kimi acp` 回 authRequired 之后跑它给的终端登录）。造景：替身的模型名 `kimi-testkit`、昵称、验证码 `TESTKIT-N`；场景关掉了自动标题（见 `tests/e2e/support/scenario.ts` 里的 `NO_AUTO_TITLES`） |
| `refreshes-an-expired-access-token` | 账号不再接受旧令牌时，产品自己用刷新令牌换一个新令牌，把这条消息答完，不让用户重新登录 | #6012 | 契约：只登录一次、刷新一次并换到新令牌、最后一个模型请求带的是新令牌。造景：`kimi.expireAccessToken()` 让替身拒绝当前令牌 |
| `signs-out-and-back-in-and-keeps-the-conversation` | 用户退出再登录，接着原来的对话问：模型收到前面那条消息，用的是第二次登录发的令牌 | #6012 | 契约：第二个请求里有第一条用户消息；两次登录都成功；模型请求先后用的是两次登录各自的令牌，退出之后不再用旧令牌。现状：ACP 不跑，见「不在这里」第一条 |
| `reports-a-declined-sign-in-and-signs-in-on-the-next-try` | 用户在验证页上拒绝登录，产品明确说登录被取消（不是笼统的失败），不拿任何令牌去找模型；用户再登录一次就成功，接着聊 | #6012 只走了登录成功，这里补上被拒和取消；旅程 J1（`feature-map/journeys.json`） | 契约：替身记下的两次登录是「拒绝、成功」；拒绝之后没有模型请求；之后的模型请求只带第二次登录的令牌、用账号的模型。现状：各面说「取消」的文字不同（TUI 是 `✗ Login cancelled.` 加 `Error: Login cancelled: …`，Desktop 和 Web 是 `Sign-in cancelled` 并留下 `Retry`，ACP 是 `kimi acp --login` 非零退出、stderr 含 `Login cancelled`）。造景：`kimi.declineNextSignIn()` |
| `cancelled-sign-in-never-completes-later` | 用户在产品里取消登录之后，就算又在还开着的验证页上点了同意，产品也不会悄悄登录；照常用配置的模型聊，再登录一次就成功 | #6012 只走了登录成功，这里补上被拒和取消；旅程 J1（`feature-map/journeys.json`） | 契约：取消之后没有带令牌的模型请求；替身记下的两次登录是「批准但没被取走、成功」，产品没有再来取第一次的令牌（替身收尾时检查）。局限：取消要是完全没生效、旧流程还算进行中，第二次登录会把它中止；如果从用户点同意到第二次登录之间旧流程一次都没轮询（替身给的间隔是 1 秒），就查不出来。要堵住只能固定等一段时间，这里不做。现状：Web 和 ACP 不跑，原因写在 `except` 里。造景：`kimi.approveCancelledSignIn(验证码)` |
| `first-message-waits-in-the-input-while-the-user-signs-in` | 用户没登录、也没配模型时发第一条消息：产品先弹出 `Sign in required`，对话框开着时和点 `Cancel` 之后，这段文字都还在输入框里；用户登录后把它发出去，模型只收到一次 | #5161（未登录时发送，登录框出现前输入框已被清空，取消后原文找不回来）；旧 Desktop E2E 里的同类用例在 #6137 清理时没有搬过来 | 契约：要求登录时一个请求都不发；对话框开着和取消之后文字都在；登录后只发一次，用的是账号给的模型。只在 Desktop、Web 跑：TUI 没有模型时一启动就要 `/login`，`kimi acp` 在 `session/new` 就回 authRequired。造景：`kimiAccount: true` 起一个配了模型的安装，`configure()` 去掉模型和服务商再 `restart()`，得到「没登录、没模型、还没有会话」的起点（和旧用例清空 `config.toml` 再重启是同一做法）。回注：输入框在提交时就清空（`ConversationPane.vue` 的 `defer-submit-reset` 改回 `false`），Web 上报「saw the message input lose … while the product asked for a sign-in」 |
| `signed-in-session-is-named-after-its-first-turn` | 登录后的会话在第一个回合之后用账号写的标题命名；重启、再聊一回合，名字不变，也不再去要标题 | #4705 | 契约：会话列表显示账号给的标题；整个场景只要一次标题，要标题时带着第一回合的内容。现状：ACP 不跑（编辑器自己给会话起名）。这个场景在负载下抓到过 Desktop、Web 的真问题：回合结束时客户端重新拉会话行，拉回来的旧标题盖掉了途中推来的新标题，修在 `useSessionMutations.ts` 的 `scheduleSessionRowRefresh`，单测守在 `apps/desktop/tests/renderer/client/sessionRowRefresh.test.ts`。造景：`kimi.title()`，用 `config` 打开 `auto_session_title` |

## 不在这里

- ACP 上退出、再从终端登录之后，编辑器手上已有的会话回 `Model … is not configured in config.toml`，只有新建的会话认得账号：产品缺口，`signs-out-and-back-in-and-keeps-the-conversation` 对 ACP 写了 `except`，修好后去掉。
- 刷新令牌也被拒（例如账号在别处退出了）：没有场景。现状是界面上显示 `provider.api_error`，不提示用户重新登录，等产品给出结论再定契约。
- TUI 退出登录后在原会话里接着发消息：没有场景。现状是报 `Model … is not configured`，不提示用户 `/login`。
- 替身和真实客户端对得上（设备授权、拒绝、刷新、模型目录、用量、令牌校验）：`packages/agent-core-v2/test/features/kimi-services-contract.test.ts`；替身自己的令牌轮换、过期和转发模型请求：`packages/testkit/test/services.test.ts`。设备授权的轮询、过期和多进程抢锁：`packages/account/test/` 下的其他单元测试。
- 欢迎向导只在新安装上出现：没有单独的场景。Desktop 和 Web 驱动在每个场景首次启动时等到向导再跳过，重启和重载页面之后查它没有回来（`surfaces/page-driver.ts`）；`signs-in-and-chats-with-the-account-model` 在 Desktop 和 Web 上是在向导里登录、走完引导的，之后重启，向导也不能回来。这几步原来是旧 Desktop E2E 里的引导用例，#6012 把它删了；向导里的文案和截图不再查。

## 红了先看

- 登录时等不到浏览器打开验证页：TUI 和 ACP 靠驱动放在 `PATH` 里的替身 `open`、`xdg-open` 记下网址，Windows 上是 testkit 编出来的替身 `powershell.exe`，它只认 `-EncodedCommand` 里的 `Start-Process '网址'` 和 `Start-Process $env:变量名`，认不出时马上报出那条命令；Desktop 靠 Electron 预加载脚本把 `shell.openExternal` 换成写日志（`packages/testkit/src/fixtures/electron-browser-preload.ts`）；Web 读浏览器里新开的标签页。先看产品打开浏览器的方式有没有变。
- Desktop、Web 找不到登录卡片：驱动认名字以 `Sign in with Kimi` 或 `Kimi Code` 开头的卡片（`surfaces/renderer.ts`），先看欢迎向导和登录对话框的文案。
- 报 `did not finish`：这是产品自己报的登录失败（TUI 的提示，Desktop 和 Web 的 `Sign-in cancelled`、`Device code expired` 等，ACP 上 `kimi acp --login` 非零退出），只有用户在浏览器里拒绝时才该出现。没人拒绝却失败，先看产品轮询设备授权的地址和间隔有没有变。
- 报 `the sign-in with code … was approved, but the product never collected its token`：验证页被打开了，产品却没去取令牌。先看产品是不是在用户同意之前就停止了轮询。
- 只在 Windows 的 ACP 上失败，报 `did not finish`，退出码是 3221226505（0xC0000409），stderr 里先有 `Logged in to …`、后有 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`：登录其实成功了，是 `kimi acp --login` 退出时崩溃。#5446 把 `kimi acp` 本身的退出改成了 `finalizeHeadlessRun`，登录走的 `apps/kimi-code/src/cli/sub/login-flow.ts` 还直接调 `process.exit`。这是产品缺陷，不要在驱动里放宽退出码。
- 只在 Windows 上、登录过的用例收尾超时（`Tearing down "session" exceeded the test timeout`）：先看是不是有真的浏览器被打开了（例如 `msedge.exe` 的命令行里有测试目录）。浏览器会把配置建在测试目录里、用例结束后还占着这些文件，收尾删不掉测试目录；多半是产品在 Windows 上打开浏览器的方式变了，替身 `powershell.exe` 没接住。
- 只有 ACP 失败、报编辑器「从没登录」或「已经登录」：先看 `kimi acp` 在 `initialize` 里给的终端登录方式（`authMethods` 里 `type: 'terminal'` 的那项）和 `newSession` 回不回 authRequired。
