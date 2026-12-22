---
name: show-me-your-work
description: "为运行时间长或无人值守的工作保留可以审查的决策记录：一份 TSV 日志，每个决定一行（做了什么、为什么、证据、结果）。默认只保留在本地。审阅者需要看记录才能相信结果时，才提交进仓库。下面任何一种情况都可以使用：用户输入 /show-me-your-work，工作是自主运行的，工作分多个阶段，或者用户离开后再来审查。"
disable-model-invocation: true
---

# 决策日志

只保留一份正式的日志。

## 格式

一个 TSV 文件，每个决定一行。每个单元格只有一行文字。证据写它的位置，不写大段文字。

复制 `references/decision-log-template.tsv`（只有表头）来开始一份新日志。各列是：

- **ts。** ISO8601 时间。
- **phase。** 所属的阶段或工作内容。
- **decision。** 选了什么或做了什么，一行。
- **why。** 用普通的话写原因。如果某条原则影响了这个决定，直接说出意思，不要只写原则的名字。
- **evidence。** 能证明它的链接或路径：提交 SHA、PR 编号、`file:line`，或者产物、跟踪记录、截图的路径。不要写成一段话。
- **result。** 结果，或者完成条件的状态：`tests green`、`reverted`、`pixel-diff 0`、`INCONCLUSIVE`、`open`。

下面是一个例子。文字很普通，审阅者一眼就能看懂。

```
ts	phase	decision	why	evidence	result
2026-05-24T09:02:00Z	frame	counted the work first, about 100 components and roughly 75 hours	wanted to know the size before starting a long run	commit 3a9f1c2	found 5 things to sort out before starting
2026-05-24T09:40:00Z	harness	took screenshots of the old version before changing anything	so we can compare old against new and catch any visual change	scripts/snapshot.sh, baseline/	saved 120 reference screenshots
2026-05-24T11:15:00Z	widget	moved the widget styles over without changing how it looks	keep the change small and the result identical	commit 7c21e0a, pixel-diff 0	looks identical, tests pass
2026-05-24T12:30:00Z	widget	threw out a helper's work because its screenshots were blank	checked the real files instead of trusting its summary	worktree reset	reverted, tightened the instructions for next time
```

## 写一行记录

像告诉同事你做了什么一样写每一条。用普通的词，写具体的动作，不要写 AI 腔和抽象的术语（**unslop** 技能也适用于日志文字）。

使用脚本 `scripts/log.sh <logfile> <phase> <decision> <why> <evidence> <result>`。它会写入 `ts`，第一次使用时写入表头，去掉多余的制表符和换行，并在以 `=`、`+`、`-` 或 `@` 开头的单元格前面加一个单引号。直接用 `printf` 追加一行也可以，但如果单元格的内容是生成的或来自用户，要注意同样的字符。

记录决定和检查点，不要记录每个动作：选了哪条路，完成了一个单元以及它的验证结果，改变方向或撤销以及原因，发现了阻碍，修好了一个检查。如果是循环运行，每次循环写一行。很小的、显而易见的事不用写。

一次运行是指一个代理会话，包括它后面的轮次和对它的总结。接手的代理、替换的代理或新的会话，都是新的运行。如果一次运行往已经有内容的日志里追加记录，它写的第一行的 phase 是 `start`。其他运行写了 `start` 行之后，它再写的第一行也是 `start`。所以，一次运行在后面的轮次回到日志时，要先读最后几行，看看有没有其他运行写过。`start` 行写明在它之前、不是由这次运行写的那些行的 `ts` 范围，它的 evidence 写明当前这次运行的标识，例如代理 ID。`start` 只用于这个目的。

## 放在哪里

日志默认是工作过程中的产物，不提交。放在工作目录的 `decisions.tsv`。如果同时进行几项工作，就放在 `.audit/<task-slug>.tsv`。不要加入 git。

只有工作很大、审阅者需要看记录才能相信结果时，才提交它。

## 规则

- 只追加，不修改。决定错了，就新加一行来取代它。不要修改或删除历史记录。
- 优先使用已提交的脚本生成的证据，而不是临时手工做的（见 **principle-encode-lessons-in-structure** 技能）。

## 对照会话记录检查日志

运行结束、交付之前，检查日志写的是不是事实。在当前工作区的 `agent-transcripts/` 目录中，阅读这次运行的会话记录（系统提示词里有路径）。不要用通配符搜索 `~/.cursor/projects/*/`，那样会读到无关的私人对话。把这次运行写的行和实际发生的事逐行对照。每一段记录从这次运行的一个 `start` 行开始，如果日志是这次运行创建的，就从第一行开始。每一段到其他运行的下一个 `start` 行为止。

- 检查每一行是否对应一个真实的决定或动作。
- 检查每一行的证据能不能找到，并且确实能说明这一行的内容。
- 如果某次选择、改变方向或放弃的方案影响了工作，却没有记录，就是遗漏。补上它。

要改的是日志，不是事实。检查时不修改也不删除任何一行，即使那一行是编造的。如果一行记录的不是真实的决定或动作，或者它的内容或证据有错，就新加一行取代它，写明实际发生了什么，并给出能找到的证据位置。这次检查不包括其他运行写的行。如果这次运行自己的工作说明其中某一行有错，就像处理其他错误决定一样，新加一行取代它。

## 由另一个模型评审日志

交付之前，启动一个子代理。它的模型和做这项工作的模型，要来自不同的厂商。自己评审自己不能代替这一步。子代理阅读决策日志和这次运行的会话记录，然后指出用户应该注意的地方。它不重做工作，只查找不够好或有风险的地方。按 **poteto-mode** 技能的“子代理”一节，为每个子代理选择推理档位。

- 证据不足或没有证据的决定。
- 被跳过的验证，或者声称做过、但会话记录中没有证据的验证。
- 事后看有风险的选择（过早、扩大了范围、只掩盖了现象）。
- 用户快速浏览时会漏掉的其他遗漏。

只要一次运行留下了记录，它的每次回复最后都要有“注意事项”一节。第一行单独写评审模型（`reviewed by <model>`），然后列出每个问题，指明对应的行或时刻。可以写“没有问题”，但不能只写模型名称。

## 审查日志

从上往下读，打开证据的位置，抽查几条。GitHub 会把提交的 TSV 显示成表格。在终端里可以用 `column -s$'\t' -t decisions.tsv` 查看。

## 在其他技能中使用

其他技能需要决策记录时，使用这个技能，不要自己另做一套。只写它的名字，格式由它决定，不要重复列出各列。
