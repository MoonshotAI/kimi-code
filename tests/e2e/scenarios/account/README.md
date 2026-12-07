# 账号

用户用 Kimi 账号登录之后，产品用账号给的模型和这次登录发的令牌跟模型服务对话：重启后不用再登录；令牌过期了自己续上，不打扰用户；退出再登录后接着原来的对话，用的是新登录的令牌。

场景用 `account: 'signed-out'` 起一个没有登录、也没配任何模型的新安装，登录走的是 testkit 的假 Kimi 账号服务（设备授权、刷新令牌、模型目录、模型请求都在本机）。三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `signs-in-and-chats-with-the-account-model` | 新安装登录之后发消息，请求用的是账号给的模型和这次登录发的令牌；重启后不用再登录，接着聊，历史还在 | #6012 | 契约：请求里的模型名是账号目录里的那个，所有模型请求只带这次登录的令牌，整个场景只登录一次。现状：各面的登录入口不同（TUI 是 `/login`，Desktop 和 Web 是首次启动的欢迎向导，ACP 是编辑器在 `kimi acp` 回 authRequired 之后跑它给的终端登录）。造景：假账号的模型名、昵称、设备码 `TKIT-000N` |
| `refreshes-an-expired-access-token` | 账号不再接受旧令牌时，产品自己用刷新令牌换一个新令牌，把这条消息答完，不让用户重新登录 | #6012 | 契约：只登录一次、刷新成功一次、最后一个模型请求带的是新令牌而且被接受。造景：`expireAccessToken()` 让假账号拒绝当前令牌 |
| `signs-out-and-back-in-and-keeps-the-conversation` | 用户退出再登录，接着原来的对话问：模型收到前面那条消息，用的是第二次登录发的令牌 | #6012 | 契约：第二个请求里有第一条用户消息；两次登录都成功；被接受的模型请求先后用的是两次登录各自的令牌。现状：ACP 不跑，见「不在这里」第一条 |

## 不在这里

- ACP 上退出、再从终端登录之后，编辑器手上已有的会话回 `Model … is not configured in config.toml`，只有新建的会话认得账号：产品缺口，`signs-out-and-back-in-and-keeps-the-conversation` 对 ACP 写了 `except`，修好后去掉。
- 刷新令牌也被拒（例如账号在别处退出了）：没有场景。现状是界面上显示 `provider.api_error`，不提示用户重新登录，等产品给出结论再定契约。
- TUI 退出登录后在原会话里接着发消息：没有场景。现状是报 `Model … is not configured`，不提示用户 `/login`。
- 假账号服务和真实客户端对得上（设备授权、拒绝、刷新、模型目录、令牌校验）：`packages/oauth/test/kimi-account-contract.test.ts`。设备授权的轮询、过期和多进程抢锁：`packages/oauth/test/` 下的其他单元测试。
- 欢迎向导只在新安装上出现：没有单独的场景。Desktop 和 Web 驱动在每个场景首次启动时等到向导再跳过，重启和重载页面之后查它没有回来（`surfaces/page-driver.ts`）；`signs-in-and-chats-with-the-account-model` 在 Desktop 和 Web 上是在向导里登录、走完引导的，之后重启，向导也不能回来。这几步原来是旧 Desktop E2E 里的引导用例，#6012 把它删了；向导里的文案和截图不再查。

## 红了先看

- 登录时等不到浏览器打开验证页：TUI 和 ACP 靠驱动放在 `PATH` 里的替身 `open`、`xdg-open` 记下网址；Desktop 靠 Electron 预加载脚本把 `shell.openExternal` 换成写日志（`packages/testkit/src/fixtures/electron-browser-preload.ts`）；Web 读浏览器里新开的标签页。先看产品打开浏览器的方式有没有变。
- Desktop、Web 找不到登录卡片：驱动认名字以 `Sign in with Kimi` 或 `Kimi Code` 开头的卡片（`surfaces/renderer.ts`），先看欢迎向导和登录对话框的文案。
- 报 `did not finish`：这是产品自己报的登录失败（TUI 的提示，Desktop 和 Web 的 `Sign-in cancelled`、`Device code expired` 等，ACP 上 `kimi acp --login` 非零退出），只有用户在浏览器里拒绝时才该出现。没人拒绝却失败，先看产品轮询设备授权的地址和间隔有没有变。
- 只有 ACP 失败、报编辑器「从没登录」或「已经登录」：先看 `kimi acp` 在 `initialize` 里给的终端登录方式（`authMethods` 里 `type: 'terminal'` 的那项）和 `newSession` 回不回 authRequired。
