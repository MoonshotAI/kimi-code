# 模型与思考强度

用户在界面上切换的模型和思考强度，真的出现在下一次发给模型服务的请求里，而不是只改了界面上的显示。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `switched-model-and-thinking-reach-the-request` | 切到第二个模型、把思考强度设为 low 后，下一次请求的模型名和 `thinking` 字段跟着变；切换前的请求是关闭思考 | #5623，迁自旧 Desktop journey | 契约：请求里的模型名和思考设置。造景：第二个模型的名字、窗口大小、支持的强度列表 |

## 不在这里

- 切换模型、改思考强度对缓存前缀的影响：`cache/switching-to-another-model-and-back-keeps-the-prefix`、`cache/thinking-effort-change-breaks-only-the-model-settings`。
- 配置里的模型被删掉后打开会话：`config/session-whose-model-was-removed-reopens`。

## 红了先看

- `thinking` 字段形状变了：先确认是不是供应商协议有意改了（这是请求格式，算契约），再决定改不改断言。
