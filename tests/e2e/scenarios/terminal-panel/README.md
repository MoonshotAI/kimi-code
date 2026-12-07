# 终端面板

Desktop 底部的终端面板：用户在里面跑的命令在会话的工作区里执行，输出看得到；关掉还在跑程序的终端之前产品先问，选取消时程序接着跑，选结束才关掉；终端里选中的一行能引用进消息，模型收到的消息里这行在用户打的字前面，重启之后的请求里它还在历史里。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `terminal-runs-commands-in-the-workspace-and-asks-before-ending-a-program` | 终端的 shell 从会话的工作区起步（`cat notes.txt` 读到工作区里的文件）；关掉正在跑程序的终端之前产品先问，点 `Cancel` 程序还在跑、终端还开着，点 `Terminate and close` 才关掉；之后新开的是一个新 shell，没有程序在跑时直接关掉、不问 | #6091 | 契约：命令输出、关闭前询问、取消后程序还在、结束后关掉、空闲时不问。现状：只在 Desktop（TUI 本身跑在终端里，ACP 编辑器有自己的终端，Web 起不了 shell）；驱动先在设置里打开 `Terminal screen reader support`，才读得到终端屏幕上的行；命令只用 `echo`、`cat` 和 `node -e`，macOS 的 zsh、Linux 的 bash 和 Windows 的 PowerShell 都能跑。造景：工作区里的 `notes.txt`、一个一直跑着的 `node` 程序 |
| `terminal-output-quoted-into-a-message-reaches-the-model` | 用户在终端里选中一行、点 `Add to chat`，输入框里出现这段引用，接着打字发出，模型收到的消息里这一行在用户打的字前面；重启之后再发一条，模型收到的历史里仍有这一行 | #6091 | 契约：请求里引用在提示之前、重启后的请求历史里有引用。现状：只在 Desktop；输入框里的引用标签超过 12 个字符会截断成 `…`，驱动按截断后的标签核对；草稿变成会话时终端屏幕会被清空（已登记），所以发出之后不再核对终端里的这一行。造景：`echo` 打出的一行 |

## 不在这里

- 多个终端标签的切换、重启已退出的 shell、关闭询问的判断（哪些程序算在跑）、选中文字后的气泡菜单：`apps/desktop/tests/renderer/` 下的 `useNativeTerminal.test.ts`、`terminal-close-guard.test.ts`、`useTerminalSelectionQuote.test.ts`。
- 引用标签的截断：`packages/app-composer/test/features/quote/link.test.ts`。
- 主进程起 shell（默认 shell、工作目录）：`apps/desktop/tests/main/terminal/manager.test.ts`。
- 没有覆盖：每个会话各有自己的终端（新草稿不接着用上一个会话的终端，回到会话还是原来那个）。旧的 `apps/desktop/e2e/terminal-panel.spec.ts` 查过，这一批没有搬过来。
