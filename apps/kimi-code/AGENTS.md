# CLI 与 TUI

改终端界面前先读 [write-tui](../../contributing/skills/write-tui/SKILL.md)。

直接启动外部程序时，用 `resolveCommandPath` 取得工作区以外的绝对路径。Windows 会先在当前目录找裸命令名，不可信的工作区就能在用户点信任之前执行自己的程序。用户自己配置、要经过 shell 运行的命令不受这条限制，例如 `$EDITOR`。
