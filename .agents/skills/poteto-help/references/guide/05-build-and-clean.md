# 实现改动并整理 diff

写代码用的几份手册有一个共同的做法：你说明观察到了什么，手册负责要求证据。这一篇介绍每种常见的任务要在提示词里写什么，然后介绍怎样整理 diff，让它容易评审。

## 按你知道的内容写提示词

修复 bug 时，写明现象，并要求先复现：

```text
/poteto-mode 这个命令在重试之后会输出两条记录。先复现，再修复并验证。
```

做新功能时，写明行为，以及什么不能变：

```text
/poteto-mode 增加 --json 参数。文本输出要逐字节保持不变。两种形式都要验证。
```

重构时，先固定行为，再移动结构：

```text
/poteto-mode 把解析代码移到一个模块里，行为不能有任何变化。先记录现在的输出，之后证明它没有变。
```

性能问题要写测量结果，不要写感觉：

```text
/poteto-mode 在这份测试数据上，启动要花 1.8 秒。先做性能分析，再解决测出来的瓶颈，给我看修改前后的数字。
```

每一条都会选中对应的手册（[修复 bug](../../../poteto-mode/playbooks/bug-fix.md)、[新功能](../../../poteto-mode/playbooks/feature.md)、[重构](../../../poteto-mode/playbooks/refactoring.md)、[性能问题](../../../poteto-mode/playbooks/perf-issue.md)），手册会补上你没有写的步骤：先复现再修复，先写明数据结构再实现，先固定行为再调整结构，先做性能分析再优化。

如果要持续改进一个数字，就用[持续优化手册](../../../poteto-mode/playbooks/hillclimb.md)。告诉它指标、目标和最少尝试次数，它就会用固定的测量工具，每次只验证一个假设。有改进就保留，其余的全部撤销。

两份性能手册都会用 [`/benchmark-checklist`](../../../benchmark-checklist/SKILL.md) 检查数字。“性能问题”手册检查基准数据和之后的每个数字，“持续优化”手册在固定测量工具之前检查它。什么时候需要你自己输入它，见[用 `/benchmark-checklist` 检查测出来的数字](./06-verify-and-ship.md#用-benchmark-checklist-检查测出来的数字)。

## 用名字加载 TypeScript 规则

[`typescript-best-practices`](../../../typescript-best-practices/SKILL.md) 把类型方面的原则变成具体的规则：可辨识联合、边界处用 `unknown`、处理所有变体、从 schema 推导类型。它不会自动加载，所以任务涉及 `.ts` 或 `.tsx` 文件时，输入 `/typescript-best-practices`。

## 提交之前先整理

[创建 PR 手册](../../../poteto-mode/playbooks/opening-a-pr.md)会在每次提交之前用 `/deslop` 检查 diff，poteto-mode 会用 [`/unslop`](../../../unslop/SKILL.md) 修改 PR 描述和提交正文。`/deslop` 会删除复述代码的注释、没有依据的防护、没用的兼容代码和无关的修改。

对于文字，`/unslop` 后面写要修改的内容，以及你的其他要求：

```text
/unslop readme 的改动，不要用破折号
```

你会慢慢形成自己的简短说法。像 `把那段 unslop 一下，写紧凑点` 这样的短提示词，它也能理解。

## 用 `/no-comments` 删掉注释

注释需要单独检查一遍，而且不能由写注释的代理来检查。写注释的人会为自己的注释辩护，你也一样。所以评审之前，把它们交给没有看过的评审代理：

```text
/no-comments 检查这个 diff
```

[`/no-comments`](../../../no-comments/SKILL.md) 会启动 [Comment Sicko（注释狂魔）](../../agents/comment-sicko.md)。它是只读的评审代理，只允许保留几种注释：许可证头，公开 API 的文档注释，解释代码无法表达的内容的链接，以及由你不能修改的外部依赖造成的行为。其他的都删掉。如果注释解释的是你自己代码里反直觉的行为，就不能保留。评审代理会把那段代码报告为需要重构的地方，`/no-comments` 接受之后，会从根本原因上修复代码。如果一条注释声称有约束，例如“do not remove”，这个技能会提议把它做成类型、测试或 lint。不管怎样，注释都会删掉。

三个技能的分工要记清楚：`/deslop` 清理代码，`/unslop` 清理文字，`/no-comments` 把注释交给没有写过它们的评审代理。

**常见错误：** 整理不是可有可无的。如果 diff 里有复述代码的注释和多余的防护代码，审阅者会觉得工作没有做完，而且下一个 bug 往往就藏在这些多余的代码里。如果你觉得 diff 有多余的内容，提交之前就说 `deslop 一下`，不要等评审指出来。

下一篇：[验证并交付](./06-verify-and-ship.md)。
