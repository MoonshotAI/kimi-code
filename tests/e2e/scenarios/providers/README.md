# 不同协议的模型

用户把模型换成 Anthropic、Google 或 OpenAI Responses 协议的服务，或在两种协议之间切换时，带工具的对话、重启、压缩照常进行。假模型按真服务的规矩检查每个请求，不合规矩就返回 400，所以这里的每个场景都在验证产品发出的请求会被接受。规则和出处见 [testkit 说明](../../../../packages/testkit/README.md)。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `tools-and-follow-up-after-restart` | 一步里同时读图片和文件，再编辑，重启后继续调用工具。Kimi、Anthropic、Google 和 OpenAI Responses 各一遍 | 守 #6716（隐藏的思考块原样发回）、#4827（Gemini 的签名和工具图片）、#5097（Kimi 收到工具图片）、#5986（重启后的大图）、#5268（工具参数逐字节不变） | 契约：请求都被接受，签名、图片和文件内容重启后仍在；重启后界面上的上下文用量和窗口大小与模型报的一致（终端底栏回合结束后显示的是上一个回答的用量，修好前只在重启后核对） |
| `tool-calls-in-the-shapes-gateways-send` | OpenAI 兼容网关用不同写法流式返回工具调用：重复或留空的 ID、名字晚到、没有序号、并行调用交错、用 `stop` 收尾。每个调用只执行一次，参数不串 | 守 #4584 | 契约：看磁盘上的日志和历史里的调用。造景：两个回合用同一个调用 ID |
| `reasoning-a-gateway-sends-twice-is-kept-once` | 网关把同一段思考放在两个字段里，产品只发回一份，重启后也一样 | 守 #3928 | 契约：只用 `reasoning_content` 发回一份 |
| `cached-tokens-count-once-towards-the-context` | 缓存命中的 token 只算一次：用到一半多不压缩，快满时压缩。三种协议各一遍 | 延伸 #6657 | 契约：压缩恰好一次。造景：用量由假模型报告，Anthropic 的输入量不含缓存，另两家包含 |
| `follow-up-after-compaction` | 手动压缩后从摘要接着调用工具，再追问一次。Anthropic、Google 和 OpenAI Responses 各一遍 | 延伸 #5423 的压缩场景 | 契约：压缩前的工具结果不单独留下，新一步的签名照常发回 |
| `switching-between-protocols-midway` | 带着工具历史从 Anthropic、Google 或 OpenAI Responses 模型切到 Kimi 模型，再切回来 | 延伸 #5623 的切换场景 | 契约：每次切换后的请求都被接受，工具结果一个不少。造景：先改配置再重启，加上第二个服务商 |
| `stopping-a-reply-ends-the-request` | 用户停下正在写的回复，模型服务那头的连接也断开，不再继续生成；追问照常回答。Kimi、Anthropic 和 Google 各一遍 | 守 #5377 | 契约：请求以取消结束。造景：回复停在第二段文字前 |
| `blank-text-in-the-history-is-not-sent` | 模型在工具调用前只写了空行，之后的对话、压缩和追问都被接受。Kimi、Anthropic 和 Google 各一遍 | 守 #5238 | 契约：每个请求都被接受 |
| `linked-image-from-a-tool-does-not-block-the-conversation` | MCP 工具返回一个下载不了的图片链接，对话继续，重启后也继续 | 守 #6272 | 契约：请求都被接受，模型看得到链接。造景：链接指向本机没人监听的端口 |
| `long-videos-do-not-block-the-conversation` | 两段视频合计超过 Kimi 的 500 秒上限后，对话继续，重启后也继续 | 守 #6505 | 契约：请求都被接受，新的一段留下。造景：只有文件头的 300 秒 MP4 |
| `compaction-asks-for-no-more-than-the-model-can-write` | 用户在 Claude 模型上手动压缩长对话，请求的输出长度不超过模型上限，压缩后接着聊 | 守 #5096 | 契约：压缩一次就被接受。改成自动压缩会漏：那时剩余窗口已经把申请量压到上限以下 |
| `tool-with-a-complex-schema-is-accepted` | MCP 工具的参数用了联合、引用和混合取值，Kimi 模型接受并能调用 | 守 #5761、#6273 | 契约：带这个工具的请求被接受。造景：联合和类型写在同一层 |

## 不在这里

- OpenAI Responses 只跑带工具、压缩、切换和超长这四组。其余几组查的是重试、停止和计数，各协议共用一套代码。
- 每种协议的单条转换规则：`packages/core/test/llm/`。
- 每条拒绝规则本身：`packages/testkit/test/acceptance.test.ts`。
- 只换模型名和思考强度：[`model/`](../model/README.md)。

## 红了先看

- 界面出现服务的 400 原文，或收尾报 `which Anthropic rejects`、`which Gemini rejects`、`which Kimi rejects`：产品发出了真服务会拒绝的请求。先看报告里的消息位置，不要放宽规则；要改规则，先找到官方文档或真实报错。
