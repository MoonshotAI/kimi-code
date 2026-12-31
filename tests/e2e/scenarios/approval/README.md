# 审批与权限模式

模型要改文件、跑命令时，用户在动手之前看得到要做什么，批准、拒绝、停止的结果和用户选的一样：拒绝了文件就不动，批准一次只管一次，「本会话批准」不越过会话，权限模式决定问不问，并且换会话、重启之后还在。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `terminal-permission-shortcuts` | 在终端用 /yolo 和 /auto 打开选择器。退出时保留旧审批行为，直接确认时按预选模式执行 | #6154 功能地图缺口，CLI 2.10.1 权限命令 | 契约：预选、确认和取消后的实际审批与文件结果。造景：仅清理隔离工作区里的副本 |
| `approval-shows-the-change-before-it-runs` | 审批卡上看得到 Edit 增删的行，批准之前文件不变 | #5623，迁自旧 Desktop journey | 契约：批准前磁盘不变。造景：文件内容 |
| `approval-shows-what-will-run` | 审批卡上显示完整的命令和文件路径，长命令不被截断 | 修 bug #5403（ACP 的审批详情不完整） | 契约：命令完整显示。造景：命令只需超过 50 个字符 |
| `approve-for-session-skips-the-next-ask` | 「本会话批准」后同一条命令不再问，别的命令照问 | #5373 | 契约：只免同一条命令 |
| `asks-for-sensitive-bash-read-in-yolo` | 开启 `sensitive_file_guard` 后，Ask When Needed 下 Bash 字面读写 `.env` 等敏感文件先询问；拒绝后敏感内容不进入模型上下文，批准后正常读取 | #5124，PR #5401 | 契约：开启 `sensitive_file_guard = true` 时字面敏感路径在 `yolo` 下先问（默认关闭）。拒绝原文同上 |
| `new-session-asks-again` | 上个会话里「本会话批准」过的命令，新会话里重新问 | #5423，迁自 P0 journey | 契约：批准不跨会话；新会话的请求里没有旧会话的消息 |
| `new-session-starts-in-the-last-picked-permission-mode` | 新会话沿用用户最后选的权限模式 | #5654（默认权限设置删掉后改守这条） | 契约。ACP 排除是协议如此：编辑器自己给每个会话设模式 |
| `parallel-approvals-resolve-in-order` | 一次回复里的两条命令依次审批，各跑一次 | #5373 | 契约：各跑一次，下一次请求带两个工具结果 |
| `one-of-three-commands-is-rejected` | 一次回复里三条命令都在等审批：批准第一条和第三条、拒绝中间一条，只有中间那条不执行；模型和界面都分得清哪条被拒绝，重启后也一样 | 主动查漏：把“拒绝一条就连带拒绝旁边等着的”放进产品，已有单测和 Web 审批场景都不红 | 契约：每条命令只按自己的答复处理。拒绝原文是发给模型的文字 |
| `permission-mode-changes-what-asks` | `auto` 下普通编辑和命令不问；`yolo` 下 `rm -rf` 这类危险命令仍然问 | #5373 | 契约：哪些操作在哪个模式下问。工具结果里的拒绝原文是发给模型的文字，改了要同步 |
| `permission-mode-stays-after-restart` | 重启后会话的权限模式不变 | #5623 | 契约 |
| `reject-keeps-file` | 拒绝编辑后文件不变，模型知道被拒；重启后卡片仍是已拒绝，追问时模型仍知道被拒 | #5327，第一期；重启一段 #6892 | 契约。拒绝原文同上 |
| `reject-with-feedback-tells-the-model` | 带理由拒绝时，理由原样到达模型 | #5373 | 契约：`Reason: <理由>` 的格式是发给模型的文字。ACP 排除是协议如此：权限选项只带 id |
| `stop-while-waiting-drops-the-command` | 审批挂着时停止回合，命令不跑；下一条消息里模型知道上一回合被打断 | #5373 | 契约：命令没跑、打断提醒出现。工具结果接受两种措辞，是现状（两条代码路径）。TUI 排除是现状：审批面板上的 Esc、Ctrl+C、Ctrl+D 都会拒绝它 |
| `keys-reject-and-approve-in-the-window` | 刚发完消息、手还在键盘上时弹出审批：按 Esc 拒绝，命令不执行；下一条按 Enter 批准，命令执行 | #6818 | 契约 |
| `enter-approves-only-this-once` | 按 Enter 只批准眼前这一条，同一条命令再来时仍然问；按 Ctrl/Cmd+Enter 才在本会话里不再问 | #6818 | 契约：两个按键的批准范围不同。TUI 的批准本来就用按键选范围，不在这里重复 |
| `half-typed-message-survives-an-approval` | 输入框里还有没发出去的话时，后台 agent 弹出审批；批准和拒绝之后，那句话都还在，也能照原样发出去 | 核对 #7246 的终端误报修复时发现没有用例查 | 契约：审批前后输入框内容不变。造景：用撤回把话放进输入框，因为各端都有这个动作。ACP 排除是协议如此：输入框归编辑器管 |
| `repository-edits-run-without-asking` | 项目是 git 仓库时，macOS 和 Linux 上改仓库里的文件、新建文件不再问，Windows 上仍然问；写 `.git/hooks` 三个系统都要问，拒绝后钩子不存在 | 原来的场景几乎都在仓库外跑，没有一条走用户最常走的这条路 | 契约：写 `.git/hooks` 一定要问。现状：仓库里的普通文件不问，Windows 除外（引擎的 `git-cwd-write-approve` 只认 POSIX 路径）；产品改了行为就跟着改，界面和文档的说明也要一起改 |

## 不在这里

- 配置文件里的权限规则（`permission.rules`）：`config/permission-rules-from-the-config-file-apply`。
- 计划模式的审阅和批准：[`plan/`](../plan/README.md)。
- 哪些命令算危险、各模式的判定表：引擎的单元测试（`packages/agent-core-v2/test/features/permission/agent/permissionMode/`、`permissionPolicy/`），这里只守几条代表性的。

## 红了先看

- `expectApproval` 等不到：先看这个模式下产品是不是不再问了（权限判定改了），再看审批卡的标题或目标路径的显示是不是改了。
- 文件被改了或者命令跑了：这是最严重的一类，先当产品回归查，不要改断言。
