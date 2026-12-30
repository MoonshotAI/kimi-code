# Projects

用户在侧栏新建项目，在项目对话里把事情交给协调者，协调者派出并行的子会话。右侧 Sub-sessions 列出每个子会话的状态，用户点开子会话看经过、插话、作答；Details 管说明、文件、角色和记忆；项目设置管名称、模型、通知、工作树。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `coordinator-runs-threads-and-the-user-answers-one` | 协调者一次派出两个子会话：一个做完，一个提问；用户在项目对话里作答，答案交给提问的子会话，结果回到协调者；点对话里的那一行打开对应的子会话，在里面直接追问 | #6506（Projects 重做） | 契约：子会话的结果会报告给协调者，用户的答案原样交给提问的子会话。造景：子会话名、问题和回复 |
| `failed-and-interrupted-threads-are-shown-and-continue` | 模型出错的子会话标成没能完成；退出时还在工作的子会话重开后标成中断，点“全部继续”后接着做完，出错的子会话不受影响 | #6506（Projects 重做） | 契约：重启不会让子会话自己重跑，也不会丢掉它；只有用户点了才继续。造景：错误码和回复 |
| `changed-setup-script-waits-for-the-user` | 用户写的准备脚本在新工作树里执行；子会话改了脚本之后，新工作树仍执行批准过的旧版本；用户看过改动并批准，新版本才执行 | #6506（Projects 重做） | 契约：没经用户批准的脚本内容永远不执行，脚本被改也不挡住子会话开工。造景：脚本内容和子会话名 |
| `two-threads-drive-two-pages-and-the-user-borrows-one` | 两个子会话各开一个网页；用户接管其中一个，那个子会话的下一步等着，另一个照常做完；交还之后等着的那一步继续 | #6506（Projects 重做） | 契约：一个子会话的网页被接管不影响别的子会话，接管期间子会话不会动页面。只在 Desktop：只有它有内置浏览器。造景：页面和回复 |
| `settings-survive-a-restart-and-archive-and-delete-say-what-stays` | 改名、目标和同时工作的子会话数在重启后还在；超过上限的第三个子会话排队，前一个做完后自己开始；归档后侧栏不再显示；删除前列出会删掉和会留下的东西 | #6506（Projects 重做） | 契约：设置保存在项目里；删除项目不删用户的文件夹和对话。现状：删除对话框的措辞 |
| `details-keep-folders-roles-and-notes-the-model-hears-about` | 加进来的项目外文件夹先征得同意，列表和图库都显示它，在磁盘上删掉后显示找不到；在项目设置的子会话页新建的子会话模板带图标和颜色；用提示词改模板后对话里列出改动前后；改过的记忆在下一次请求里交给模型 | #6506（Projects 重做） | 契约：模型知道用户加的文件夹、子会话模板和改过的记忆。造景：文件名、模板和笔记内容 |
| `thread-worktrees-hold-the-work-until-it-is-merged` | 每个子会话在自己的工作树里改文件，Changes 显示它的改动，主文件夹不变；应用设置的 Worktrees 页不能删项目的工作树；有没提交的文件时删除子会话和工作树都先列出来，取消后文件还在；协调者在项目对话里问，用户点了按钮之后改动才进主文件夹 | #6506（Projects 重做） | 契约：没提交的工作不会不问就删，合并由用户决定。造景：文件内容和子会话名 |
| `role-without-changes-changes-no-file` | 角色不能修改文件也不能运行命令时，子会话的 Write 和 Bash 都被拒绝并说出角色，读取照常进行，工作区没有变化 | #6506（Projects 重做） | 契约：这样的角色改不了文件。造景：文件内容 |
| `ordinary-session-beside-a-project-works-as-before` | 项目的子会话在工作时，旁边的普通会话保留自己的工具、面板和侧栏位置，不知道项目的存在 | #6506（Projects 重做） | 契约：项目不改变普通会话。造景：文件和回复 |
| `chinese-project-has-a-chinese-welcome-and-labels` | 界面是中文时，新项目的欢迎语和右侧面板的标签都是中文 | #6506（Projects 重做） | 现状：中文措辞。全部文案的中英对齐由 `packages/app-i18n/test` 保证 |
| `notification-choices-survive-a-restart` | 用户选哪些子会话可以发通知，重启后选择还在 | #6506（Projects 重做） | 契约：通知的选择保存在项目里。只在 Desktop：测试用的浏览器不给 Web 通知权限，设置里这几项是灰的。造景：选了哪一项 |
| `messages-that-wait-survive-quitting-and-arrive-once-in-order` | 三个子会话都在工作时，用户给一个子会话排了三条消息，又从项目对话转了一条给另一个；退出重开后子会话标成中断，消息还排着，没有子会话自己开工；点“全部继续”后每条只到一次，次序不变 | #6506（Projects 重做） | 契约：重启不丢消息、不重发、不改次序，用户没点继续就不开工。造景：子会话名和消息 |
| `a-full-thread-is-compacted-and-takes-a-skill` | 子会话还在工作时，用户在它的输入框里先发 `/compact`，再用一个只有用户能启动的技能，两样都等到这一轮结束，压缩在前；之后协调者自己压缩这个子会话并接着给它一条消息，对话里出现“Compacted”那一行；退出重开后都还在 | #6506（Projects 重做） | 契约：压缩和技能只到这一个子会话，压缩时收到的消息在压缩之后送到，压缩不算一轮、不发报告。现状：菜单里的命令。造景：技能、子会话名和回复 |
| `messages-between-the-chat-and-threads-open-at-the-same-place` | 用 @ 转给子会话的话原样到达，协调者的附注一起到；一条消息可以发给几个子会话；排队的消息点 Send now 后在下一步送到，其余的继续等；从对话和子会话两边都能跳到同一条消息 | #6506（Projects 重做） | 契约：用户的原话不改写，每条消息只送一次。造景：子会话名和回复 |

只在 Desktop、Web：TUI 和 ACP 没有 Projects。

## 不在这里

- 全部状态变化、排队次序、用量限制、重启后的投递次数：`tests/scenarios/projects-threads.test.ts`、`tests/scenarios/projects-queue.test.ts`。
- 压缩被拒绝的各种情形、中途停止或退出、协调者看到的占用比例：`tests/scenarios/projects-thread-commands.test.ts`。
- 目录守卫、只读子会话的命令分类、角色与文件接口：`tests/scenarios/projects-roles-files.test.ts`、`tests/scenarios/projects-agent-rules.test.ts`。
- 工作树的保留与删除规则、合并冲突、清理脚本、磁盘不足：`tests/scenarios/projects-worktrees.test.ts`。
- 单个组件的各种状态、深色主题、窄窗口和长标题：`packages/app-components/test/project*.test.ts`。

## 红了先看

- 项目没打开：看侧栏那一行有没有标成当前项，欢迎语由服务端写进会话（`packages/agent-core-v2/src/features/project/projectSessionService.ts`）。
- 子会话状态不对：先看 `model-requests` 附件里那个子会话的请求有没有结束，再看 `session.threads.updated` 之后客户端有没有重新取子会话列表（`packages/app-client/src/stores/projects.ts`）。
- 假模型说没有剧本：子会话按首条用户文字（任务说明）分流，说明里的文字要能和别的子会话区分开；协调者每收到一次报告都会多一个回合。
