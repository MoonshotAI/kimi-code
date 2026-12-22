### 创建 PR

其他每份手册的最后都会执行这一份。

在从主干创建的 git 工作树中工作，不要混入无关的改动。用 rebase 整理成可以单独合并的小提交。提交之前，用 `cursor-team-kit` 的 `/deslop` 检查 diff。

标题：`type(scope): subject`。如果改动集中在某个符号上，就写出它的真实名称。描述：一份一分钟能读完的简报，不超过 40 行，按下面的顺序使用这些 `##` 标题，没有内容的不写：`## Why`、`## What changed`、`## Scope`、`## Tradeoffs`（只写审阅者会问到的、被放弃的方案）、`## Blast Radius`、`## Verification`。

后续的 PR 以前一个 PR 的分支作为基准。创建 PR 时直接设为可以评审，用运行环境提供的 PR 工具并设置 `draft: false`。如果没有这样的工具，就看 Origin 的 CLI 能不能识别这个仓库。能识别就用 `origin pr create --status open`，不能就用 `gh pr create`，不加 `--draft`。创建 PR 之后，不会自动开始跟进它。
