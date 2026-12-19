# Worktree

用户在 git 仓库里开一个 worktree 会话，在里面留下没提交的文件，再回到主检出的会话删除这个 worktree。删除之前产品要说清会丢多少个没提交的文件；取消时目录和文件都不动；确认后只删这个 worktree 的目录，两个会话都还在，主检出不受影响、能接着聊。ACP 不跑：ACP 没有创建或删除 worktree 的请求。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `deleting-a-worktree-with-uncommitted-work-asks-first-and-cancelling-keeps-it` | 删除确认说出的未提交文件数和实际一致；取消后 worktree 和里面的文件原样还在；确认后 worktree 目录没了，两个会话都还在列表里，主检出的文件没变、会话能接着聊，请求里没有 worktree 会话的提示词 | #6069 | 契约：取消不丢文件，删除只删这个 worktree，不动主检出和会话历史。现状：TUI 建的 worktree 没有分支，Desktop 和 Web 建的有 `kimi/` 分支，场景不断言分支。造景：git 仓库里 POSIX 会自动批准写文件，场景给 Write 配了 `permission.ask`，各平台都走审批 |

## 不在这里

- TUI 退出时问要不要删 worktree：[`worktree-exit.test.ts`](../../../../apps/kimi-code/test/tui/controllers/worktree-exit.test.ts)。
- 连分支一起删、批量删除、删除进度和失败重试的对话框：[`worktreeManageDialogs.test.ts`](../../../../packages/app-components/test/worktreeManageDialogs.test.ts)。
- 删除会丢什么、会话正忙时拒绝删除、目录已经没了的清理：[`worktreeInventory.test.ts`](../../../../packages/kap-server/test/worktreeInventory.test.ts)。

## 红了先看

- 先跑 `new-worktree-session`、`delete-worktree` 自测；它们一起红，多半是 `/worktree` 面板的按键、Environment 菜单或者设置里的 Worktrees 页改了。
- 损失数对不上：先看 `notes.md` 是不是写进了 worktree、里面还有没有别的未提交文件，不要改数字迁就。
- 取消后文件没了、主检出被改、会话历史丢了：按数据安全回归查，不要放宽断言。
- TUI 说当前会话还在这个 worktree 里：先看 `openSession()` 是不是真回到了主检出的会话。
