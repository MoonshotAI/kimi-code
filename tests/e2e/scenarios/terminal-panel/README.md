# 终端面板

Desktop 底部的终端面板：用户在里面跑的命令在会话的工作区里执行，输出看得到；每个会话有自己的终端，新草稿另起一个 shell，回到会话还是它原来的终端；关掉还在跑程序的终端之前产品先问，选取消时程序接着跑，选结束才关掉；终端里选中的一行能引用进消息，模型收到的消息里这行在用户打的字前面，重启之后的请求里它还在历史里。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `terminal-runs-commands-in-the-workspace-and-asks-before-ending-a-program` | 终端的 shell 从会话的工作区起步（`cat notes.txt` 读到工作区里的文件）；关掉正在跑程序的终端之前产品先问，点 `Cancel` 程序还在跑、终端还开着，点 `Terminate and close` 才关掉；之后新开的是一个新 shell，没有程序在跑时直接关掉、不问 | #6091 | 契约：命令输出、关闭前询问、取消后程序还在、结束后关掉、空闲时不问。现状：只在 Desktop（TUI 本身跑在终端里，ACP 编辑器有自己的终端，Web 起不了 shell）；驱动先在设置里打开 `Terminal screen reader support`，才读得到终端屏幕上的行；命令只用 `echo`、`cat` 和 `node -e`，macOS 的 zsh、Linux 的 bash 和 Windows 的 PowerShell 都能跑。造景：工作区里的 `notes.txt`、一个一直跑着的 `node` 程序 |
| `terminal-output-quoted-into-a-message-reaches-the-model` | 用户在终端里选中一行、点 `Add to chat`，输入框里出现这段引用，接着打字发出，模型收到的消息里这一行在用户打的字前面；重启之后再发一条，模型收到的历史里仍有这一行 | #6091 | 契约：请求里引用在提示之前、重启后的请求历史里有引用。现状：只在 Desktop；输入框里的引用标签超过 12 个字符会截断成 `…`，驱动按截断后的标签核对；草稿变成会话时终端屏幕会被清空（已登记），所以发出之后不再核对终端里的这一行。造景：`echo` 打出的一行 |
| `terminal-stays-with-its-session-and-a-new-draft-gets-its-own` | 会话里的终端跑着程序时用户点 `New Session`，新草稿的终端是另一个 shell，有提示符、命令照常跑；回到原来的会话，终端面板还开着，仍是原来那个终端：之前的输出还在，程序还在跑（关的时候产品先问） | #6108 | 契约：新草稿不接着用别的会话的终端，回到会话看到的是它自己的终端，程序没被结束。现状：只在 Desktop；先发一条消息再开终端，避开草稿变成会话时终端屏幕被清空的已知问题；「新草稿用的是另一个 shell」靠原来的终端里程序一直在跑、没有提示符来证明：草稿要是接着用它，`runInTerminal` 等不到提示符就报错。造景：一直跑着的 `node` 程序、`echo` 打出的两行 |

## 不在这里

- 多个终端标签的切换、重启已退出的 shell、关闭询问的判断（哪些程序算在跑）、选中文字后的气泡菜单：`apps/desktop/tests/renderer/` 下的 `useNativeTerminal.test.ts`、`terminal-close-guard.test.ts`、`useTerminalSelectionQuote.test.ts`。
- 引用标签的截断：`apps/desktop/packages/app-composer/test/features/quote/link.test.ts`。
- 主进程起 shell（默认 shell、工作目录）：`apps/desktop/tests/main/terminal/manager.test.ts`。
- 草稿里开的终端在第一条消息发出后跟着进入新会话、还是同一个 shell，以及每个会话的终端各放一组、切换会话时整组换掉：`apps/desktop/tests/renderer/useNativeTerminal.test.ts` 的 `migrates draft terminals into the first created session`、`keeps separate buckets per session and swaps them on switchSession`。旧的 `terminal-quote.spec.ts` 在界面上查过 shell 的进程号不变；新 E2E 读不到进程号，这一步终端屏幕还会被清空（已登记），所以这里只从会话里开的终端查起。
