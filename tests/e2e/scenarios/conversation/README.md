# 对话的延续

一段对话在各种打断之后还能接着聊，而且模型收到的上下文是对的：重启（一次、两次、回合进行到一半）、手动压缩、撤销、用上键调回旧提示、重启时还有后台任务没跑完。重点查两件事：界面上回来的是原来的对话；下一次请求里该有的都在、不该有的不在、没有重复。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `terminal-history-sends-the-selected-prompt` | 在同一终端用上下键选回中间一条提示，仅发送选中的原文 | #6154 功能地图缺口，CLI 2.10.1 输入历史 | 契约：浏览不发送，提交保留原文。重启后的目录历史由 [TUI 启动测试](../../../../apps/kimi-code/test/tui/kimi-tui-startup.test.ts)核对。造景：三条提示只差货件号 |
| `links-in-opposite-directions-open-the-sessions-received-by-the-model` | 在两个会话之间来回粘贴链接并跳转，核对模型收到的链接、引用标识、日志和实际打开的对话，追问不串历史 | #6424 | 契约。造景：在 GitHub 临时机器使用系统剪贴板并打开会话引用开关 |
| `pasted-session-link-opens-the-referenced-conversation` | 复制真实会话 ID，粘贴对应链接后发送。核对引用的标题和日志路径，点击链接回到原会话再追问 | #6424 | 契约。造景：在隔离 CI 开启实验性引用会话。只覆盖复制 ID 和应用内跳转，不涉及系统协议注册 |
| `edited-paste-replaces-the-original-text` | 粘贴长文本，打开文本块修改首尾后发送。重开后只保留修改后的完整内容 | #6424 | 契约。造景：在隔离的 CI 机器上通过剪切和粘贴键输入测试文本 |
| `selected-reply-reaches-the-model-with-the-follow-up` | 选中回答中的一段加入输入框，模型只收到选中部分和追问。重开后历史只有一份 | #6424 | 契约。造景：对照未选中段落，核对模型输入中引用和正文顺序 |
| `chinese-prompt-and-reply` | 中文提示原样发出，中文回复完整显示、只出现一次 | #5423，迁自 P0 journey | 契约。造景：回复分两段流式输出，内容随意 |
| `markdown-reply-is-rendered` | 回复里的标题、粗体、列表、表格和代码块显示成排好版的样子，不露出 Markdown 原文 | #6154 功能地图缺口 | 契约：正文都看得到，标记符号不出现。终端保留代码围栏是现状，不检查。造景：具体文字随意。ACP 排除：智能体按原文发送，由编辑器渲染 |
| `large-html-picture-is-shown-while-the-reply-continues` | 回复里用 HTML 写的本机大图，在回复还没说完时就显示出来，说完后还在 | #7104，之前超过 10 MB 的这类图片一直不显示 | 契约。造景：图片后面补零，超过 10 MB，界面改走分段读取；模型停在图片之后，等图片显示了再继续。不量卡顿，时间随机器快慢变化；「图片内容不进 Markdown 渲染」由 `MarkdownLocalImages.test.ts` 检查。TUI 和 ACP 排除：终端不显示图片，编辑器自己渲染 |
| `multi-line-prompt-reaches-the-model-as-typed` | 多行提示（含空行、行首空格）原样发给模型，重启后下一次请求里也原样只出现一次 | #5981，迁自旧 Desktop journey `composer-writing` | 契约。造景：提示的具体行和回复内容随意；四个面各用自己的换行方式输入（见 `tests/e2e/AGENTS.md` 提示词一行），展开编辑框、Mod+Enter 这类输入框操作不在契约里 |
| `long-conversation-stays-on-screen` | 好几屏的长对话重启后接着发消息、压缩、再发消息，对话一直留在屏幕上，发出的消息一直看得到 | 守 #6696、#6698、#6719 修的 bug（压缩时历史下跳、发送时跳到旧内容、发出的消息晚出现） | 契约。画面由 Web 的画面过程检查判断，见 [`tests/e2e/README.md`](../../README.md)。造景：轮数和回复长短，前面要有没画过的长回复，重启后第一条回复要是很多短行，否则不会触发高度重估 |
| `scrolls-back-through-a-long-conversation` | 12 段长回复的对话，从最新处一路滚回第一条，每段都看得到，不会半路被甩到别处 | #6484，修在 #7021 | 契约：只跑 Web。守的是 Safari：在 `web-webkit` 上才拦得住，Chromium 上去掉修复也是绿的 |
| `pasted-log-reaches-the-model-in-full` | 用户往终端里粘贴一段报错和一段更长的日志，接着打一句问题：两次都把全文连同空行、缩进和连续空格交给模型，折叠显示的也不例外；重启后仍是全文 | #6818 | 契约：一行不少。现状：制表符展开成 4 个空格，超过 10 行会折叠显示。逐键输入由 `send()` 守，这里守粘贴 |
| `find-in-the-conversation-visits-every-match` | 用 Ctrl/Cmd+F 在长对话里查找，不分大小写，按 Enter 逐处跳过去，再按 Shift+Enter 逐处跳回来，每一处都滚进视野并标出；关掉后继续对话 | #6818 | 契约。造景：中间的长回复只要超过一屏；至少要有 3 处，只有 2 处时往前往后到的是同一处 |
| `continues-after-restart` | 重启后对话回到界面上，下一次请求带着之前的用户消息、回复和工具结果 | #5373 | 契约 |
| `tools-work-after-two-restarts` | 连续重启两次后，编辑和命令照常审批、照常执行 | #5423，迁自 P0 journey | 契约 |
| `quit-during-turn-keeps-the-prompt` | 模型回答到一半时用户退出，重开后提示还在；下一条消息里它只出现一次 | #5512 | 契约：被打断的提示只发一次 |
| `quit-while-a-command-runs-keeps-the-finished-ones` | 一条命令已经做完、另一条还在跑时用户退出：脚本跟着停下，重开后做完的那条还显示完成和输出，没做完的显示失败，两条都不会自己再跑；用户说「继续」，模型看得到做完的结果，也知道另一条没做完 | 重构兜底，之前只守了「回答到一半退出」和「空闲时退出」 | 契约。没做完的结果用什么措辞不固定，只看它标成出错。造景：`publish.sh` 记下进程号后一直循环。ACP 排除：命令由编辑器执行，编辑器一关命令先停 |
| `quit-while-subagents-run-keeps-the-finished-report` | 两个子 agent 并行，一个交了报告、另一个还在做时用户退出：重开后之前那一轮的回答和被打断的那句话都还在，不自己接着做；用户说「继续」，模型看得到之前的回答和交过的报告，也知道另一个没做完，做过的命令没有再做一遍 | 同上 | 契约。没做完的那个带不带 agent 编号，各个面现在不一样，不检查。这里不含 Swarm。造景：先等报告交完，再批准另一个的命令 |
| `quit-while-waiting-for-approval-runs-nothing` | 命令正等批准时用户退出：命令没有执行，重开后显示失败，也不留下悬着的审批；用户说「继续」后模型再提同一条命令，仍然要问，批准后只执行一次 | 同上 | 契约：没批准的命令不执行，关掉程序不算批准。TUI 排除：等批准时退出键会先回答审批 |
| `older-session-keeps-the-summary-and-new-file-result-after-restart` | 从真实 2.9.1 会话继续，自动压缩后再读文件，重启并追问，核对旧版问答、压缩输入、摘要及新工具结果 | 延伸 #6256 的旧会话与 #6310 的压缩边界 | 用模型报告的用量跨过阈值。检查触发压缩的工具之前已有的完整结果，末尾工具在摘要输入中的占位规则由引擎测试覆盖 |
| `compact-builds-the-next-turn-from-the-summary` | 手动压缩后重启，下一回合从摘要开始，不再带压缩前的回复 | #5423，迁自 P0 journey | 契约 |
| `compact-with-an-instruction-tells-the-summary-what-to-keep` | `/compact` 后面附加的要求交给写摘要的模型，不混入下一回合的提示 | 补 #5423，#5079 | 契约：压缩请求带着用户的原话。原话放在哪一段提示里不固定 |
| `summary-of-a-compacted-conversation-can-be-selected` | 点开压缩摘要，拖鼠标能选中里面的一句，重启后也能；选不中就没法复制 | 用户报告 #7678：另一个面板的全局样式和摘要面板重名，2.12.0 起摘要的文字选不中 | 契约：真的拖鼠标，再读页面选中的文字，不要改成比样式。TUI 由终端选字，ACP 由编辑器画对话 |
| `compact-during-a-reply-runs-before-the-queued-message` | 回答写到一半，用户排了一条消息，又用 `/compact` 加了一句要求。这段回答照常写完，接着压缩，摘要请求带着完整的回答和那句要求；排队的消息等压缩完才发，只发一次，模型从摘要接着答；重启后还在 | #6042，补「回答进行中」这一段 | 契约：先答完，再压缩，最后发排队的消息。现状：等待时显示的那一行字。ACP 排除：回合进行中的 `/compact` 由 `compaction-notices.test.ts` 守 |
| `compact-after-an-mcp-server-added-a-tool` | MCP 服务刚加了工具时手动压缩不失败，下一回合从摘要开始；新工具只提醒一次 | #5582；守 #4822（老会话手动压缩必然失败，摘要被丢）、#5454 | 契约：压缩成功、提醒恰好一次。和 `cache/mcp-tool-change-keeps-the-tool-list` 分工：那边查缓存前缀，这里查压缩没被取消 |
| `side-question-carries-its-image` | 附上图片再用 `/btw` 问旁路问题，旁路请求带着问题和这张图；图不进主对话 | #6847，图片丢了没有测试发现 | 契约：旁路问题的附件和文字一起发给模型。造景：1×1 的 PNG，假模型声明 `image_in`；图片写法 `data:` 或 `ms://` 都认 |
| `comment-on-a-reply-reaches-the-model` | 选中回答里的一段写评论，发出的消息里先是引用的原文，再是评论 | #6847，评论丢了没有测试发现 | 契约：引用和评论都到模型，没有别的内容 |
| `side-question-stays-out-of-the-conversation` | 用 `/btw` 问的旁路问题按到目前为止的对话回答；问题和回答不进主对话，之后的主请求里没有它们，重启后也是 | #5981，迁自旧 Desktop journey `agents-side-chat-compaction`；守侧聊内容漏进主对话和之后请求的回归 | 契约：旁路问答不进主对话和之后的主请求；旁路请求带着主对话的历史和 side-channel 提醒。ACP 排除：没有旁路问题 |
| `side-question-during-a-reply-leaves-it-running` | 回答写到一半，用户用 `/btw` 问旁路问题：不用等主回答写完就得到答案，关掉旁路后主回答接着写完；问答不进主对话，重启后也是 | #5981，补「回答进行中」这一段 | 契约：旁路问题不等、不打断进行中的回合。引擎里怎么分出旁路对话由 `btw.test.ts` 守。ACP 排除：没有旁路问题 |
| `undo-puts-the-prompt-back` | 撤销把提示退回输入框，下一次请求不带被撤销的回合 | #5530 | 契约：被撤销的回复不进下一次请求。撤销不回滚文件是现状，产品加了回滚就改。缓存断点声明的规矩见 `tests/e2e/scenarios/cache/README.md`。ACP 排除是协议如此 |
| `undo-an-earlier-prompt-withdraws-every-later-turn` | 用户在列表里选较早的一条撤回（TUI），或点那条消息下的撤回（Desktop、Web），那一条退回输入框，之后的回合全部离开对话，重发和重启后都不再出现；显示的上下文用量也回到那一条之前 | #615、#5079 | 契约：模型只收到所选提示之前的回合。ACP 排除是协议如此。缓存断点声明同 `undo-puts-the-prompt-back` |
| `undo-a-blocked-prompt-and-resubmit` | 一轮正常对话后提示被 `UserPromptSubmit` hook 拦截：显示拦截原因；撤销该被拦提示，提示退回输入框，之前的真实回合不受影响，原样重发正常完成 | #5831（守 #5241 / #5518）；refact-533 过渡期暂停 | 契约：被拦提示可以撤销，撤销不误删它之前的真实回合，拦截原因不进任何请求。refact-533 过渡期被拦提示不显示用户消息，`send()`/`undo()` 无从驱动，四个面全部排除；被拦提示的交互提交恢复用户消息后解除排除。ACP 排除是协议无撤销 |
| `recalls-earlier-prompts-after-restart` | 上键按从新到旧调回之前的提示，重启后也能 | #5530 | 契约：顺序从新到旧。只在 Desktop、Web 上跑：TUI 的历史里记着重启用的 `/exit`（现状），重启后的顺序由 [TUI 启动测试](../../../../apps/kimi-code/test/tui/kimi-tui-startup.test.ts)覆盖；ACP 的输入归编辑器 |
| `recalls-the-prompt-that-started-the-conversation` | 新对话的第一条提示也进输入历史，回复之后在空输入框里按上键能调回它 | 修 bug #5600（Desktop、Web 上新对话的第一条提示在会话建立之前发出，没有记进输入历史） | 契约。ACP 排除：输入框和输入历史归编辑器 |
| `unsent-prompt-stays-with-its-session` | 没发出去的提示留在写它的会话里：切到别的会话输入框是空的，切回来和重启后都还在，发出去只进这个会话 | #5079 | 契约。草稿用撤回造出来，不需要额外的输入动作。重启后打开的是最近活动的会话，所以先切回去再查。TUI 只有一个输入框，ACP 的输入在编辑器里 |
| `reopening-with-an-unfinished-background-task-waits-for-the-user` | 重开一个后台子 agent 还在跑的会话时，产品不自己调模型；用户再发消息时，模型只收到一次「任务已停止」的通知 | 修 bug #5583（会话关闭时后台子 agent 没停干净）；守 #4949（恢复时擅自调模型，花用户的钱）、#4836（通知重复） | 契约：用户发消息前不发请求；通知恰好一次；不出现 `[object Object]` |
| `message-over-the-size-limit-can-be-shortened-and-sent` | 粘贴的长文本超过 8 MB 时，提示说明上限，原文留在输入框；用户删短后再发，模型收到剩下的内容 | #6818 | 守住 #6582。契约：上限的数字是现状 |

## 不在这里

- 2.9.1 样本验证旧格式与压缩后的上下文。连续 25 回合、两次压缩再重启见 `tests/scenarios/session-lifecycle.test.ts`。400 回合的重开性能见 `tests/scenarios/perf/long-session.perf.ts`。
- 重启、压缩、撤销对缓存前缀的影响：`cache/`。
- 失败的回合在重启之后：`errors/`。
- 重启之后各种工具卡片的显示：`files/file-tool-cards-survive-restart`、`shell/command-card-survives-restart`。
- 用旧版本写的会话恢复：KAP 层的 `tests/scenarios/released-sessions.test.ts`（接着跑）和 `tests/scenarios/cold-recovery.test.ts`（冷恢复）。

## 红了先看

- 只在重启之后的那次请求上断言失败：多半是恢复会话时重建的历史和运行时的不一样，对比重启前后两次请求的 `texts('user')` 和 `texts('tool')`。
- 消息出现两次：先看恢复或重发时有没有把同一条消息又追加了一次，这是要防的回归，不要放宽成 `toContain`。
