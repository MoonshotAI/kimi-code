---
name: kc-help
description: 解答怎么设置 kcstack、怎么使用 /kc-mode，以及一个任务该用哪个技能、手册或原则。用法是输入 /kc-help，后面写上问题。
disable-model-invocation: true
---

# KC 帮助

回答用户关于 kcstack 的问题，给用户一条可以直接发送的提示词，并附上答案所在文件的链接。如果用户只是在问怎么用，就不要开始工作。用户问的是方法，而 kcstack 的一次运行会消耗不少 token，所以让用户自己发送提示词。

如果消息是在要求做事，例如“用 kcstack 修复这个 bug”，就不是帮助问题。读取 [`kc-mode`](../kc-mode/SKILL.md)，按它来工作。

这份文件把问题对应到有答案的技能和指南。细节以那些文件为准。引用一个文件之前，先读它。如果它和这份文件不一致，以它为准。

## 弄清用户需要什么

根据消息和会话判断用户的需要。如果用户说了具体的情况，例如“哪个技能用来评审 PR？”，就直接看对应的章节。如果仍然不清楚，就问一个选择题，选项如下，然后只回答用户选的那一节：

- 初次设置
- 用 `/kc-mode` 开始一个任务
- 为某种情况选择技能
- 处理出了问题的运行
- 让 kcstack 适应我的习惯

检查会影响答案的状态。只有它确实影响答案时才提到：

- 没有 `~/.agents/kc-mode.md`，说明用户还没有运行过 `/setup-kcstack`，所以子代理都使用默认模型。
- 项目中没有 `verify-*` 技能或其他操作应用的工具，说明代理没有能用脚本操作应用的方法。如果问题和证明改动有效有关，就提到 `/create-verification-skill`。

如果没有这个文件，而且它会影响答案，就问用户要不要现在设置怎么选模型。下面的情况会影响答案：用户是第一次使用，问题和设置或成本有关，或者答案取决于使用哪些模型。每个会话最多问一次。如果用户的需要也不清楚，就把两个问题一起问。提供两个选项：

- 现在设置：给用户 `/setup-kcstack`，让用户自己输入，同时回答用户的问题。
- 以后再说：回答用户的问题，并加一行，说明运行 `/setup-kcstack` 之前，子代理都使用默认模型。

## 初次设置

1. 运行 [`/setup-kcstack`](../setup-kcstack/SKILL.md)。它会问几个问题：平时用什么客户端，怎么使用不同家族的模型，哪些操作要先问你。然后它把回答写进 `~/.agents/kc-mode.md`，对新会话生效。
2. 用 `/kc-mode` 开始一个真实的任务，写明目标，以及一个能判断通过或失败的检查。

用户使用某个技能之前，什么都不会改变。[指南第 1 篇](references/guide/01-setup.md)有详细说明。主动提出按 [`references/prompting.md`](references/prompting.md) 和用户一起写第一条提示词。

如果用户担心成本，就说明 token 用在哪里，以及怎样少用一些。kcstack 会在子代理和多模型评审上多花 token。在 `~/.agents/kc-mode.md` 中写明，日常工作使用更便宜的模型，评审时少用几个模型。只在需要认真做的工作上使用 `/kc-mode`。

## 用 `/kc-mode` 开始一个任务

`/kc-mode` 为任务选择合适的手册，把手册的步骤复制到待办列表，并在步骤需要时使用其他技能。好的提示词写明目标，以及怎样判断完成。它不列出技能，因为手写的顺序往往会漏掉或打乱手册中的步骤。帮用户写提示词之前，先读 [`references/prompting.md`](references/prompting.md)。[指南第 2 篇](references/guide/02-kc-mode.md)有例子。

在会话中途说“新任务”，它会重新选择手册。

## 选择技能

默认的答案是 `/kc-mode`，它会在步骤需要时使用大多数其他技能。如果用户想比手册多做一些或少做一些，再直接推荐某个技能。推荐之前先读这个技能，并给一条示例提示词。

| 用户想要 | 技能 |
|---|---|
| 认真完成一个不简单的任务 | [`/kc-mode`](../kc-mode/SKILL.md) |
| 在代理开始之前，确认它理解了目标和问题 | [`/in-your-own-words`](../in-your-own-words/SKILL.md) |
| 发送提示词之前，把它改得更深入，而不是扩大范围：加上最优秀的专业人士会做的事、他们用的原始材料和方法，以及一个外部的检查。它只返回提示词，不做任务 | [`/sharpen`](../sharpen/SKILL.md) |
| 学会用专业词汇描述正在做的东西，包括从相近领域借用的词，每个出处都经过确认，并用这些词重写描述 | [`/reframe`](../reframe/SKILL.md) |
| 了解代码现在怎样工作，或者新代码应该放在哪里 | [`/how`](../how/SKILL.md) |
| 了解代码为什么写成这样，或者一个数字是怎么来的 | [`/why`](../why/SKILL.md) |
| 用普通的话和小图，了解从自己上一条消息之后，会话里发生了什么变化，并列出每一件等自己决定的事，只看回复就能决定 | [`/ketchup`](../ketchup/SKILL.md) |
| 了解一个小 diff 可能让哪些其他地方出错 | [`/blast-radius`](../blast-radius/SKILL.md) |
| 写跨越函数边界的代码之前，先确定类型和模块结构 | [`/architect`](../architect/SKILL.md) |
| 用同一份任务说明做几个方案，再合并成最好的一个 | [`/arena`](../arena/SKILL.md) |
| 把很多独立的检查分给几个子代理并行做，或者让它们比赛 | [`/swarm`](../swarm/SKILL.md) |
| 让不同的模型评审一个 diff，并尝试找出它的问题 | [`/interrogate`](../interrogate/SKILL.md) |
| 在 `.ts` 或 `.tsx` 的工作中使用 TypeScript 规则 | [`/typescript-best-practices`](../typescript-best-practices/SKILL.md) |
| 评审之前，让没有写过这些注释的评审代理删掉注释 | [`/no-comments`](../no-comments/SKILL.md) |
| 去掉文字中的 AI 痕迹 | [`/unslop`](../unslop/SKILL.md) |
| 按统一的标准写文档、RFC、README、PR 描述或提交说明 | [`/technical-writing`](../technical-writing/SKILL.md) |
| 用普通的话重新听一遍上一条回复 | [`/bro`](../bro/SKILL.md) |
| 让代理能用脚本操作应用，并证明它的行为 | [`/create-verification-skill`](../create-verification-skill/SKILL.md) |
| 让验证技能和功能地图重新和应用保持一致 | [`/maintain-verification-skill`](../maintain-verification-skill/SKILL.md) |
| 在报告性能数字或根据它做决定之前，先检查它 | [`/benchmark-checklist`](../benchmark-checklist/SKILL.md) |
| 做一个大的或涉及很多模块的改动，或者离开后再来检查的工作 | [`/figure-it-out`](../figure-it-out/SKILL.md) |
| 在运行中记录决策日志，之后再检查 | [`/show-me-your-work`](../show-me-your-work/SKILL.md) |
| 设置怎么选模型，以及哪些操作要先问自己 | [`/setup-kcstack`](../setup-kcstack/SKILL.md) |
| 把做完一个任务学到的经验变成对技能的修改 | [`/reflect`](../reflect/SKILL.md) |
| 让代理不再在这个仓库中重复同样的错误 | [`/correct`](../correct/SKILL.md) |
| 了解 kcstack 有哪些内容 | `/kc-help` |

如果同一目录下有某个技能不在表中，就读它的 frontmatter，根据描述来判断。`principle-*` 目录在下面的“手册和原则”一节说明。

容易混淆的技能：

- `/how` 说明代码做什么。`/why` 说明原因。
- `/arena` 给每个子代理同一份任务说明，再合并最好的部分。`/swarm` 把工作分成几份或让子代理比赛，再给出一份报告。
- 在 Kimi Code 中，`/swarm` 是客户端自带的命令。要使用这里的技能，输入 `/skill:swarm`。
- `/interrogate` 评审 diff。`/blast-radius` 寻找 diff 之外会出错的地方，并证明让这次改动安全的那一个事实。
- `/figure-it-out` 设计一次严格的运行。“自主运行”手册让代理把一个任务一直做到满足完成条件。

## 手册和原则

手册是 `/kc-mode` 里面的步骤列表，不是技能，所以没有斜杠命令。在 `/kc-mode` 中，描述任务就会选中一份手册。下面这些说法会直接选中某一份：

- “跟进这个 PR”或“看看 PR 123”会执行“跟进 PR”手册。它会让 PR 达到可以合并的状态，然后停下来。它不会合并。
- “接手这个分支”会执行“继续之前的会话”手册。
- “安全暂停”会执行“安全暂停”手册。
- “运行评测手册”会执行“评测”手册。

[`kc-mode`](../kc-mode/SKILL.md) 的“手册”一节列出了所有手册。[指南第 6 篇](references/guide/06-verify-and-ship.md)介绍怎样创建和跟进 PR。

kcstack 没有专门做计划的技能。对于分多个阶段或多个叠加 PR 的工作，让 `/kc-mode` 做计划，会执行[多阶段计划手册](../kc-mode/playbooks/multi-phase-plan.md)。它只写计划，不动手实现。如果是设计问题，就用“原型”手册或 `/architect`，先用代码找到答案。

原则是只有一条规则的技能，由 `/kc-mode` 读取，并在回复中引用。用户很少直接使用它们，而是用它们的名字来引导代理，例如“按‘用真实结果验证’来做。给我看真实的输出。”输入 `/principle-<name>` 也能加载其中一条。[指南第 8 篇](references/guide/08-principles.md)列出了全部原则。

## 处理出了问题的运行

| 现象 | 解决方法 |
|---|---|
| 几轮之后，代理不再按 kc-mode 工作 | 每个任务都用 `/kc-mode` 开始。 |
| 问题被当成了上一个任务的下一步 | 说“新任务”，或者说明这一轮不需要用 kc-mode。 |
| 新选的模型没有生效 | `~/.agents/kc-mode.md` 对新会话生效。开一个新会话。 |
| 成本比预期高 | 看“初次设置”一节中关于成本的段落。 |
| 某个技能没有自动加载 | 技能在用户输入它或 `/kc-mode` 使用它时才加载，而且 `/kc-mode` 不会使用每个技能。 |
| 并行的代理互相覆盖了文件 | 给每个代理单独的工作树。 |
| 代理跑了一整晚，但什么都没完成 | 完成条件要能判断通过或失败，不能只是一段时间。见[指南第 7 篇](references/guide/07-overnight.md)。 |
| 回复只根据构建通过就说成功了 | 要求看真实的命令、流程、保存的值或性能分析。这就是“用真实结果验证”原则。 |

如果运行偏离了方向，[`references/prompting.md`](references/prompting.md) 有一句话就能纠正的说法。[指南第 10 篇](references/guide/10-recipes-and-pitfalls.md)有更多常见错误和值得复制的提示词。

## 让 kcstack 适应我的习惯

- 用 [`/setup-kcstack`](../setup-kcstack/SKILL.md)，或者直接编辑 `~/.agents/kc-mode.md`，写明怎么选模型、哪些操作要先问你，以及其他习惯。
- 一次会话结束后，用 [`/reflect`](../reflect/SKILL.md) 把其中的经验变成对技能的修改，由用户批准。
- 如果一个技能表现不对，就用单独的 PR 修复它，不要混在当时的功能开发中。
- [评测手册](../kc-mode/playbooks/eval.md)用盲测检验对技能的修改。

[指南第 9 篇](references/guide/09-make-it-yours.md)详细介绍了这些做法。

## 回复

先写答案。最多给一条示例提示词，放在代码块中。如果 [`references/recipes.md`](references/recipes.md) 中有合适的，就从那里改写。然后附上答案所在文件的链接。除非用户要看全部内容，否则保持简短。
