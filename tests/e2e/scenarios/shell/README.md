# 运行命令

模型要跑的命令，批准后只跑一次，拒绝了就不跑；命令打印的内容和退出码原样交给模型，界面上的命令卡片显示对的状态和输出，重启之后还在。命令可以转到后台，回合照常往下走，跑完了产品会告诉模型；停止回合不会顺手杀掉后台命令。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `editor-tasks-list-only-live-commands` | 编辑器通过 /tasks 查询两项活动命令，任务逐条结束后列表从两项变一项再变空，条目对应实际启动回执，查询不调用模型 | #6154 功能地图 A24，CLI 2.10.1 | 契约：只列出当前活动任务。现状：命令以文本返回编号、说明和状态，列表顺序不限 |
| `task-settings-control-foreground-timeout` | 默认配置下前台命令超时自动转后台，清单中的任务编号与回执一致，任务结束后只写一次文件并显示通知 | #6154 功能地图 G01/G27/L07，CLI 2.10.1 | 契约：前台超时即转后台，不再提供关闭开关 |
| `task-tools-target-the-selected-background-command` | 先拒绝再批准停止北线监视，南线继续完成并显示回复。重启后再问，模型列得出两个任务各自怎么结束的 | #6154 功能地图 L09，CLI 2.10.1 | 拒绝时任务保留。批准后核对所选任务的停止通知、另一任务的完成回复与磁盘结果。重启后任务清单还在，停掉的带着原因。[引擎回归](../../../../packages/agent-core-v2/test/integration/conversation/background-task-tools.test.ts)检查任务清单和日志归属 |
| `run-command` | 批准后命令只跑一次，输出交给模型 | #5327，第一期 | 契约：输出里的 `hi` 恰好一行（只跑一次） |
| `reject-command` | 拒绝后命令不跑，模型知道被拒 | #5327 | 契约。拒绝原文是发给模型的文字 |
| `failing-command-shows-its-output` | 失败命令打印的内容（含 stderr）在卡片上看得到，模型收到输出和退出码 | #5373 | 契约：`Command failed with exit code: 3.` 是发给模型的文字 |
| `read-workspace-and-home` | 用 Bash 能读工作区和用户主目录里的文件，路径带空格也行 | 修 bug #5387（Windows 桌面端打包 Bash 运行时） | 契约。价值主要在 Windows：守的是打包的 Bash 能用、`~` 指向用户主目录。夜跑还在一台没装 Git 的 Windows 上跑它（`desktop-windows-bash.yml`），所以工作区不是 git 仓库 |
| `command-card-survives-restart` | 重启后，成功和失败的命令卡片都在，状态和输出不变 | #5423，迁自 P0 journey | 契约 |
| `backgrounded-command-reports-back-when-it-finishes` | 用户把运行中的命令转到后台，回合照常结束；命令跑完时产品自动开一个回合告诉模型；重启后不重复通知 | #5623，迁自旧 Desktop journey | 契约：`detached_by_user: true` 和完成通知是发给模型的文字。ACP 排除是协议如此 |
| `stopping-one-background-command-keeps-the-other-failure-separate` | 同时启动两个后台命令，先停止一个再让另一个失败。界面分别保留两个结局，模型各收到一次通知，只有后者写入文件 | 延伸 #5623 的单任务停止与后台完成场景 | 用工作区文件控制失败时机。TUI 的任务列表会随结束时间重排，依照当前选中项查找。ACP 无法单独停止一个后台命令 |
| `stopping-the-turn-leaves-background-commands-running` | 停止回合时后台命令继续跑；用户单独停掉这个命令时，模型收到 `task.killed` 通知 | #5623 | 契约：停止回合不杀后台命令。ACP 排除是协议如此：编辑器只能取消整个回合 |
| `quitting-ends-the-script-a-background-command-started` | 后台命令启动的脚本还在跑时用户关掉产品，脚本随之结束；重开后会话还在，接着提问，模型照常回答 | 守 #6808。守不住 #5834（退出 Desktop 后后台命令还留着）：在 Windows 桌面端撤掉它的修复，这条仍通过，由 `config/quitting-ends-an-mcp-server-that-does-not-stop-by-itself` 守 | 契约：退出产品时，后台命令和它启动的进程一起结束。脚本把进程号写进工作区，重开后仍要等它退出。重开后才放入 `next.log`，旧脚本若还在轮询，就会留下 `processed-after-restart.txt`。PID 超时时可查逐例记录的磁盘变化。没有该文件不能证明脚本已退出。ACP 排除：后台命令在编辑器里一直是运行中的工具调用，驱动不在这种状态下关掉 `kimi acp` |
| `an-open-task-keeps-showing-its-whole-output-and-comes-back-after-restart` | 用户把运行中的命令转到后台后从任务列表点开它，详情面板先显示交接前的输出，命令跑完时不用重新打开就补全后面的输出；重启后这个标签恢复、选中，输出完整，任务列表里它是 `Done`；会话照常继续 | #5079，迁自旧 Desktop 用例 `bash-background`、`agents-tasks-todos` | 契约：打开着的面板跟得上输出，交接前后的输出都在；重启后标签和完整输出还在。现状：重启后任务列表里有这条任务，是因为它的标签开着；没开标签的已结束任务重启后不在列表里。只在 Desktop、Web |

## 不在这里

- 命令的审批：`approval/`。运行中停止命令：`turn/stop-running-command`。
- 命令输出里的终端控制序列：`terminal/`。
- 任务列表里两个任务各自的状态、只停掉点了停止的那个、运行数跟着变：`apps/desktop/tests/renderer/chat-dock-tasks.test.ts`。任务详情里复制命令、复制输出，输出到达后不再显示等待提示：`apps/desktop/tests/renderer/features/bashTaskPanel.test.ts`。
- 转后台之后原来的命令卡片：卡片只显示工具项的结果（`apps/desktop/src/renderer/core/client/conversationToTurns.ts` 的 `toolCallOf`），不接任务后来的输出。工具项的结果停在交接时、命令跑完和重启后都不变，完成通知指向的输出文件里是完整输出：`tests/scenarios/conversation.test.ts` 的 `moves a running command to the background on request, keeps its tool item at the hand-off and points the completion notice at a file with its whole output`。工具返回值的写法（只带交接前的输出、告诉模型不要等）：`packages/agent-core-v2/test/os/backends/node-local/tools/bash.test.ts` 的 `can detach a foreground command through the background service`。

## 红了先看

- 命令输出断言失败：场景里的命令都写成 `printf 'rea%s\n' dy` 这样，让要找的文字不出现在命令本身里（`tests/e2e/AGENTS.md` 的规矩）。先确认改动没有破坏这一点。
- 只在 Windows 上红：先看 Bash 运行时和路径转换。
