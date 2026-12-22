# 不同协议的模型

用户把模型换成 Anthropic 或 Google 协议的服务，或在两种协议之间切换时，带工具的对话、重启、压缩照常进行。假模型按真服务的规矩检查每个请求，不合规矩就返回 400，所以这里的每个场景都在验证产品发出的请求会被接受。规则和出处见 [testkit 说明](../../../../packages/testkit/README.md)。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `tools-and-follow-up-after-restart` | 一步里同时读图片和文件，再编辑，重启后继续调用工具。Anthropic 和 Google 各一遍 | 守 #6716（隐藏的思考块原样发回）、#4827（Gemini 的签名和工具图片） | 契约：请求都被接受，签名、图片和文件内容重启后仍在 |
| `follow-up-after-compaction` | 手动压缩后从摘要接着调用工具，再追问一次。Anthropic 和 Google 各一遍 | 延伸 #5423 的压缩场景 | 契约：压缩前的工具结果不单独留下，新一步的签名照常发回 |
| `switching-between-protocols-midway` | 带着工具历史从 Anthropic 或 Google 模型切到 Kimi 模型，再切回来 | 延伸 #5623 的切换场景 | 契约：每次切换后的请求都被接受，工具结果一个不少。造景：先改配置再重启，加上第二个服务商 |
| `tool-with-a-complex-schema-is-accepted` | MCP 工具的参数用了联合、引用和混合取值，Kimi 模型接受并能调用 | 守 #5761、#6273 | 契约：带这个工具的请求被接受。造景：联合和类型写在同一层 |

## 不在这里

- 每种协议的单条转换规则：`packages/core/test/llm/`。
- 每条拒绝规则本身：`packages/testkit/test/acceptance.test.ts`。
- 只换模型名和思考强度：[`model/`](../model/README.md)。

## 红了先看

- 界面出现服务的 400 原文，或收尾报 `which Anthropic rejects`、`which Gemini rejects`、`which Kimi rejects`：产品发出了真服务会拒绝的请求。先看报告里的消息位置，不要放宽规则；要改规则，先找到官方文档或真实报错。
