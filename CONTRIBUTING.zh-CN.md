# 为 kimi-code 贡献代码

[English version](CONTRIBUTING.md)

感谢你花时间参与贡献！这个项目迭代很快，离不开社区认真的贡献。下面的指南介绍我们的工作方式，帮助你的 PR 顺利合入。

## 开始之前

Kimi Code 对 CLI/TUI 行为、agent 工作流和公开 API 已有自己的主张。如果你的改动会改变这些方向，请先开 issue 对齐，再投入时间写 PR。

我们对 AI 辅助贡献与手写代码一视同仁。**你应该理解自己提交的内容**——改了什么、边界情况下表现如何、为什么适合这个代码库。如果你解释不清楚，这个 PR 就还没准备好接受评审。

我们只合入与路线图一致的 PR。缺乏上下文背景的顺手重构很难被接受。

**外部 PR 仅接受获批准的 bug 修复。** 先开 issue，等待维护者以 `/approve` 评论明确批准，然后在 PR 中链接该 issue。没有已批准关联 issue 的 PR 可能会不经评审直接关闭；issue 获批后，可联系维护者重开你的 PR。

**先讨论**——写代码前先开 issue：

- bug 修复（包括小的、错别字级别的）：先开 bug issue，等待维护者 `/approve` 后再提 PR
- 新功能或用户可见的行为变更（无论大小）：不接受外部 feature PR——功能在 issue 中讨论和决定，被接受的功能由团队实现，或由维护者明确邀请你贡献
- 重构或其他超过约 100 行的改动
- 公开 API 或兼容性变更

## 项目结构

运行 `pnpm -r list --depth -1` 查看工作区包名和对应目录。

## 开发环境

前置要求：Node.js >= 24.16.0、pnpm 10.33.0、Git。

```sh
git clone https://github.com/MoonshotAI/kimi-code.git
cd kimi-code
pnpm install
```

常用脚本：

- `pnpm dev:cli` — 开发模式运行 CLI
- `pnpm test` — 运行测试（vitest）
- `pnpm typecheck` — TypeScript 检查（注意：会先构建各包）
- `pnpm lint` — oxlint 和其他仓库检查。所有检查都会跑完，最后列出失败的项
- `pnpm lint:fix` — 应用 oxlint 的自动修复；其中一些会改变行为（例如删掉一个 `await`，后面代码的执行时机就变了），改完要看 diff
- `pnpm build` — 构建全部包

## 提交规范

所有 commit 和 PR 标题必须遵循 [Conventional Commits](https://www.conventionalcommits.org/)。

| 类型     | 用途                                     | 示例                                   |
|----------|------------------------------------------|----------------------------------------|
| feat     | 新功能                                   | feat(agent-core-v2): add tool dedup       |
| fix      | bug 修复                                 | fix(tui): correct status bar alignment |
| docs     | 仅文档                                   | docs: clarify install instructions     |
| chore    | 工具 / 杂务                              | chore: bump dependencies               |
| refactor | 无行为变更的内部重构                     | refactor(agent-core-v2): extract retry helper |
| test     | 新增或改进测试                           | test(agent-core-v2): cover skill resolver |
| ci       | CI / 构建流水线变更                      | ci: cache pnpm store                   |
| build    | 构建系统 / 产物变更                      | build(native): add win32-arm64 target  |
| perf     | 性能优化                                 | perf(session): batch event flushes     |
| style    | 仅格式化（无逻辑变更）                   | style(tui): fix indentation in the footer |
| revert   | 撤销之前的提交                           | revert: remove experimental auto review   |

PR 标题由 `pr-title-checker` 工作流检查，不合规会失败。

## Changesets

本仓库使用 [changesets](https://github.com/changesets/changesets) 管理版本与发布。

- CLI/TUI、桌面端、`kimi web` 或 VS Code 扩展的用户能感觉到的改动，**必须**写产品 changeset，并从用户的角度写。改动在 `packages/` 里时也一样。
- 用户感觉不到的改动不用写产品 changeset。`packages/` 下各个库的 changeset 可写可不写。
- 用 `pnpm changeset` 生成并按提示操作（涉及哪些包、什么 bump 级别）。
- 包选择、版本升级级别和措辞见 [changeset 技能](contributing/skills/gen-changesets/SKILL.md)。在会话中使用[贡献者技能](contributing/skills/)时，给出对应的 `SKILL.md` 路径。

## Pull Requests

PR 会自动套用 [PR 模板](.github/pull_request_template.md)。每个非草稿 PR 的 CI 会运行 `pnpm lint`、类型检查，以及改动影响到的包的测试。部分慢测试合入后才跑，除非 PR 改到了它们守护的代码。测试写在哪一层见[测试说明](tests/AGENTS.md)。行为变更时请同步更新 `docs/` 下的用户文档——使用编程 agent 时使用 [gen-docs 技能](contributing/skills/gen-docs/SKILL.md)。

## 代码风格

- 全仓库 TypeScript。
- 使用 `oxlint`（配置见 `.oxlintrc.json`）。
- 仓库目前没有强制的格式化工具。
- lint 规则未覆盖的风格选择，跟随周边现有写法。

## 报告安全问题

发现安全问题？请查看 [SECURITY.md](SECURITY.md)，不要开公开 issue。

## 许可证

向本仓库贡献即表示你同意你的贡献按 [MIT 许可证](LICENSE) 授权。
