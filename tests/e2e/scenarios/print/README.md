# 命令行 `kimi -p`

用户在终端里敲一行带 `kimi -p` 的命令，或者把它写进脚本：管道接进来、回答写进文件、靠退出码判断成败、用会话 ID 接着问。要保证的是：回答完整地到了该到的地方，退出码说的是实话，会话接得上，被中断或到了等待上限时不留下正在跑的命令。

场景里的 `product.typeCommand()` 在真实的终端里跑一行 bash（Windows 上是 Git Bash），`kimi` 在 PATH 上，和装好之后一样。每条命令都要用 `expectExitCode()` 看着它结束。要查有没有留下进程，先在命令还在跑时用 `expectStartedProcess()` 记下它启动的进程，结束时才会对照；没有记过的命令不查。输出接管道时，命令前加 `set -o pipefail;`，否则看到的是管道里最后一个程序的退出码。接着旧会话的命令要写 `{ continues: true }`，一行里新开几个会话就写 `{ newSessions: n }`。

参数怎么解析、`stream-json` 每一行长什么样，由 `apps/kimi-code/test/cli/` 的测试守，这里不重复。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `piped-text-in-reply-alone-out` | 中文文件用管道交给 `--stdin`，回答写进另一个文件：模型收到的一字不差，文件里只有回答，恢复会话的提示留在终端上 | 补 `kimi -p` 的用户场景，#7189 | 契约：标准输出只有回答 |
| `long-reply-reaches-a-slow-reader-whole` | 6000 行的回答交给一个很慢的程序，最后一行也到了 | 补 `kimi -p` 的用户场景，#7189 | 契约：退出前写完。造景：对方等 3 秒才开始读，管道会写满 |
| `reader-that-stops-early-still-lets-the-run-end` | 用 `head -n 1` 只看第一行，`kimi` 照常跑完、退出 0，下次能接着这条回答问 | 补 `kimi -p` 的用户场景，#7189 | 契约：退出码按任务结果定，回答存进了会话 |
| `failed-request-stops-the-script` | 模型服务拒绝请求时，`&&` 后面的命令不执行，原因显示在终端上；重跑一次成功后才执行 | 补 `kimi -p` 的用户场景，#7189 | 契约：退出码 1，输出文件是空的 |
| `edits-without-asking-but-not-what-is-denied` | 默认要审批的用户跑 `kimi -p`：改文件、跑命令都不等人，`deny` 规则禁止的命令仍然不执行 | #7129 | 契约：文件没被删，拒绝理由交给模型 |
| `script-continues-its-session-by-id` | 脚本从 JSON 输出里取会话 ID，中间另开一个会话，再用 `-S` 接回原来那个 | #7129 | 契约：接上的是指定的会话，不是最近的 |
| `session-an-older-release-wrote-goes-on-by-id` | 用已发布版本写下的会话，用 `-S` 和 ID 接着问 | 补 `kimi -p` 的用户场景，#7189 | 契约：模型看得到旧对话 |
| `goes-on-in-the-terminal-ui-and-back` | `kimi -p` 开的会话在终端界面里打开接着聊，再用 `-c -p` 接回来，两边的对话都在 | 补 `kimi -p` 的用户场景，#7189 | 契约：历史连续 |
| `ctrl-c-then-continue` | 按一次 Ctrl+C，`kimi` 和它正在跑的命令一起结束，退出码 130；`-c` 能接着问 | 补 `kimi -p` 的用户场景，#7189 | 契约：不留下命令的进程 |
| `runs-side-by-side-keep-their-own-sessions` | 同一个文件夹里同时跑三个 `kimi -p`，各答各的，都退出 0 | 补 `kimi -p` 的用户场景，#7189 | 契约：会话不串 |
| `finished-background-command-gets-its-turn` | 后台命令跑完之前 `kimi -p` 不退出，跑完后模型知道结果，第二段回答也写进文件 | 补 `kimi -p` 的用户场景，#7189 | 契约：两段回答都在文件里 |
| `background-command-ends-with-the-run` | 后台命令一直不结束时，等到 `print_wait_ceiling_s` 就退出，并把它一起停掉 | 补 `kimi -p` 的用户场景，#7189 | 契约：不留下进程。停掉命令后会多发一次没人看到的模型请求，是现状，剧本允许它有或没有 |
| `mcp-server-ends-with-the-run` | 用命令启动的 MCP 服务在 `kimi -p` 里用得上，结束后它的进程也不在了 | 补 `kimi -p` 的用户场景，#7189 | 契约：工具结果交给模型。进程不在了不能证明是 `kimi` 清理的：输入断开后 MCP 服务自己也会退 |
| `predicts-no-next-prompt` | 「预测下一句」按产品默认打开时，`kimi -p` 也不为它多发请求，`-c -p` 接着原来的前缀 | #7504 默认打开后，其他场景都关着它 | 契约：没人会输入下一句，多发就是白花钱 |
