# 用户的终端

TUI 跑在用户自己的终端里。用户退出之后，终端要回到正常模式；命令输出里的控制序列不能把用户的终端切到别的屏幕。只在 TUI 上跑。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `windows-console-input-is-restored-after-exit` | 在 Windows 做完一轮对话后用 `/exit` 退出，外层终端输入模式恢复且离开备用屏 | #6424 | 契约。造景：在 ConPTY 中由同一 PowerShell 进程在启动前、退出后读控制台模式 |
| `mouse-scrolls-the-conversation-and-approves` | 等审批时，用户用滚轮往上翻看早先的回复，再滚回来，用鼠标点「Approve once」，命令只执行一次 | #6818 | 契约：等审批时仍能翻看对话，点击和按键批准结果一样。只在全屏模式跑，普通模式把鼠标留给终端自己 |
| `rings-when-the-user-looks-elsewhere` | 用户切到别的窗口后，回合结束或需要审批时终端响铃一次，新开的会话里也一样；用户正看着终端时不响 | #6818 | 契约：每件事只响一次。驱动像真终端一样上报焦点变化，并等光标变空心再继续。现状：普通终端只响铃，支持桌面通知的终端发 OSC 9，后者的文字由低层测试守 |
| `restores-terminal-modes-on-exit` | 用户退出后，终端回到正常模式，shell 能正常输入 | #5373 | 契约 |
| `command-output-cannot-switch-the-terminal-screen` | 命令打印切到备用屏幕的序列时，TUI 的画面不被切走，退出后终端也正常 | #5582；守 #2919、#2863（命令输出把终端切到备用屏幕，退出后切不回来） | 契约 |
| `command-cannot-write-over-the-interface` | 命令绕过输出、直接往终端写字时，字不会印到输入框里 | #7331（Windows 上命令和 TUI 共用一个控制台，停止命令时 Git Bash 的报错会印在输入框上） | 契约。macOS 和 Linux 上命令打不开终端，Windows 上命令有自己的隐藏控制台 |

`restores-terminal-modes-on-exit` 和 `command-output-cannot-switch-the-terminal-screen` 在 Windows 上由 PowerShell 启动 CLI，比较启动前和退出后的控制台输入模式。

## 不在这里

- 命令本身的输出和退出码：`shell/`。

## 红了先看

- `expectTerminalRestored` 失败：macOS 和 Linux 的报错里有退出后 `stty -a` 的结果，对比哪个模式没恢复（回显、规范模式等）。Windows 的报错里有 `modes=启动前,退出后`，两个数应相同。
