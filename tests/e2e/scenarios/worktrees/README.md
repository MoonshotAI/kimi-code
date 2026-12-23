# Worktree

用户在 git 仓库里开一个 worktree 会话，在里面留下没提交的文件，再回到主检出的会话删除这个 worktree。删除之前产品要说清会丢多少个没提交的文件；取消时目录和文件都不动；确认后只删这个 worktree 的目录，两个会话都还在，主检出不受影响、能接着聊。ACP 不跑：ACP 没有创建或删除 worktree 的请求。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `switching-checkouts-keeps-writes-separate` | 从终端在两个相似名称的检出和原目录间切换，模型读取不同的文件，只在选中的检出写入，主目录未提交内容不变 | #5293 · [终端命令](../../../../docs/zh/guides/worktrees.md) | 契约：精确选中目录，并核对模型的工具结果、目标文件和其余目录。造景：用 git 注册两个真实的额外 checkout |
| `recreating-a-missing-checkout-keeps-the-committed-work` | 原工作树目录消失后从关联会话重建，原路径、分支、提交和会话内容保持一致，工具能读到仅在工作树提交的清单 | #5091 · [工作树管理](../../../../packages/kap-server/test/worktrees.test.ts) | 契约：只有丢失目录的卡片写明原分支时才重建。造景：在独立临时仓库提交独有文件，回到源会话后只用 Git 移除该检出。`signedOutGh` 让 `gh` 像没登录一样立即返回，否则 Windows 上还在查 PR 的 `gh` 会占住目录 |
| `recovering-a-failed-checkout-sends-the-prompt-once` | 工作树创建失败不执行首问，重试和切回本地只在所选目录执行一次，丢弃失败的分支与 checkout | #5091 · [创建与恢复](../../../../packages/kap-server/test/worktrees.test.ts) | 造景：临时仓库必需的 smudge 过滤器失败。契约：确认出错步骤、处理按钮、审批所指目录和批准前后的真实文件 |
| `refreshing-space-keeps-each-session-with-its-checkout` | 分别核对两个同项目工作树的磁盘用量与总量，从指定行打开原会话并追问 | #5091 · [工作树清单](../../../../apps/desktop/packages/app-components/test/worktreesPanel.test.ts) | 造景：先刷新空白用量，再在一个检出写入 3 MiB。契约：行和会话名称、用量正确配对，另一棵工作树和主目录保持原样 |
| `deleting-a-worktree-with-uncommitted-work-asks-first-and-cancelling-keeps-it` | 删除确认说出的未提交文件数和实际一致；取消后 worktree 和里面的文件原样还在；确认后 worktree 目录没了，两个会话都还在列表里，主检出的文件没变、会话能接着聊，请求里没有 worktree 会话的提示词 | #6069 | 契约：取消不丢文件，删除只删这个 worktree，不动主检出和会话历史。现状：TUI 建的 worktree 没有分支，Desktop 和 Web 建的有 `kimi/` 分支，场景不断言分支。造景：git 仓库里 POSIX 会自动批准写文件，场景给 Write 配了 `permission.ask`，各平台都走审批 |

## 不在这里

- TUI 退出时问要不要删 worktree：[`worktree-exit.test.ts`](../../../../apps/kimi-code/test/tui/controllers/worktree-exit.test.ts)。
- 连分支一起删、批量删除、删除进度和失败重试的对话框：[`worktreeManageDialogs.test.ts`](../../../../apps/desktop/packages/app-components/test/worktreeManageDialogs.test.ts)。
- 删除会丢什么、会话正忙时拒绝删除、目录已经没了的清理：[`worktreeInventory.test.ts`](../../../../packages/kap-server/test/worktreeInventory.test.ts)。

## 红了先看

- 先跑 `new-worktree-session`、`delete-worktree` 自测；它们一起红，多半是 `/worktree` 面板的按键、Environment 菜单或者设置里的 Worktrees 页改了。
- 损失数对不上：先看 `notes.md` 是不是写进了 worktree、里面还有没有别的未提交文件，不要改数字迁就。
- 取消后文件没了、主检出被改、会话历史丢了：按数据安全回归查，不要放宽断言。
- TUI 说当前会话还在这个 worktree 里：先看 `openSession()` 是不是真回到了主检出的会话。
