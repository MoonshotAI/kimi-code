# 多个会话

对一个会话的操作（归档、删除、分叉、移除项目）只影响它自己，其他会话的历史和后续对话不受影响，重启之后结果仍然成立。后台会话的状态（有未读、等审批）在列表上看得到。同一个会话在两个标签页里打开时，一边的操作另一边跟得上；另一个终端里的 kimi 正在跑这个会话时，产品说清楚会话被谁占着，等它退出后重试，消息带着它写下的内容发出去。对方不退出时可以接管：直接中断对方的回复、压缩、待处理审批和后台任务并交出会话，不再有二次确认；交出之后两边的历史都完整，消息只发一次。

这组场景大多是 #5623 从旧 Desktop journey 迁来的，其中几条只有 Desktop、Web 有对应的操作；恢复归档、搜索打开和 Desktop 移除项目由 #6069 加入。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `leaving-the-session-list-shows-the-conversation-as-it-was` | 用户打开会话列表时会话标题正好到达，按 Esc 退出后，对话画面和之前逐行一样，包括上一回合的用时小结；接着能继续对话 | #6818 | 契约：退出列表不丢画面内容。造景：压住标题请求，等列表打开后再放行。只在 TUI 上跑，其他面的会话列表一直在旁边 |
| `renamed-project-keeps-its-pinned-conversations` | 项目改名并置顶后重启，按新项目名取消置顶，两个会话各自保留原来的回答 | #6154 功能地图缺口，Desktop 1.7.1 项目菜单 | 契约：项目操作不能改变会话归属或重复发送。现状：置顶状态和名称跨重启保留。造景：两条行程 |
| `terminal-renames-the-selected-session` | 终端用 /title 改名再读回，重启后按新标题打开原对话，另一会话不受影响 | #6154 功能地图缺口，CLI 2.10.1 会话标题命令 | 契约：标题、列表和实际重开的对话一致。造景：两条路线与不同回答 |
| `terminal-shows-the-same-modes-after-restart` | 重启终端后，底栏仍显示会话的权限模式、计划模式和 Swarm | #6892 弄坏产品后没有测试发现 | 契约：底栏显示的模式就是会话真正的模式。计划模式和 Swarm 不能同时开，所以分两次重启 |
| `cancelling-an-imported-session-send-restores-the-draft` | 取消向占用中的导入会话发送，草稿只回到原会话。切走再切回，释放后手动提交只发一次 | #6424 | 契约。造景：对照另一会话的空输入框和模型历史 |
| `desktop-imports-a-busy-cli-session-and-retries-once` | 从侧栏导入 CLI 会话，CLI 再次占用期间不能发送。退出后重试一次，模型收到终端新回答和唯一草稿 | #6424 | 契约。造景：CLI 先离开会话才能导入。导入后重新占用，独立会话不能串入 |
| `each-session-keeps-its-summary-and-later-replies` | 两个会话各自压缩、补充要求。重启后分别追问，模型只带本会话的摘要和后续问答 | 延伸 #5423 的手动压缩与重开 | 契约。摘要和原回答使用不同文字，核对压缩输入、界面和追问的上下文 |
| `fork-keeps-its-own-file-results-after-restart` | 分叉前后读取不同文件，重启后分别回到原会话和分叉追问 | 延伸 #5623 的分叉隔离 | 契约。读文件的卡片、结果和调用标识要与所属分支一致，共同历史只保留一次 |
| `another-tab-sends-while-the-last-reply-is-folded` | 一个标签页停在带折叠步骤的回复上，另一个标签页发下一条消息，原来的回复不会收缩或展开一下又恢复 | 守 #6700 修的 bug（发送时上一条回复的折叠区闪开） | 契约。画面由 Web 的画面过程检查判断，见 [`tests/e2e/README.md`](../../README.md)。造景：读文件的个数和回复长短。`serverMessageGapMs` 模拟慢连接，让服务端的消息一条一条到，“开始处理”和“新消息”之间的画面才一定会画出来 |
| `long-conversations-stay-on-screen-while-the-user-switches-between-them` | 两个长对话来回切换、看着长回复一段段输出、重启后接着问，对话一直留在屏幕上，位置不乱跳 | 延伸 #6696、#6698 的画面检查 | 契约。画面由 Web 的画面过程检查判断，见 [`tests/e2e/README.md`](../../README.md)。造景：章节数和输出间隔 |
| `two-tabs-take-turns-queueing-messages` | Web 两个标签页先后在对方的回复期间排队，两端记录一致，模型每次只收一条新消息 | 延伸 #6201 的双端同步 | 契约。看到流式回复再排下一条，不规定两个标签同时排队时的先后。两端重连和重试另见 `tests/scenarios/session-isolation.test.ts` 和 `tests/scenarios/two-clients.test.ts` |
| `approval-answered-in-another-tab-leaves-both-tabs-in-step` | 同一个会话在 Web 的两个标签页里打开：第一个标签页发消息、出现审批，第二个标签页打开时也看到这张审批卡，在第二个标签页批准后，第一个标签页的审批卡消失、看到命令跑完和回复；第二个标签页再发一条，第一个标签页看到这条消息和回复，模型只收到一次 | 两个客户端连着同一个会话此前只在 KAP 层有场景（`tests/scenarios/two-clients.test.ts`），页面对另一端事件的反应没有 E2E；#6201 补上旅程 J2 的「两个客户端」维度 | 契约：另一端答过的审批不能留在这一端（留着就卡住，用户无从知道已经批过）；另一端发的消息只出现一次。只在 Web 跑：只有 Web 能在一个运行中的产品上开两个标签页，Desktop 只有一个窗口，TUI 和 ACP 编辑器各自驱动自己的进程。造景：`secondClient()` 在同一个浏览器里另开标签页、打开第一个标签页当时的地址（等于用户复制地址或复制标签页）。回注：`apps/desktop/src/renderer/core/api/daemon/eventReducer.ts` 里两条移除审批的路径（`interactionEnded`、`pendingInteraction === 'none'`）都去掉，第一个标签页 `waitIdle` 报「found a pending approval」，单标签页的审批场景照样通过。在另一个标签页停止回合没收：找不到只影响跨标签页、又站得住的回注（停止标记和单标签页走同一条事件路径，KAP 层已覆盖另一端停止） |
| `session-in-use-by-a-terminal-sends-once-the-terminal-exits` | 另一个终端里的 kimi 正在跑一个会话的回合（模型回复卡住），用户这时打开 TUI（`restart()` 后进入最近的会话，也就是这个会话）发一条消息：产品不发，弹出 `Session in use`，说会话正被另一个 Kimi Code CLI 实例使用；终端那边回合结束、用户退出它之后，用户选 Retry，消息发出去，产品载入终端那边后来写下的回答，模型收到的请求里有终端的两条提问和两条回答、这条新消息只有一次，对话里也看得到终端写完的回答 | #4910（会话在另一个客户端里开着时打不开）之后的整条路：占用时不许写、对方退出后接着写、写之前载入对方的改动。根因的各个分支在 `packages/agent-core-v2/test/session/sessionActivity/sessionRunGate.test.ts`、`tests/scenarios/two-clients.test.ts` 守着，E2E 补的是两个面各自的提示和重试 | 契约：占用时不发、说清楚占用方；重试后的请求和对话都带上对方写下的内容。造景：`secondTerminal()` 起另一个 `kimi` 进程；它先聊完一轮再发第二条，卡在回复前，这时它一直持有会话锁，产品打开会话只能只读，结果是确定的（引擎在回合结束后还要再持有锁 3 秒，所以不能让产品在终端空闲时去发）。只在 TUI（窗口打开被占用会话改为只读横幅，由 `opening-an-in-use-session-hides-the-composer-and-takes-over-from-the-banner` 和 `apps/desktop/tests/renderer/chat-dock-readonly.test.ts` 覆盖）。回注：去掉 `sessionLockService.ts` 里「被占用就拒绝」那一句，TUI 报没说会话正被使用 |
| `taking-over-from-a-busy-terminal-interrupts-its-reply` | 另一个终端正在回复时，TUI 用户发消息并选 Retry → Take over：中断对方正在跑的回合（模型侧请求结算为 aborted），接管端的消息直接发出一次，接着还能聊，历史完整 | #6908 引入协商接管；release 接管改为遇忙主动打断收口、不再拒绝（原 `busy-terminal-refuses-to-hand-over-its-session`） | 契约：对方在回复时主动中止并交出会话，接管端消息只发一次。只在 TUI（窗口从只读横幅直接接管的对应路径见 `opening-an-in-use-session-hides-the-composer-and-takes-over-from-the-banner`）。回注：恢复 `busy` 拒绝或接管后不中断对方 loop，请求不会结算为 aborted 或接管端发不出去 |
| `session-taken-over-from-a-terminal-sends-the-message-once` | 对方的回复写完、会话空出来之后，用户选 Take over：等着的那条消息发出去一次，请求和对话里都有对方刚写完的回答，接着还能聊 | 同上，#6908 | 契约：接管后先载入对方写下的内容再发，消息只发一次。造景：产品先打开会话，终端再接着聊，这样产品手里的是旧内容；打开会话也会占住约 3 秒，`idleSessionsReleased()` 等它放开，终端才能接着聊。接管前不等，对方刚空闲就去接管。回注：`sessionRunGateService.ts` 不检查会话被别的进程改过，TUI 报对话里没有对方的回答（Web 接管后自己会重新载入，所以仍是绿的）；TUI 接管后重试两次，报没有收到回复 |
| `taken-over-session-stays-with-the-terminal` | 终端接管之后正在重新载入会话，这时窗口刷新、重开同一个会话：会话仍归终端，等着的消息发出去一次 | #6908 之后的修复 | 契约：接管成功后，别的窗口不能在载入的空档里占走会话。造景：终端先打开会话，窗口再接着聊，终端手里的是旧内容，接管后要关掉再打开；`SessionEnd` hook 停住关闭这一步，把空档撑开，窗口这时刷新；`sessionInUse()` 等到有客户端占着会话再放行。只在 Web 跑：只有窗口会自己重开会话，Desktop 和 Web 共用这段代码。回注：`reopenSessionById` 载入时不拿着锁，窗口占走会话，终端再次看到 Session still in use |
| `message-kept-after-cancelling-takeover-goes-out-on-the-next-one` | 用户取消占用提示后消息留在输入框，等对方写完释放后再接管，消息只发一次 | 同上，#6908；release 接管不再因忙碌拒绝，改为覆盖取消后重试（原 `message-goes-out-on-the-takeover-after-a-refused-one`） | 契约：取消不影响下一次接管；只读打开的会话接管时被关掉后能重新打开为可写，不出现 `[session.not_found]` |
| `cancelled-takeover-leaves-the-other-terminals-command-running` | 另一个终端有后台命令时，用户取消占用提示：命令继续跑，跑完由原终端报告，消息留在输入框 | 同上，#6908；release 起取消在第一段占用框完成（原取消后台任务二次确认框），仅在支持 `cancelBusySend()` 的 Web 面跑 | 契约：用户取消就不打扰对方、不发消息。回注：取消后仍发请求或停掉对方命令则红 |
| `takeover-stops-the-other-terminals-background-command-without-asking-again` | 另一个终端有后台命令时，用户选 Take over：不再弹二次确认，直接停掉命令（它等的文件出现也不再写结果），会话交出，消息发出去一次 | #6908 后续 release 拍板后台任务免二次确认直接接管（原 `confirmed-takeover-stops-the-other-terminals-command`） | 契约：`graceful` 接管也直接停后台任务并交出，原终端不再问模型、能正常退出。回注：恢复 `background_tasks` 拒绝则停在二次确认或发不出去；接管时不停且关会话时也留着，命令会写出结果 |
| `takeover-succeeds-while-a-stopped-command-is-slow-to-exit` | 同上，但命令停掉后还有一个进程迟迟不消失：接管一次，会话就交出，消息发出去一次，原来的终端不另外问模型 | #7168 的 Windows 网页作业里红过一次 | 契约：接管要求停掉的任务停了，就不能再以“还有后台任务”为由失败。造景：命令里的一个子进程离开了进程组，又不回收自己的子进程，所以这个进程组在强制结束后仍然存在。Windows 没有进程组，这个造景在那里不起作用，只当普通的接管来跑；Windows 上的原因是机器太忙，`taskkill` 超时，由 `sessionTakeoverService.test.ts` 守着 |
| `window-hands-its-session-to-a-terminal-and-takes-it-back` | 窗口里的会话有后台命令，终端直接接管走；窗口标着 Read-only、写明被 Kimi Code CLI 接管，隐藏输入框；终端写完后用户点 Take over here，直接接管回来、恢复输入框再发消息，历史按顺序带着两边的消息 | 同上，#6908；只读时隐藏输入框 | 契约：交出会话的窗口隐藏输入框不能再写，说清楚谁拿走了，点接管直接拿回无需二次确认。造景：窗口一直开着这个会话，它的后台订阅会自动重开会话，不能因此把会话占回去；窗口拉高到对话不用滚动。回注：接管后不通知原窗口，报没等到只读标记 |
| `desktop-hands-an-imported-session-to-a-terminal-and-takes-it-back` | 同上，会话先从终端导入 Desktop | 同上，#6908 | 同上。回注：接管后不通知原窗口，报没等到只读标记 |
| `opening-an-in-use-session-hides-the-composer-and-takes-over-from-the-banner` | 会话已在窗口侧边栏缓存里，终端接着回复占用它；用户在窗口里点开会话时直接看到被谁占用、隐藏输入框，点横幅上的 Take over 直接中断对方回复并接管（不弹确认框），随后发消息一次 | #7542 用户要求打开会话即同步占用、隐藏输入框、一键无弹窗接管 | 契约：每次打开会话都同步 `session_access`；占用时隐藏输入框并显示对方活跃状态，点接管直接无弹窗接管。造景：窗口先切到新会话，终端卡住回复持锁，再切回原会话。回注：`selectSession` 不刷新 `session_access` 则不显示横幅；点接管弹确认框则 `takeOverHere` 报错 |
| `taking-over-a-window-waiting-for-approval-cancels-it` | 窗口在等用户批准命令时，终端选 Take over：窗口里的审批被取消、命令不执行，窗口转为只读；终端接管成功并发出消息 | #6908 后续 release 接管在 `awaiting_interaction` 下主动收口（原 `window-waiting-for-approval-keeps-its-session`） | 契约：待审批不阻塞接管，被打断的审批不执行命令，交出会话的窗口只读。回注：恢复 `awaiting_interaction` 拒绝则终端无法接管 |
| `deleted-session-stays-gone-and-others-keep-theirs` | 删掉一个会话后，其他会话还在、能接着聊，模型收不到被删会话的内容；重启后被删的仍然不在 | #5623 | 契约：其他会话的历史不受影响 |
| `archived-session-leaves-the-list-and-others-stay` | 归档一个会话后它离开列表，当前会话照常对话；重启后仍不在列表里；从设置里恢复后它回到列表，打开能接着聊，请求里有它原来的问答、没有别的会话的内容。第二个场景（只在 Web）先扣住服务端发给页面的消息，归档并点提示上的撤销后再放行：会话留在列表里；真归档的不会被晚到的消息弄回来；另一个标签页恢复它，这边的列表跟着变。另两条 Web 场景分别从第一页和第二页归档另一个会话，另一页列表随之更新，两页仍看到当前会话的追问回复，模型收到的历史没有串到被归档的会话 | #5623、#6069 | 契约：归档不丢历史，恢复后接着原来的对话。只在 Desktop、Web 跑是现状：TUI 和 ACP 只能删除 |
| `fork-and-source-continue-apart` | 分叉出的会话和原会话共享分叉前的历史，之后各说各的，互不出现对方的消息 | #5623 | 契约：两边的请求互不包含。列表里的 `Fork: <标题>` 命名是现状 |
| `fork-from-an-earlier-reply-leaves-the-later-turns-behind` | 从较早的一条回复分叉，新会话只到那条回复为止，原会话保持完整 | #5079 | 契约：分叉会话的请求里没有后面的回合。只有 Desktop、Web 在每条回复下有分叉按钮 |
| `background-session-marks-unread-and-pending-approval` | 后台会话完成时标未读、等审批时标审批，打开后标记消失；审批前不执行命令 | #5623 | 契约：审批前磁盘不变。标记的种类是现状。只在 Desktop、Web 跑：TUI 一次只显示一个会话，ACP 的会话列表归编辑器 |
| `search-after-a-restart-opens-the-matching-session` | 重启之后用搜索找到更早的一个会话并打开，接着聊时请求里只有它自己的历史，三个会话都还在 | #6069 | 契约：搜索打开的就是结果里那个会话，不串到别的会话。现状：TUI 按标题模糊匹配，Desktop、Web 还匹配最后一条提示和项目名，所以搜索词取标题里独有的词。ACP 不跑：`session/list` 没有搜索 |
| `search-by-project-opens-a-conversation-with-the-keyboard` | 按项目名搜到其中的会话，用方向键和回车打开选中的那一个 | #5079 | 契约：打开的是键盘选中的那条，不是第一条。只有 Desktop、Web 按项目名匹配 |
| `removed-project-keeps-its-folder-and-comes-back-empty` | 从侧栏移除项目不动它的文件夹；再加回来时没有旧会话，和确认框里说的一致 | #5623 | 契约：文件夹不动（数据安全）。「加回来时没有旧会话」是现状，和确认框文案绑在一起，产品改了确认框的承诺就同步改。只在 Web 跑：Desktop 用系统的文件夹选择框 |
| `removed-project-stays-away-after-a-desktop-restart` | Desktop 上从侧栏移除项目不动它的文件夹；重启之后项目不会被 Desktop 自己加回来 | #6069 | 契约：文件夹不动（数据安全），移除后不自己回来。只在 Desktop 跑：Desktop 启动时带着工作区、自己记着项目，加回来要走系统的文件夹选择框，所以重启后没有会话可接着聊（`noRequestAfterRebuild`） |
| `session-an-older-release-wrote-carries-on` | 用户升级后打开上一个发布版本写下的会话：界面回放出它最后的回答，接着聊的请求带着旧版本留下的历史 | #6004 在 KAP 层回放旧版本会话，这里补用户界面一侧；旅程 J3（`feature-map/journeys.json`） | 契约：打开本身不发请求；接着聊的请求里有旧版本最后的回答和这次的消息。现状：只在 TUI 上跑。语料是 `kimi -p` 写的会话，没有标题和最后一条提示，TUI 的会话面板用会话 ID 当标题；Desktop、Web 的会话列表只列有提示的会话，ACP 给它空标题，写在 `except` 里。旧版本之后工具描述变了，产品会在请求里附一条提醒，所以只查这次的消息在不在。造景：场景选项 `releasedSession` 装入 testkit 里最新的旧版本语料，会话目录按测试工作区的路径改名 |
| `an-older-release-session-with-tool-calls-carries-on` | 打开 2.4.1 和 2.7.2 写的会话，里面有一次不带参数的工具调用和一张读过的图片；换到 Kimi、Anthropic 或 Google 模型后继续提问，请求被接受，图片还在 | 守 #6625（#5288 的旧会话）、#5986（#4915 的旧会话） | 契约：请求被接受，模型看得到图片。造景：语料由这两个发布版自己的 Web 服务写出；2.4.1 把图片存成 `blobref:`，2.7.2 把空参数存成空字符串 |
| `session-with-retired-waitfor-and-old-bash-args-carries-on` | 从会话列表打开 2.10.2 写下的 1.5 会话（历史含已退役 WaitFor、旧 TaskOutput 参数、Bash disable_timeout、审批与提问结果、计划与子代理等）：旧回复和旧 Bash 卡（含 `output` 输出文本）正常回放；续跑退役 WaitFor、输出特定文本的命令与读写文件，命令卡显示对应 `output` 且磁盘内容更新；切到新会话再从列表重开，新旧回复和命令卡输出仍在并能继续回复 | #6645 的 WaitFor 旧会话兼容承诺，延伸 #6201 的旧会话旅程 | 契约：打开只回放历史；旧会话恢复后仍能调用退役工具和处理文件。断言只走界面与行为（product / workspace 动词），不断言事件类型或模型请求计数；审批、提问、undo、compact、崩溃重启等变体放在 KAP 层 `tests/scenarios/session-compat.test.ts`。现状：只在 TUI、Web、Desktop 跑——语料由 cli/web KAP 客户端写出，`session_index.jsonl` 的 `visibility` 不含 `acp`，而 ACP `session/list` 只列 `acp` 可见会话。造景：`releasedSession: '2.10.2'` 装入 `interactive-tools` 配方真实发布版语料（协议 1.5） |
| `an-older-release-session-can-read-and-edit-files` | 从会话列表打开 2.9.1 留下的对话，回放旧历史。继续读一个文件、批准改另一个文件，模型收到实际工具结果，磁盘只在批准后变化 | #6201、#6255 后补旅程 J2、J3 | 发布版的 KAP 服务写出带标题和最后提示的会话，四个面从各自列表打开。当前版本的测试工作区另备两个文件 |
| `an-older-release-session-can-steer-queue-and-stop` | 打开同一份 2.9.1 语料，插话、排队、停止。重启后保留旧历史、已完成回复和停止前的部分回复，追问只发送一次 | #6201、#6255 后补旅程 J5 | TUI、Desktop、Web 验证完整组合。ACP 的编辑器在一个提示完成前不能插话或排队，用同一语料验证取消后能续聊 |
| `editor-resumes-a-session-after-the-agent-restarts` | 编辑器在 `kimi acp` 重启后用 `session/resume` 接回会话：产品不把历史再发给编辑器，接着聊的请求带着之前的提问、读到的文件内容和回答 | `session/resume` 随 ACP 服务端在 #2571 加入；它的低层测试都在同一个进程里关掉再恢复，没跨过真进程重启（功能 A03） | 契约：`session/resume` 不回放历史（编辑器自己留着对话），恢复的上下文完整。只在 ACP 跑：别的面显示的是产品回放的历史 |
| `session-reopened-from-the-command-line-carries-on` | 用户退出 TUI 后照着打印的「To resume this session」命令（`kimi -r <ID>`，和 `-S <ID>` 同一条路）回到退出前打开的会话，再用不带 ID 的 `kimi -S` 在选择器里选另一个会话；两次接着聊的请求都只带各自会话的历史 | 功能 C13；启动时重开会话的路由由 #5293 改过，之前 TUI 驱动重开只用 `--continue` | 契约：按 ID 重开的是那个会话，不是最近的会话；选择器选中的会话接着聊，不串历史。只在 TUI 跑：只有 TUI 从用户敲的命令启动。造景：退出前先回到较早的会话，按 ID 重开和 `--continue` 才会落在不同的会话上 |
| `session-picked-with-a-model-flag-uses-that-model` | `kimi -S -m <模型>` 在选择器里选中会话后，接着聊的请求发给 `-m` 指定的模型，带着这个会话之前的历史 | 写场景时发现选择器这条路不认 `-m`（`-S <ID>` 和 `--continue` 都认），修在同一个 PR，单测在 `apps/kimi-code/test/tui/kimi-tui-startup.test.ts`；选择器选中后应用启动选项的代码由 #5293 改过。功能 C13、C17 | 契约：`-m` 对这次启动打开的会话生效，不管会话是怎么选的。只在 TUI 跑。换了模型，下一个请求有自己的缓存，所以写了 `noRequestAfterRebuild` |
| `session-a-newer-release-wrote-says-why-it-cannot-open` | 用户打开一条更新的版本写下的会话：产品说明这个版本读不了它、要升级，界面不卡住，开新会话照常聊；打不开的会话不发请求 | #4927（Web 打开加载失败的会话后界面失去响应，修在 code-app 并随 Web 产物同步）；同一契约在 TUI、ACP 上也查 | 契约：给出原因（`newerReleaseSession.problem`，要用户升级），之后能接着用；打不开的会话不发请求。造景：选项 `newerReleaseSession` 装入的会话 wire 文件头要求协议 99.0。Desktop 启动时自动打开最近的会话，也就是这一条，所以场景先开新会话；Desktop 那时也会弹出同样的提示，但几秒后消失，场景不查启动这一刻 |

## 不在这里

- 回到之前的会话后缓存前缀不变：`cache/going-back-to-an-earlier-session-keeps-its-prefix`。
- 置顶会话：`sidebar/`。
- 会话索引在重建、并发写入时的一致性：KAP 层和 kap-server 的测试。

## 红了先看

- 别的会话的内容出现在请求里，或者删掉、移除之后文件丢了：这是数据安全问题，按产品回归查，不要改断言。
