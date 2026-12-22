# 信任工作区

第一次在一个文件夹里打开产品时，产品先问用户信不信任它，信任之后才把这个文件夹里的项目指令（`AGENTS.md`）交给模型。TUI 在打开对话之前问，不信任就回到 shell，一个请求都不发；Desktop 和 Web 在新项目的空白对话上弹出 `Trust this project`，信任之前不能发消息。ACP 不跑：`kimi acp` 不问编辑器打开的文件夹信不信任。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `trusts-folder-before-using-instructions` | 用户信任文件夹后，项目指令进了系统提示词；重启后记得已信任。TUI、Desktop、Web 都跑 | #5389 | 契约：信任后才读指令 |
| `exits-without-trusting-folder` | 用户不信任时回到 shell，终端正常，模型一个请求都没收到，文件不动。只在 TUI 上跑：只有 TUI 在用户不信任时退出 | #5389 | 契约：不信任时不发请求（不读也不发项目内容）。Windows 排除：驱动读不回控制台模式 |

## 不在这里

- 信任新文件夹对缓存前缀的影响：`cache/trusting-a-new-folder-keeps-the-prefix`。
- Desktop 和 Web 上拒绝信任之后发送被拦住、弹窗重新出现：`apps/desktop/packages/app-client/test/workspace-trust.test.ts`。
- 其他场景默认预先信任工作区，所以这两条之外的场景测不到这个对话框。

## 红了先看

- 不信任时模型收到了请求：这是把未信任目录的内容发出去的风险，按产品回归查。
