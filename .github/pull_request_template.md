<!--
Thank you for your contribution to Kimi Code!
External PRs are accepted for approved bug fixes only: link an issue that a maintainer has approved (an `/approve` comment). External feature PRs are not accepted.
外部 PR 仅接受获批准的 bug 修复：请链接维护者已批准（`/approve` 评论）的 issue；不接受外部 feature PR。

See https://github.com/MoonshotAI/kimi-code/blob/main/CONTRIBUTING.md for more.
-->

<!-- 审阅者一分钟之内要能读完。只有“产品行为变更”和“公开 API 变更”没有内容时写“无”，其他不适用的节可以删掉。 -->

## 背景与目标

<!-- 谁遇到了什么问题，合入之后会怎样。有 issue 就写 Resolve #编号。修 bug 时写清复现步骤和根因。 -->

## 截图与录屏

<!-- 改动涉及 Kimi Code 产品时，必须附上前后对比图：左边是改动前，右边是改动后，每个场景一行。有动态效果时用 GIF，需要时在图上标注。 -->

## 主要改动

<!-- 用了什么办法，为什么。 -->

## 产品行为变更

<!-- 之前怎样，现在怎样，影响谁，怎样恢复。 -->

## 公开 API 变更

<!-- 按包写，pi-tui 和 kap-server 有变化时必须写。可以用 diff 或 ts 代码块。 -->

## 测试与验证

<!-- 最多 4 行：验证了哪些场景，结果怎样，还有什么没验证。CI 会跑的 lint、类型检查和全量测试不用在本地跑，也不用写。 -->

## 核心设计

<!-- 可选。关键的算法逻辑、流程或结构，用中文的 Mermaid 图说明。 -->

## 检查清单

- [ ] 我已阅读 [CONTRIBUTING](https://github.com/MoonshotAI/kimi-code/blob/main/CONTRIBUTING.md)。
- [ ] 已关联 issue（外部 PR 的 issue 需要维护者的 `/approve`）。
- [ ] 已按 `tests/AGENTS.md` 加上测试，或者这个 PR 不需要测试。
- [ ] 删除的行为和改变的默认值都写进了 changeset，并且用户有办法恢复，或者维护者在这个 PR 中明确同意。
- [ ] 已按 `contributing/skills/gen-changesets/SKILL.md` 添加 changeset，或者不需要。
- [ ] 已按 `contributing/skills/gen-docs/SKILL.md` 更新文档，或者不需要。
