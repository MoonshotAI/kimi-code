# 模型与思考强度

用户在界面上切换的模型和思考强度、给子 agent 选的模型、自己添加的服务商，真的出现在下一次发给模型服务的请求里，而不是只改了界面上的显示。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `edited-provider-keeps-then-replaces-its-key` | 在设置里只改服务商显示名，原密钥仍能对话。再替换密钥并重开，模型收到新密钥和之前的对话 | 扩展 #5981 的新增与删除场景，补 06 | 只在有编辑表单的 Desktop、Web 上运行。核对三次请求的模型和认证头，使用测试密钥。 |
| `custom-headers-follow-the-selected-provider` | 修改配置并重启，切换服务商后两轮对话都带上该服务商的自定义请求头，切回后不再携带。四轮请求都不带设备身份头 | 扩展 #5981 的服务商请求验证，补 G21 | 契约见[配置文件](../../../../docs/zh/configuration/config-files.md)和[供应商](../../../../docs/zh/configuration/providers.md#kimi)。Kimi 和 OpenAI 两种协议使用同一个自定义地址，用实际请求的模型和请求头区分。 |
| `custom-provider-answers-until-deleted` | 在设置里加一个 OpenAI 兼容的服务商并选它的模型后，请求发到这个服务商、带用户填的密钥、不带设备 ID 和主机名这类身份头；重启后服务商、密钥和选中的模型都还在；删掉服务商后发消息，先要求选模型、什么也不发，选回默认模型后这条消息发给默认模型 | #5981，迁自旧 Desktop `settings-providers` | 契约：请求里的模型和 `Authorization`、不带身份头、删掉后不发请求。现状：只在 Desktop 和 Web 上有填表添加服务商的入口，选模型对话框的取消会把文字放回输入框。造景：服务商和模型的名字、密钥、上下文大小（要远大于 5 万：引擎给输出预留 5 万 token，太小的模型第二轮就会自动压缩） |
| `logged-out-provider-is-gone-and-the-session-moves-on` | TUI 用 `/logout` 移除用 API key 配置的服务商后，会话换模型接着聊，重启后历史还在，请求不再带它的密钥 | #76 | 契约。退出套餐账户在 `account/` |
| `editor-resume-keeps-the-configured-subagent-model` | ACP 编辑器接回会话后再派一个子任务，仍使用配置的子模型和思考强度，主会话模型不变 | 延伸 #3192 和 #3903 的子模型配置 | 契约。ACP 走 session/resume，不依赖设置面板。配置段的高强度应覆盖模型默认的低强度，结果交回主会话 |
| `subagents-use-the-model-picked-for-them` | 用户在设置里把子 agent 的模型换成第二个模型后，主 agent 起的子 agent 的请求发给第二个模型，主 agent 的请求还用原来的模型；重启后再起子 agent，还是第二个模型 | #6091 | 契约：子 agent 请求里的模型名、主 agent 不受影响、重启后选择还在。现状：TUI 用 `/secondary-model`，Desktop 和 Web 在设置的 `Agent & Sessions` 页，选完模型还要选思考强度才提交。ACP 排除：编辑器只能选会话本身的模型。造景：第二个模型的名字和显示名、子 agent 的提示和回复 |
| `switched-model-and-thinking-reach-the-request` | 切到第二个模型、把思考强度设为 low 后，下一次请求的模型名和 `thinking` 字段跟着变；切换前的请求是关闭思考 | #5623，迁自旧 Desktop journey | 契约：请求里的模型名和思考设置。造景：第二个模型的名字、窗口大小、支持的强度列表 |
| `model-switched-during-a-turn-answers-the-next-message` | 模型正在跑工具、回合还没完，用户换了模型：这个回合剩下的请求仍发给原来的模型，下一条消息发给新模型；重启后还是新模型 | #4621，补「回答进行中」这一段 | 契约：换模型从下一回合生效。引擎内的切换由 `turns.test.ts` 守，这里守四个面把用户的选择在回合进行中交到引擎的那一段 |
| `model-switched-for-one-session-is-not-the-default` | TUI 用 `Alt+S` 只在本会话切换模型：重启后回到这个会话仍用它，另开的终端用默认模型 | #1020 | 契约：不写成默认。同一个终端里 `/new` 会沿用当前模型，这是现状，场景不检查 |
| `account-model-switch-asks-first` | 登录 Kimi 账号的用户聊到一半，从 K3.2 Flash 换到 K3.1 Pro 时，产品先问：选「取消」继续用原模型；选「压缩后继续」由原模型先压缩一次，新模型接着摘要回答；选「直接继续」把原样的历史交给新模型。换回 Flash 不问 | 官方服务一直在下发这份配置，E2E 的假服务里没有，弹窗从没出现过 | 契约：三个选项各自的结果。造景：问不问和提示文字来自官方服务 2026-12-30 下发的 `model_switch_confirm`，服务改了规则就更新 `packages/testkit/src/services/kimi-configs.ts` 和这里的提示文字 |
| `account-effort-switch-asks-first` | 登录 Kimi 账号的用户在新会话里把思考强度调到 Max、在聊过的会话里改成任何强度，产品都先问：取消就保持原强度，确认后下一次请求才用新强度 | 同上 | 契约：取消不改，确认才改。造景：规则和提示文字来自官方服务下发的 `effort_switch_confirm`。提示文字只查前半句，因为终端窄的时候会截掉末尾 |

## 不在这里

- 切换模型、改思考强度对缓存前缀的影响：`cache/switching-to-another-model-and-back-keeps-the-prefix`、`cache/thinking-effort-change-breaks-only-the-model-settings`。
- 配置里的模型被删掉后打开会话：`config/session-whose-model-was-removed-reopens`。
- 添加服务商表单的校验（名字、密钥、地址、上下文大小）和改名只改显示名、不改服务商 ID：`apps/desktop/tests/renderer/core/providerForm.test.ts`。

## 红了先看

- `thinking` 字段形状变了：先确认是不是供应商协议有意改了（这是请求格式，算契约），再决定改不改断言。
- 自定义地址收到设备 ID、主机名等自动附加的身份头时，检查 `packages/agent-core-v2/src/features/providerCatalog/catalog/providerCatalogService.ts` 的 `resolveOutboundHeaders()`。同时核对服务商类型和模型最终使用的地址。六个设备身份头不含请求元数据 `x-msh-client-metadata`。
