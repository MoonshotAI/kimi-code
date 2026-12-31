# 回合进行中

回合还在跑时用户的操作：停止、排队、插话，以及产品自己开的回合（后台任务完成后的通知）。要保证的是：停止后不该发生的不发生，排队的消息按顺序各跑一次，插话进到当前回合、不丢不重复，产品自己开的回合不挤掉之前的对话。

ACP 上编辑器在一个回合里只能发一个 `session/prompt`，所以排队的场景都排除了 ACP（协议如此）；插话走 `_session/steering`，在 ACP 上也跑。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `stop-mid-turn` | 在挂着的编辑执行之前停止回合，文件不动；下一条消息照常回答 | #5327，第一期 | 契约：文件不动 |
| `stopping-a-reply-does-not-inflate-the-context` | 对话只用了一半窗口时停下一条回复，下一条消息不会引发压缩 | 守 #6257 | 契约：没有压缩请求。造景：两份日志的字数估算比模型报告的用量大，窗口调到 10 万 |
| `stopped-reply-stays-after-restart` | 停止正在流出的回复后，已经流出的半截和「已停止」标记重启后还在，没流出的部分不出现；之后接着问，模型照常回答 | 守修 bug #5617（TUI 恢复后看不出回合被停止）；迁自旧 Desktop journey `transcript-failures` | 契约：半截回复和停止标记重启后还在。ACP 排除：`session/load` 的回放里没有停止的痕迹 |
| `stop-running-command` | 停止正在跑的命令后，它已经打印的内容留在卡片上，也交给了模型 | #5365 | 契约。被停的命令显示为 `failed` 是现状 |
| `stopping-a-command-ends-the-script-it-started` | 命令先启动了一个脚本，用户停止命令后这个脚本也结束，不再继续跑；接着提问，模型照常回答 | 守 #6808（Windows 上停掉命令后，它启动的脚本还在跑） | 契约：停止命令时，它启动的进程一起结束。造景：脚本把自己的进程号写进工作区，场景等这个进程退出；Windows 上记的是系统的进程号。命令写成 `bash watch.sh; true`，脚本不是 shell 的最后一步，shell 不会把自己换成它。ACP 排除：命令由编辑器的终端来跑和结束，它启动的进程归编辑器管；驱动里代替编辑器的终端在 Windows 上结束不了这个脚本 |
| `stop-right-after-approving` | 刚批准命令就停止，随即关掉重开：没有命令留在后台，卡片显示 `failed`，停止和重启都不自动请求模型，下一条消息照常回答 | 守 #5880 修的 bug（ACP 里命令还在启动时停止，回合先结束，编辑器一关命令就一直跑），原来只有 `expectTool` 自测碰到过 | 契约：回合结束时命令已经停下，由场景的收尾检查判断。停止后要马上重启，中间加别的步骤会给产品补杀命令的时间，就抓不到了。显示为 `failed` 是现状 |
| `stop-while-the-prompt-hook-runs-drops-the-prompt` | 发出提示后 `UserPromptSubmit` hook 还在跑时立即停止：提示被取消、不发给模型，下一条提示照常回答 | #5587（并入 #5831） | 契约：被停的提示不进任何模型请求，hook 子进程随取消结束 |
| `stop-in-hook-then-steer-and-restart` | 在 `UserPromptSubmit` hook 运行期停止并撤回首问后，下一问中途插话再重启：被撤回的提示不进任何请求，插话中断旧流，未输出的尾文在重启前后和模型历史中都不出现 | #5831（477 C09b / C11b） | 契约：撤回回合复用编号、插话只进当前回合；ACP 排除是协议不支持插话 |
| `blocked-first-prompt-allows-follow-up` | 首句被钩子拒绝后，在同一终端直接改问另一条问题 | 守 #5337 至 #6454 之间的终端回归 | 契约：显示本次拒绝原因，首句不触发模型，下一问只送达一次并显示回复。只跑 TUI，覆盖终端撤下回显后的本地提交与排队。 |
| `blocked-prompt-allows-compact-and-stays-out-of-requests` | 一轮正常对话后提示被 `UserPromptSubmit` hook 拦截：手动压缩不报忙，被拦的提示和拦截原因都不进压缩请求和下一问，下一问正常回答 | #5831（守 #5241 / #5518）；refact-533 改为被拦提示只记结局 | 契约：被拦提示的正文和拦截原因不进上下文，压缩只带拦截之前的对话。refact-533 过渡期被拦提示不显示用户消息，`send()` 看不到提示送达，TUI、Desktop、Web 排除；被拦提示的交互提交恢复用户消息后放开全部面 |
| `ctrl-c-clears-the-draft-before-it-stops-the-turn` | 回合进行中，输入框里有草稿时按 Ctrl+C 只清草稿，回合继续；再按一次才停止，草稿不会发给模型 | #6818 | 契约：第一次 Ctrl+C 不打断回合。只在 TUI 上跑，Ctrl+C 是终端的按键 |
| `queued-message-is-taken-back-and-edited` | 用户取回最后一条排队消息（终端按上键，桌面端和 Web 点那条消息），补几个字再排队；回合结束后按新内容只发一次，前面排队的消息不受影响。桌面端和 Web 上再试一条带图片的，图片还在 | #6818 | 契约：旧内容不发、新内容只发一次、顺序不变，图片不丢 |
| `message-typed-during-compaction-is-answered-from-the-summary` | 用户手动压缩上下文，没等压缩完就打了下一条。那条消息先排着，压缩完只发一次，模型从摘要接着答；重启后还在 | #5948、#6042 | 契约：压缩没完不发请求，压缩完按摘要发一次。界面自己排队的逻辑由各自的单测守，这里守界面、队列和压缩接在一起的那一段 |
| `queued-messages-run-in-order` | 回合中排队的两条消息，在回合结束后按顺序各作为一个新回合发出；前一个回合失败时，排队的消息照样发出 | #5373 | 契约：顺序和「各一回合」，失败不会让排队的消息停在那里 |
| `skill-picked-during-a-turn-runs-with-its-arguments` | 回合进行中用户把技能排进队列，从菜单选或手打整句命令都算，回合结束后模型收到技能正文，参数按用户打的填入 | #7227：Web 和 Desktop 忙的时候选的技能只当普通文字发出，手打命令按排队键没有反应 | 契约：忙不忙，技能都要激活。从模型收到的请求里取正文；ACP 没有队列 |
| `skill-queued-during-a-turn-comes-back-on-undo` | 从队列里跑完的技能，撤销后回到输入框，重发结果不变；菜单选的和手打命令带附件的各一次 | #7227：修之前只带一个技能的消息不能撤销重发 | 契约：队列里和对话里都看得出是技能。只在 Desktop 和 Web 跑，终端发的是整句命令 |
| `skill-queued-during-a-turn-survives-a-page-refresh` | 排队时选的技能，刷新页面后还在队列里、看得出是技能，回合结束后模型收到技能正文和参数 | #7227 | 契约：队列存在服务端，刷新不丢技能和参数。只有 Web 能在回合进行中刷新页面 |
| `command-that-cannot-be-queued-stays-in-the-input` | 回合进行中打错名字的技能命令按排队键：不进队列，字留在输入框里，界面说明没有这个技能 | #7227：以前按排队键没有任何反应，用户不知道消息没发出 | 契约：不能排队的输入要有提示，不能丢字。提示文字是界面文案，改文案时一起改 |
| `queued-message-can-steer-after-a-page-refresh` | Web 回复中排队一条消息，刷新页面再将它转为插话。原请求中止，插话生效，追问时不能再执行一遍 | 延伸 #6042 的队列恢复与 #5623 的插话 | 契约。刷新时服务进程保持运行。按消息在界面和模型历史里的出现次数检查 |
| `queued-message-is-steered-into-the-running-turn` | 把排队的消息改成插话后，它进入正在跑的回合，跟在命令结果后面 | #5623，迁自旧 Desktop journey | 契约 |
| `message-steered-while-offline-stays-in-the-input` | 回合进行中断网时插话，界面提示连不上服务，写的内容回到输入框；网络恢复后再发，模型只收到一次 | #6847，插话失败后内容丢了没有测试发现 | 契约：没发出去的内容不能丢。只在 Web 上跑：其他面和回合之间没有会断的网络 |
| `image-steered-while-offline-comes-back-to-the-input` | 回合进行中断网时插话并带一张图，文字和图片一起回到输入框；网络恢复后再发，模型收到文字和这一张图 | #6847 的审查，插话失败后只有图片丢了没有测试发现 | 契约：没发出去的附件不能丢。只在 Web 上跑：其他面和回合之间没有会断的网络 |
| `image-added-during-a-turn-reaches-the-model` | 回合进行中粘贴图片再发：回复输出时插话、命令运行时先插文字再插图、目标运行时排队，三种情况下模型都收到图片 | 守 #2593 带来的 bug：插话的图片算在当前回合名下，回合一结束就删，模型只收到「图片已省略」 | 契约：从模型收到的请求里数图片。只在 TUI 上跑；Windows 用真剪贴板，只在 GitHub 的临时机器上跑 |
| `steer-reaches-the-running-turn` | 模型输出时插话：这次请求被中止，带着插话重发；命令运行时插话：不中止，插话排在工具结果后面随下一次请求送出 | #5373 | 契约：两种时机的处理方式。插话早到、晚到两种时序都合法，剧本两种都接受 |
| `steered-message-stays-visible-while-its-prompt-hook-runs` | 配了 `UserPromptSubmit` hook 时插话：hook 没放行前，消息一直看得见，模型收不到；放行后插话进入正在跑的回合 | #7014 之后 Desktop 和 Web 上消息会从对话里消失，直到 hook 结束 | 契约。hook 等工作区里的文件，由场景决定何时放行 |
| `steered-message-refused-by-its-prompt-hook-waits-in-the-queue` | 配了 `UserPromptSubmit` hook 时插话，hook 拒绝：消息回到排队区，不打断正在输出的回复；消息不送给模型，下一问照常 | #7014 之后 hook 能拦下插话；消息在 hook 运行时留在对话里，被拒绝后要能回到排队区 | 契约。终端把被拒绝的消息留在对话里并写明原因，所以只跑 Desktop 和 Web |
| `steered-message-survives-a-page-refresh-while-its-prompt-hook-runs` | 同上，hook 没放行时刷新 Web 页面，消息仍在对话里 | #7014 之后排队列表不说明消息正在等 hook，刷新后只能回到排队区 | 契约。只有 Web 能在同一个服务进程继续生成时刷新页面 |
| `steer-twice-while-thinking` | 模型思考时连续插话两次，每条提示和最终回复都只出现一次，重启后也是 | #5423，迁自 P0 journey | 契约：恰好一次。被中止的思考不进上下文是现状 |
| `thinking-time-leaves-out-the-answer` | 思考几秒、再写更长的回答：思考时看到计时，答完和重启后显示的都只是思考用掉的时间 | #7537 之后答完时把写回答的时间也算进去，3 秒显示成 9 秒，重启后又变回来 | 契约。造景：下限是页面上已经走到的秒数，上限是从发送到看见回答开头的时间，机器慢时两边一起变长，不会误报；回答还要再写 6 秒，算进去就超过上限。TUI 用自己的时钟计时、重启后不显示，ACP 不传时间，都排除 |
| `steered-message-ends-a-wait-for-a-background-command` | 等后台命令（TaskOutput 带正数 `timeout`）时排队的消息先留在队列里；改成插话后结束等待，命令继续在后台跑，完成后再通知 | #5623 | 契约。`WaitFor` 已合并进 `TaskOutput`，默认常驻可用 |
| `waiting-for-a-background-command-returns-its-output` | 等后台命令正常跑完，模型拿到它最后打印的内容再回答，不会又汇报一遍 | 延伸 #5623 的等待。这是最常见的等法，以前只有等到一半被打断的场景和驱动自测 | 契约：启动、等待、回答和追问各一次请求。ACP 排除：等到结束后产品另开一个回合来回答，编辑器看不到它从哪开始 |
| `steer-tip-aligns-with-composer-under-work-pills` | 底部有后台任务的工作栏时，插话流程照常；插话提示和输入框对齐 | 修 bug #5707（插话提示和输入框对不齐） | 对齐由插话前后的 `expectComposerLayout()` 检查（插话前工作栏和输入框隔 4px；插话后宽度一致、上下 8px），像素值是现状，见 [`layout/README.md`](../layout/README.md) |
| `background-subagent-notification-keeps-the-earlier-reply` | 后台子 agent 完成、产品自己开回合报告时，上一回合的回复不消失 | #5582；守 #3799、#3154（同一个问题修过两次） | 契约。ACP 排除：由下一条覆盖 |
| `background-task-reply-reaches-acp-editor` | 两次提示之间，后台任务的回复和工具卡片也送到 ACP 编辑器 | 修 bug #5447 | 契约 |
| `background-command-ending-mid-reply-keeps-the-reply-whole` | 后台命令在模型写回复的中途做完：正在写的回复仍是完整的一条，写完后模型收到通知再汇报；关掉重开后两条都在，接着问，模型看到的也是完整的回复 | #7599：同一时刻 `kimi -p` 的 stream-json 把回复断成两条；其他界面实测没有问题，原来没有测试 | 契约：回复不断开、不丢字。造景：回复停在一半，等命令写出 `built.txt` 再继续，每段间隔 0.4 秒，让完成的消息落在回复中途 |
| `background-notifications-do-not-trim-the-earlier-turn` | 21 条后台通知之后，TUI 的转录里第一回合还在 | 修 bug #5808（后台通知占了转录窗口的回合预算） | 契约。造景：21 只要超过窗口预算即可。全屏下第一回合被推出可视区，`expectTranscript` 翻页翻到欢迎框去找 |
| `steer-queue-stop-and-continue` | 关键旅程 J5 的金路径：模型输出时插话纠正，这次请求带着纠正重发；回合还在跑时排队下一句，回合结束后它单独成一回合；停下这一回合，已经输出的半截和停止标记留着，没输出的部分不出现；再发一句照常回答，请求里带着之前的对话 | 随 #6154 加入；关键旅程 J5（逃逸复盘：#4731 Web 上插话被当成排队） | 契约：插话进当前回合，排队的各成一回合，停止后没输出的部分不出现。ACP 排除：协议不支持插话和排队 |
| `esc-twice-stops-the-turn-in-the-window` | 焦点还在输入框时连按两次 Esc 停下回合，没输出的内容不再出现，下一条消息照常得到回答 | #6818 | 契约 |

## 不在这里

- 等审批时停止：`approval/stop-while-waiting-drops-the-command`。
- 停止回合时后台命令继续跑：`shell/stopping-the-turn-leaves-background-commands-running`。
- 用户在回合中途退出：`conversation/quit-during-turn-keeps-the-prompt`。

## 红了先看

- 这组场景对时序最敏感。先看是不是产品的时序有意变了（比如插话从「中止重发」改成「排到下一次」），这属于行为变化，要在 PR 里写明。
- 不要靠加等待或者放宽「恰好一次」来变绿：重复和丢失正是这组场景要防的。
