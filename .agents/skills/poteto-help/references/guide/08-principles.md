# 用原则的名字来引导

pstack 有 24 条原则，每一条都是一个单独的技能。`/poteto-mode` 在每个多步骤任务开始时读取它们的索引，使用和任务有关的原则，并在回复中写明用了哪一条、它改变了哪个决定。

你不需要直接运行原则，只需要用它们的名字来引导代理。每个名字都对应一条代理已经读过的完整规则，所以一句话就能比一段说明更准确地纠正方向。

## 实际的用法

假设代理准备在三个已有的适配器上再加一个：

```text
按“先删后加”来做。先删除过时的适配器，再设计剩下的部分。
```

假设代理因为构建通过了就说成功：

```text
按“用真实结果验证”来做。运行真实的导入流程，给我看写入的记录。
```

假设两个并行的尝试准备写同一个分支：

```text
先避免共享，再考虑串行。给每个尝试单独的工作树，不要用锁。
```

这些话有效，是因为背后的规则很具体。代理仍然要在回复中说明，这条规则改变了哪个决定。如果只提到原则，却没有对应的决定，说明代理只是说出了名字，并没有真的使用它。

## 24 条原则简介

核心原则决定要做多少，以及什么时候重新考虑设计：

- [最小改动](../../../principle-laziness-protocol/SKILL.md)：优先删除代码，用最小的改动解决问题。
- [先设计数据结构](../../../principle-foundational-thinking/SKILL.md)：写逻辑之前，先选好核心的数据结构。
- [从基本前提重新设计](../../../principle-redesign-from-first-principles/SKILL.md)：加入新需求时，假设第一天就有这个需求。
- [验证前提](../../../principle-attack-the-premise/SKILL.md)：两次或更多次失败的修复依赖同一个前提时，写下这个前提，在下一次修复之前直接验证它。
- [先删后加](../../../principle-subtract-before-you-add/SKILL.md)：先删除没用的东西，再在上面增加内容。
- [减少读者的负担](../../../principle-minimize-reader-load/SKILL.md)：减少代码的层数，以及读者要记住的隐藏状态。
- [以最终状态为目标](../../../principle-outcome-oriented-execution/SKILL.md)：重写时朝目标设计改，不保留以后要删的兼容状态。
- [用户体验优先](../../../principle-experience-first/SKILL.md)：用户得到的结果，比容易实现更重要。
- [先做多个原型，再选方案](../../../principle-exhaust-the-design-space/SKILL.md)：没有先例时，先做两三个不同的原型。
- [写工具来完成工作](../../../principle-build-the-lever/SKILL.md)：写一个脚本来完成或证明工作，让审阅者可以重新运行。如果代理总是手工做同一件事，就让它写出自己想要的工具或技能。如果脚本每次都能用同样的方法完成一个步骤，就用脚本，把需要判断的工作留给代理。

架构原则决定状态、校验和兼容代码放在哪里：

- [用数据结构表达业务规则](../../../principle-model-the-domain/SKILL.md)：把重复的规则写进一个结构，不要分散在各处的条件判断里。
- [只在系统边界校验数据](../../../principle-boundary-discipline/SKILL.md)：在边界校验，内部代码信任类型。
- [用类型防止错误](../../../principle-type-system-discipline/SKILL.md)：让非法状态无法表示。
- [操作要幂等](../../../principle-make-operations-idempotent/SKILL.md)：不管重试几次，最后的状态都一样。
- [迁移调用方，然后删除旧接口](../../../principle-migrate-callers-then-delete-legacy-apis/SKILL.md)：在同一轮改动中完成迁移和删除。
- [先避免共享，再考虑串行](../../../principle-separate-before-serializing-shared-state/SKILL.md)：先去掉共享，再考虑协调。

验证原则说明什么才算证明：

- [用真实结果验证](../../../principle-prove-it-works/SKILL.md)：检查真实的产物，不看间接的迹象。
- [修复根本原因](../../../principle-fix-root-causes/SKILL.md)：改代码之前，先复现并找到原因。
- [分成可以单独验证的小步骤](../../../principle-sequence-verifiable-units/SKILL.md)：每个小单元都以一次检查结束，再开始下一个。
- [测试行为，不测试实现](../../../principle-test-behavior-not-implementation/SKILL.md)：断言使用者能看到的结果。这样，行为出错时测试会失败，只改内部实现时测试仍然通过。
- [先解释数字，再使用数字](../../../principle-explain-the-number/SKILL.md)：在相信或报告一个数字之前，说出是什么限制了它，并排除它测到了别的东西。[`/benchmark-checklist`](../../../benchmark-checklist/SKILL.md) 把它变成七个问题，用实际运行的结果来回答。

分工原则让并行的工作保持有序：

- [节省上下文](../../../principle-guard-the-context-window/SKILL.md)：把大量的阅读交给子代理，主会话只保留结论。
- [可以撤销的操作，不用等用户确认](../../../principle-never-block-on-the-human/SKILL.md)：可以撤销的工作直接做，再把结果给用户看。

还有一条关于持续改进的原则：

- [把重复的说明做成检查](../../../principle-encode-lessons-in-structure/SKILL.md)：同一条建议说了两次，就把它做成 lint、检查或脚本。[`/correct`](../../../correct/SKILL.md) 把它用在整个仓库上，见[让它适应你](./09-make-it-yours.md#用-correct-改进环境)。

不需要背下来。现在先快速看一遍，以后发现代理做了某件事，而这里的某条原则本来可以避免时，再回来看。这样就能慢慢记住这些名字。

下一篇：[让它适应你](./09-make-it-yours.md)。
