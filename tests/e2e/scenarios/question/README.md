# 模型向用户提问

模型用 AskUserQuestion 提问时，用户选的、填的或者关掉问题的结果，原样交给模型；问答在重启之后还显示在对话里。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `chosen-option-reaches-the-model` | 模型收到用户选的那一项，不含没选的 | #5373 | 契约：工具结果的 JSON 形状 `{"answers":{"<问题>":"<答案>"}}` 是发给模型的格式 |
| `other-answer-reaches-the-model` | 用户不选选项、自己填的文字原样到达模型 | #5373 | 契约，形状同上。ACP 上编辑器用表单里的文本框作答；不支持表单的编辑器（`acp-bare`）排除，权限请求只给选项，没有自填的地方 |
| `several-chosen-options-reach-the-model` | 允许多选的问题里，用户勾的每一项都交给模型，没勾的不出现 | #5079 | 契约，多个答案用 `, ` 连接。ACP 上编辑器用表单（`elicitation/create`）作答；不支持表单的编辑器（`acp-bare`）排除，权限请求一次只带一个选项 |
| `questions-asked-together-each-get-their-answer` | 模型一次问三个问题，用户逐个选完一起提交。每个问题对上自己的答案，重启后三个问题都还在 | 延伸 #5373 的单个问题 | 契约，形状同上，几个答案在同一个 JSON 里。没有表单的编辑器（`acp-bare`）逐题收到权限请求，答完最后一题才回传模型 |
| `dismissed-question-tells-the-model` | 用户关掉问题时，模型被告知没有回答 | #5373 | 契约：`{"answers":{},"note":"User dismissed the question without answering."}` 是发给模型的文字 |
| `answered-question-stays-after-restart` | 重启后，回答过的问题仍显示在对话里 | #5623，迁自旧 Desktop journey | 契约 |
| `dismissed-question-stays-after-restart` | 重启后，被关掉的问题仍显示在对话里 | #5623 | 契约。TUI 排除是现状：TUI 关掉的问题只显示「已关闭」，不显示问题本身 |
| `number-keys-pick-the-answers` | 用数字键选答案、Enter 提交，单选和多选都把选中的选项原样交给模型 | #6818 | 契约 |

## 不在这里

- 问题面板的样式和选项数量上限：不进 E2E。

## 红了先看

- 工具结果的 JSON 变了：这是发给模型的格式，先确认是不是有意改的，再同步改这里和 `tests/e2e/AGENTS.md` 里写的形状。
