### 创建 PR

其他每份手册的最后都会执行这一份。

在从主干创建的 git 工作树中工作，不要混入无关的改动。用 rebase 整理成可以单独合并的小提交。提交之前，用 **deslop** 检查 diff。

标题：`type(scope): subject`。如果改动集中在某个符号上，就写出它的真实名称。描述：按 `contributing/skills/write-pr/SKILL.md` 写。

后续的 PR 以前一个 PR 的分支作为基准。创建 PR 时直接设为可以评审：用 `gh pr create`，不加 `--draft`。创建 PR 之后，不会自动开始跟进它。
