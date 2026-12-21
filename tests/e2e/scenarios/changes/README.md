# 改动

Desktop 和 Web 上，用户看到的「改了什么」和磁盘上真实的改动一致：回复下面的改动卡片列出这个回合改了哪些文件、每个文件改了哪几行；Changes 视图（Ctrl+Shift+G）列出工作区相对上次提交的改动。重启、撤销、提交、在产品外面改文件之后，两处都跟着变。用户靠它们决定要不要接受 agent 的改动，显示错了等于让用户在看不清的情况下提交。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `turn-change-cards-follow-restart-and-undo` | 一个回合新建一个文件、改一个文件，卡片列出这两个文件和各自的增删行；重启后卡片还在；下一个回合先改再删一个文件，卡片按整个回合算，只显示删掉的三行；撤销这个回合后它的卡片消失，最新的卡片回到上一个回合，文件留在磁盘上；再发一次同一条消息，没改文件的回合不出新卡片 | #6091，迁自旧 Desktop journey `files-turn-changes` | 契约：卡片上的文件、增删行数和点开后的改动行与磁盘上的变化一致；撤销不碰文件。现状：卡片标题 `N file(s) changed`，点文件在右侧 `Turn Diff` 标签里看改动；重启后卡片在后台重新加载。TUI 和 ACP 排除：没有按回合汇总的改动卡片。造景：文件内容和回复随意；用 yolo 模式省掉审批 |
| `changes-view-follows-the-working-tree` | agent 新建、修改、删除各一个文件后，Changes 视图按状态列出三个文件、点开各自的改动行；用户在产品外新建一个文件，视图就多出它；提交之后视图显示工作区干净；之后在产品外改一个已提交的文件，视图拿它和提交比 | #6091，迁自旧 Desktop journey `files-git-changes` | 契约：列表里的文件、状态和每个文件的改动行与 `git` 看到的一致；提交后干净。现状：`expectGitChanges()` 第一次打开视图，之后一直读开着的视图；新建的未跟踪文件夹只显示成一行 `文件夹/`，所以造景里 `src/` 先有一个被跟踪的文件。TUI 和 ACP 排除：没有 git 改动视图。造景：用测试自己的 `git` 提交（不经 agent），提交的人是谁无所谓 |
| `changes-view-updates-while-open` | Changes 视图一直开着，用户在产品外改一个文件、新建一个文件、删一个文件、把改过的那一行再改一遍（增删行数不变），视图都自己跟上，列表和点开的改动行与 `git` 一致；提交之后视图自己变成干净 | #6594，Changes 面板第二轮界面检查的 B2 | 契约：开着的视图不用重新打开或点刷新，就能在几秒内显示产品外的新建、修改、删除和提交。现状：视图开着时每 1.5 秒轻量地查一次 git 状态，屏幕上展开的文件另外比对文件的 etag，所以增删行数不变的修改也能看到；`expectGitChanges()` 只在第一次打开视图。TUI 和 ACP 排除：没有 git 改动视图。造景：先让 agent 回一句话以建立会话；删除用 `git rm`，因为工作区助手没有删文件的动作 |
| `changes-view-compares-the-whole-branch` | 从主分支切出新分支，提交一处修改，再留一个未跟踪的新文件；Changes 视图切到「分支」范围后，把两处都列出来：提交过的文件是修改，未跟踪的文件是新增，顶部的增删总数算完并包括新文件的行；切回「未提交」范围只剩新文件 | #6594，Changes 面板第三轮界面检查 | 契约：分支范围等于和主分支的合并基准比，包括未跟踪的文件，总数不会一直停在计数中。现状：范围菜单在视图顶部的按钮里。TUI 和 ACP 排除：没有 git 改动视图。造景：分支名和文件内容随意 |
| `changes-view-fits-narrow-and-wide-panels` | 面板最窄时改动用统一视图，文件树默认收起，从显示选项里打开后盖在改动上，菜单不会被它挡住，按 Esc 或选中文件就收起；面板展开到最宽时自动改成并排，文件树停靠在旁边，显示选项里不重复工具栏上已有的选项 | #6594，Changes 面板第三轮界面检查 | 契约：新用户的布局跟着宽度走，窄面板里改动内容不被文件树挡住。现状：工具栏窄于 520 像素时把布局、换行和文件树收进菜单。TUI 和 ACP 排除：没有 git 改动视图。造景：窗口保持默认大小，只调右侧面板 |
| `changes-view-reveals-hidden-lines` | 改一个长文件中间的一行，点一次「16 unchanged lines」，这 16 行全部出现，改动行不变 | #6594，Changes 面板第三轮界面检查 | 契约：按钮写多少行，点一次就露出多少行。现状：每处改动前后各留 3 行上下文。TUI 和 ACP 排除：没有 git 改动视图。造景：文件 40 行，改第 20 行 |
| `commit-card-stays-clear-of-the-file-tree` | 面板最窄时先展开一个长说明提交的卡片，再打开文件树，卡片上的复制等按钮不被文件树挡住，都能点 | #6594，Changes 面板第三轮界面检查 | 契约：窄面板里不管先开哪个，文件树都不盖住展开的提交卡片。现状：文件树从卡片下方开始，跟着列表滚动。TUI 和 ACP 排除：没有 git 改动视图。造景：没有拉取请求，所以卡片上没有打开提交的按钮；它和复制按钮在同一行 |

## 不在这里

- 卡片超过三个文件时的收起和展开、目录名和文件名的排版、加载中的骨架：`packages/app-components/test/turnFilesSummary.test.ts`、`packages/app-components/test/chatPaneTurnFiles.test.ts`。
- `Turn Diff` 面板怎么从文件历史拼出改动、拼不出时的提示：`packages/app-components/test/turnDiffPanel.test.ts`；按回合记录文件历史：`packages/agent-core-v2/test/features/fileHistory/fileHistory.test.ts`、`packages/kap-server/test/fileHistory.test.ts`。
- Changes 视图的根目录切换：`packages/app-components/test/diffView.test.ts`；工作区 git 状态怎么读：`packages/agent-core-v2/test/project/projectFs/fsService.test.ts`。
- 旧用例里的这些没有搬过来：文件名悬停时的下划线、`Open file` 打开文件标签（删掉的文件没有这个按钮）、重启后右侧面板还开着原来的标签和树形视图、树形视图按文件夹折叠、撤销确认框里的提示文字。它们是界面状态和样式，丢了不会让用户看错改动。
