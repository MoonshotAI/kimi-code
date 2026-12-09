# 配置文件

Kimi Code CLI 的长期偏好都写在 `~/.kimi-code/` 下的 TOML 文件里：运行时设置放 `config.toml`，终端界面偏好放配套的 `tui.toml`。

## 配置文件位置

CLI 从 `~/.kimi-code/config.toml` 读取配置，首次运行时自动创建。如需把数据目录迁移到别处，可用 `KIMI_CODE_HOME` 环境变量覆盖：

```sh
export KIMI_CODE_HOME=/path/to/kimi-home
```

此时配置文件路径变为 `$KIMI_CODE_HOME/config.toml`。无论目录在哪里，文件名固定是 `config.toml`。

::: tip
TOML 字段名一律用下划线（snake_case），如 `default_model`、`max_context_size`。字段名里若含 `.`，需用引号包住，例如 `[models."gpt-4.1"]`；否则 TOML 会把 `.` 解释为嵌套表分隔符。
:::

## 完整示例

以下示例覆盖最常用的配置项，可直接复制后按需修改：

```toml
default_model = "kimi-code/k3"
default_permission_mode = "manual"
default_plan_mode = false
merge_all_available_skills = true
telemetry = true

[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.kimi.com/coding/v1"
api_key = ""

[models."kimi-code/k3"]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
display_name = "K3"
support_efforts = [ "low", "high", "max" ]
default_effort = "max"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]

[models."kimi-code/kimi-for-coding-highspeed"]
provider = "managed:kimi-code"
model = "kimi-for-coding-highspeed"
max_context_size = 262144
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]

[thinking]
enabled = true
effort = "high"
keep = "all"

[loop_control]
max_attempts_per_step = 10
reserved_context_size = 50000

[task]
max_running_tasks = 4
keep_alive_on_exit = false

[services.moonshot_search]
base_url = "https://api.kimi.com/coding/v1/search"
api_key = ""

[services.moonshot_fetch]
base_url = "https://api.kimi.com/coding/v1/fetch"
api_key = ""

[[permission.rules]]
decision = "allow"
pattern = "Read"

[[permission.rules]]
decision = "deny"
pattern = "Bash(rm -rf*)"

[[hooks]]
event = "PreToolUse"
matcher = "Bash"
command = "bun ~/.kimi-code/hooks/check-bash.mjs"
timeout = 5
```

## 顶层字段

配置文件里的字段分两类：**顶层标量**直接控制默认行为，**嵌套表**（`providers`、`models`、`thinking` 等）各有独立结构，在下文各节单独说明。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `default_model` | `string` | — | 默认模型别名，必须在 `models` 中定义 |
| `default_permission_mode` | `string` | `manual` | 新会话的默认权限模式，可选 `yolo` / `auto`，见 [交互与权限](../guides/interaction.md#三种权限模式) |
| `default_plan_mode` | `boolean` | `false` | 新会话是否默认以 [Plan 模式](../guides/interaction.md#plan-模式)启动。非交互模式（`kimi -p`）下不生效 |
| `merge_all_available_skills` | `boolean` | `true` | 是否合并所有目录中的 Agent Skills |
| `extra_skill_dirs` | `array<string>` | — | 额外 Skill 搜索目录，叠加到默认目录之上 |
| `extra_agent_dirs` | `array<string>` | — | 额外自定义 Agent 搜索目录，叠加到默认目录之上 |
| `builtin_product_skills` | `boolean` | `true` | 是否向模型提供介绍 Kimi Code 自身的内置 Skills |
| `telemetry` | `boolean` | `true` | 是否启用匿名遥测；显式设为 `false` 时关闭 |
| `auto_session_title` | `boolean` | `true` | 是否允许客户端自动生成会话标题；显式设为 `false` 时关闭 |
| `disable_feedback_survey` | `boolean` | `false` | 关闭 CLI 和桌面端偶尔出现的会话评分提示 |
| [`providers`](#providers) | `table` | `{}` | API 供应商表 |
| [`models`](#models) | `table` | — | 模型别名表 |
| [`secondary_model`](#secondary-model) | `table` | — | subagent 模型池与默认绑定 |
| [`advisor`](#advisor) | `table` | — | 顾问模式配置（独立评审模型的开关、别名与推理强度） |
| [`prompt_optimizer`](#prompt-optimizer) | `table` | — | Ctrl+P 重写的思考等级与时间预算 |
| [`thinking`](#thinking) | `table` | — | Thinking 模式默认参数 |
| [`loop_control`](#loop-control) | `table` | — | Agent 循环控制参数 |
| [`token_counting`](#token-counting) | `table` | — | 对外上报的上下文 token 计数策略 |
| [`task`](#task) | `table` | — | 后台任务运行参数（旧名 `[background]`） |
| [`subagent`](#subagent) | `table` | — | `Agent` subagent 运行参数 |
| [`subagent_backend`](#subagent-backend) | `table` | — | 实验性外部 subagent 后端 |
| [`swarm`](#swarm) | `table` | — | `AgentSwarm` subagent 运行参数 |
| [`mcp`](#mcp) | `table` | — | MCP 全局连接与工具调用超时 |
| [`tools`](#tools) | `table` | — | 全局工具开关 |
| [`image`](#image) | `table` | — | 图片压缩参数 |
| [`read`](#read) | `table` | — | `Read` 工具字符额度 |
| [`database`](#database) | `table` | — | 会话索引与搜索背后的嵌入式存储引擎 |
| [`watch`](#watch) | `table` | — | 配置与工作区文件的文件系统 watch |
| [`llm_requester`](#llm-requester) | `table` | — | 单次 LLM 请求体的字节预算 |
| [`model_catalog`](#model-catalog) | `table` | — | 供应商模型目录的刷新计划 |
| [`model_overrides`](#model-overrides) | `table` | — | 作用于每次请求的默认采样与生成长度上限 |
| [`operationLog`](#operationlog) | `table` | — | Operation Log 保留上限 |
| [`experimental`](#experimental) | `table` | — | 实验功能 flag 的持久化覆盖 |
| [`services`](#services) | `table` | — | 内置外部服务配置 |
| [`github`](#github) | `table` | — | 内置 GitHub 工具 |
| [`github_proxy`](#github_proxy) | `table` | — | 只对 GitHub 流量生效的代理与镜像加速 |
| [`permission`](#permission) | `table` | — | 初始权限规则 |
| [`environments`](#environments) | `table` | — | 远程环境声明 |
| [`hooks`](../customization/hooks.md) | `array<table>` | — | 生命周期 hook |
| [`identity`](#identity) | `table` | — | 自定义 Agent 身份 |

## `providers`

`providers` 表的每一项定义一个 API 供应商，以唯一名称为 key。CLI 只从这里读取凭证，**不会**从 shell 环境变量自动取后备值。在终端里 `export KIMI_API_KEY` 不会让供应商自动获得密钥，必须显式写在配置文件里，或者用 `api_key_env` 指定一个变量名（详见[配置覆盖](./overrides.md#供应商凭证)）。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `type` | `string` | 是 | 供应商类型：`kimi`、`anthropic`、`openai`、`openai_responses`、`bedrock`、`google-genai`、`vertexai` |
| `display_name` | `string` | 否 | 在桌面端、Web、TUI 和 VS Code 中显示的名称，未设时显示 key。在桌面端设置里给供应商改名只会修改它，key 和模型别名保持不变 |
| `model_source` | `string` | 否 | 该供应商的模型列表来源：`static`、`discover` 或 `oauth-catalog`。由 CLI 在添加供应商时写入，通常无需手写 |
| `api_key` | `string` | 否 | API 密钥，明文写在配置文件里 |
| `api_key_env` | `string` | 否 | 指定一个 shell 环境变量名，从该变量读取 API 密钥，密钥不写入配置文件；每次请求时读取。与 `api_key`、`oauth` 互斥；变量未设置或为空时请求报错并指明变量名 |
| `base_url` | `string` | 否 | API 基础 URL |
| `search_url` | `string` | 否 | 该供应商下模型使用的可选 `WebSearch` 端点 URL（携带该供应商的凭证鉴权） |
| `feedback_url` | `string` | 否 | 该供应商下模型使用的可选 `/feedback` 端点 URL（携带该供应商的凭证鉴权） |
| `default_model` | `string` | 否 | 该供应商默认选用的模型别名。由 CLI 在添加供应商时写入 |
| `oauth` | `table` | 否 | OAuth 凭据引用（`storage`、`key`，以及可选的 `oauth_host`），由登录流程自动注入，通常无需手写 |
| `env` | `table<string, string>` | 否 | 供应商凭证的备用来源，见 `env` 子表 |
| `custom_headers` | `table<string, string>` | 否 | 每次请求附加的自定义 HTTP 头 |
| `tool_message_conversion` | `string` | 否 | 工具结果的上线格式：`extract_text` 把工具结果压成纯文本，`keep_parts` 保留结构化内容块。默认由协议决定（`openai_responses` 发结构化内容块，`openai` 发纯文本）；当上游只接受其中一种形状时用这个键对齐 |
| `source` | `table` | 否 | 从自定义 registry 导入的供应商的记账信息（registry 地址等），由 CLI 写入，不应手动编辑 |

**`env` 子表**：可以把供应商惯用的键名（如 `KIMI_API_KEY`）写在 `[providers.<name>.env]` 里，作为 `api_key` / `base_url` 的备用来源。这个子表**只在配置文件里读取**，不会修改 shell 环境：

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

优先级：`api_key` 或 `api_key_env`（互斥替代项，只能设置其中一个）> `env` 子表键（两者都不存在时才读）> 全部缺失时启动报错。刷新 `/models` 时，声明的变量未设置或为空的供应商会被记为失败，不影响其他供应商。

## `models`

`models` 表的每一项定义一个模型别名（即 `default_model` 或 `-m` 参数里使用的名称），以唯一名称为 key。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `provider_id` | `string` | 否 | 该模型所属的供应商 id，是 `provider` 的另一种写法，由 catalog 导入写入 |
| `provider` | `string` | 是 | 使用的供应商名称，必须在 `providers` 中定义 |
| `model` | `string` | 是 | 调用 API 时实际传给服务端的模型 ID |
| `name` | `string` | 否 | 线上发送的模型名，未设时回退到 `model` |
| `aliases` | `array<string>` | 否 | 同样能解析到本条目的其他名称 |
| `api_key` | `string` | 否 | 模型级 API 密钥，覆盖供应商的密钥；与 `oauth` 互斥 |
| `oauth` | `table` | 否 | 模型级 OAuth 凭据引用，结构同 `providers.*.oauth` |
| `protocol` | `string` | 否 | 与端点通信所用的协议：`anthropic`、`openai`、`openai_responses`、`google-genai` 或 `antigravity`。模型未声明 `provider` 时必填 |
| `max_context_size` | `integer` | 是 | 最大上下文长度（token 数），必须 ≥ 1 |
| `max_input_size` | `integer` | 否 | 模型声明的单次请求输入上限；压缩、溢出检查与用量比率优先使用它，补全预算仍用总窗口 |
| `max_output_size` | `integer` | 否 | 单次请求的输出 token 上限（对应 `max_tokens`），所有协议都会把它作为单次输出上限编码到线上 |
| `capabilities` | `array<string>` | 否 | 显式追加的能力标签：`thinking`、`always_thinking`、`image_in`、`video_in`、`audio_in`、`tool_use`、`dynamically_loaded_tools`，只能追加不能移除 |
| `support_efforts` | `array<string>` | 否 | 模型接受的 Thinking 档位；解析时配置值不受支持会回落到模型的 `default_effort` 并同步给 UI；选列表外的值会报错，managed 刷新会改写（固定请用 overrides） |
| `default_effort` | `string` | 否 | 模型的默认 Thinking 档位；managed/open-platform 刷新可能改写，固定请用 [模型覆盖项](#模型覆盖项) |
| `off_effort` | `string` | 否 | 关闭 Thinking 时在线上传输的 effort 编码（如 xai grok 的 `none`）；对默认就会推理的模型，这是真正关闭推理的唯一方式 |
| `upgrade` | `object` | 否 | 自定义 registry 的模型升级声明（`model`、`migration_markdown` 和可选 `retirement_at`）；managed 刷新会改写 |
| `base_url` | `string` | 否 | 模型级端点覆盖（catalog 导入网关模型时写入）；解析时优先于供应商的 `base_url`，仅与 `protocol` 配合时生效 |
| `display_name` | `string` | 否 | UI 中显示的名称，未设时回退到 `model` |
| `reasoning_key` | `string` | 否 | 仅 `openai` 供应商；网关用非标准字段名返回推理内容时才需要设置，默认自动识别 `reasoning_content` 等 |
| `adaptive_thinking` | `boolean` | 否 | 仅 `anthropic` 供应商；强制开关 adaptive thinking，省略时按模型名自动推断（Claude ≥ 4.6 用 adaptive） |
| `beta_api` | `boolean` | 否 | 仅 `anthropic` 协议；把请求发往 beta Messages API 基地址。涉及保留思考时会自动启用 |

别名中含 `.` 时需要加引号：

```toml
[models."gpt-4.1"]
provider = "openai"
model = "gpt-4.1"
max_context_size = 1047576
```

### 模型覆盖项

如果某些用户覆盖需要在 provider-model 刷新后保留，请写到 `[models."<alias>".overrides]`。运行时读取的是 effective 值：有 override 时用 override，否则用顶层字段。

```toml
[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144

[models."kimi-code/kimi-for-coding".overrides]
max_context_size = 131072
display_name = "Kimi for Coding (custom)"
```

`[models."<alias>".overrides]` 接受普通模型字段，例如 `max_context_size`、`max_input_size`、`max_output_size`、`capabilities`、`display_name`、`reasoning_key`、`adaptive_thinking`、`support_efforts`、`default_effort` 和 `off_effort`。不接受身份 / 路由字段（`provider`、`model`、`protocol`、`beta_api` 和 `base_url`），也不接受由 registry 管理的 `upgrade` 元数据。

无需修改配置文件也可以临时切换模型：通过 `KIMI_MODEL_*` 环境变量在内存里合成一个临时供应商，详见[用环境变量定义模型](./env-vars.md#用环境变量定义模型-kimi-model)。

## `secondary_model`

subagent 默认继承 main agent 正在运行的模型。`[secondary_model]` 节把这件事变成可配置的：为 subagent 准备一批候选模型（模型池）并指定默认绑定。典型用法是给不需要主模型能力的子任务换一个更便宜的模型。

### subagent 模型池

模型池始终可用，无需任何开启动作；未配置 `[secondary_model]` 时，subagent 继承调用方模型。

最小配置只有一行：单独写下的 `default_model` 就是只含一个条目的模型池：

```toml
[secondary_model]
default_model = "kimi-code/kimi-for-coding-highspeed"
```

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `default_model` | `string` | — | subagent 的默认模型 |
| `model` | `string` | — | `default_model` 的旧别名，未设 `default_model` 时作为回退读取 |
| `models` | `table<string, string>` | — | subagent 模型池；key 为 [`[models]`](#models) 条目别名，value 为挑选提示 |
| `default_effort` | `string` | — | 每次派生的 subagent 绑定的 Thinking 档位，优先于所绑定模型自带的 `default_effort` |

本节与 legacy 引擎共用：legacy 引擎的 `[secondary_model]` 配方把 `model` 当作指针，其余模型字段（`max_context_size`、`max_input_size`、`max_output_size`、`capabilities`、`display_name`、`reasoning_key`、`adaptive_thinking`、`support_efforts`、`off_effort`）是仅作用于 subagent 的补丁。v2 引擎接受这些字段但不应用它们，实际生效的只有上表列出的键。

字段之间的约束：

- `default_model`：配置 `models` 表时必填，且必须是其中的 key。
- `models`：value 中英文均可；空字符串表示只列出别名、不给提示。
- `default_effort` 是节级设置：无论派生绑定到池中哪个条目都生效。想按条目区分档位时不要设置它，改用下文的模型「变体」。

池别名引用的是 `[models]` 表的当前内容：如果之后删除供应商、登出账号，或其刷新后的模型列表不再包含某个别名，会话启动时会报出指明失效别名的配置错误，修正或移除对应条目即可恢复。系统不会自动改写 `[secondary_model]` 节。

在交互式 TUI 中，也可以用 [`/secondary-model`](../reference/slash-commands.md) 命令（别名 `/subagent-model`）打开模型选择器：选择后写入 `default_model`（已有 models 表而所选别名不在其中时，会一并补一条空描述条目），之后派生的 subagent 立即按新默认值绑定，无需重启会话。

配置 `[secondary_model]` 后，subagent 只会运行在模型池列出的模型上。单独一行 `default_model`（或只有一个条目的 `models` 表）会把所有 subagent 固定到该模型；Tower 的 reviewer 除外——它们默认继承 Tower 当前模型，显式传入池中别名才沿用池模型。池中有两个及以上条目时，main agent 可在每次派生时通过 `Agent`、`AgentSwarm` 和 `TowerSpawn` 的 `model` 参数选择模型：可选模型列表（默认模型标注 `[default]`）通过系统提醒注入上下文，因此会话运行中修改 `[secondary_model]` 不会改变工具定义。池 key 只能引用已配置的 [`[models]`](#models) 条目。下面的 `kimi-code/*` 别名由 `/login` 自动提供：

```toml
[secondary_model]
default_model = "kimi-code/kimi-for-coding-highspeed"
[secondary_model.models]
"kimi-code/k3" = "难题选它。擅长复杂推理、算法设计、深度调试、数学和系统性难题。"
"kimi-code/kimi-for-coding-highspeed" = "速度快但单价较高。适合日常重构、代码解释、小改动、总结等看重响应速度的任务。"
"kimi-code/kimi-for-coding" = "均衡的编码主力。适合大多数功能开发和代码修改任务。"
```

派生时按以下顺序解析 subagent 的模型：

1. 工具调用显式传入的 `model`
2. `default_model`

`model` 参数的取值规则：

- 配置 `[secondary_model]` 时只接受池中别名。main agent 自己的模型不是隐含选项：如果希望难的子任务能用主模型，需要把主模型的别名显式写进模型池。
- `default_model` 与 `models` 都未配置时，subagent 继承调用方的模型与 Thinking 设置，不注入可选模型列表，传入任何 `model` 都会被拒绝。
- 绑定池中别名时不继承调用方的 Thinking 档位，即使该别名就是调用方自己的模型。本节设置了 `default_effort` 时以它为准；否则，`[thinking].enabled = false` 会保持关闭 Thinking；开启 Thinking 时，再依次使用所绑定模型条目的 `default_effort`、全局 `[thinking].effort`、所绑定模型 `support_efforts` 的中间项。
- 传入不在可选列表中的值时，本次派生报错并列出可选值；恢复已有 subagent（或未传 `items` 调用 `AgentSwarm`）时传入 `model` 也会报错。

原来的 `force` 字段已移除：单独一行 `default_model` 已经能把所有 subagent 固定到同一个模型。仍设置了 `force` 的配置会在加载时给出警告，该字段被忽略。

### 为池内条目配置不同 Thinking 档位

绑定池中别名时，subagent 的 Thinking 档位会落到所绑定模型的默认 effort。利用这一点，可以为同一底层模型注册一个「变体」条目，让 main agent 选别名时同时选定档位：

1. 在 [`[models]`](#models) 中为同一底层模型再注册一个条目，用 [`[models."<alias>".overrides]`](#模型覆盖项) 只覆盖 `default_effort`。
2. 把原别名和变体别名都放进模型池。

```toml
# "kimi-code/k3" 由 /login 提供（默认 high 档）；这里为同一模型注册一个 max 档位变体
[models.k3-max]
provider = "managed:kimi-code"
model = "k3"
max_context_size = 1048576
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
support_efforts = [ "low", "high", "max" ]

[models.k3-max.overrides]
default_effort = "max"

[secondary_model]
default_model = "kimi-code/k3"
[secondary_model.models]
"kimi-code/k3" = "默认 high 档位。适合大多数实现、分析和多轮交互任务。"
k3-max = "同一模型的 max Thinking 档位。适合最难的子任务。"
```

两个前提：

- 底层模型必须声明了 `support_efforts`（`managed:kimi-code` 下目前只有 k3 系列声明了档位）。
- 变体是独立条目，不会继承被指向条目的字段：`capabilities`、`support_efforts` 等元数据要完整照抄，否则 `default_effort` 不生效（它必须是 `support_efforts` 列表中的值）。

另外注意 main agent 与 subagent 的不对称：对 main agent，全局 `[thinking].effort` 一旦设置就压过变体的 `default_effort`；对绑定池内别名的 subagent，变体的 `default_effort` 优先于全局值，只有 `[secondary_model].default_effort` 的优先级更高。取值与回落规则同 [`[models]` 条目的 `default_effort`](#models)。

::: warning 注意
配置错误一律直接报错，不做静默回退。出现以下情况时，会话的创建、恢复（resume）与 fork 都会在启动时失败：

- `default_model` 缺失、不是池中 key，或池中 key 无法解析到已配置的 [`[models]`](#models) 条目。
:::

## `advisor`

`advisor` 配置顾问模式（Advisor Mode），允许 main agent 在关键卡点或最终答复前调用零参数的 `advisor` 工具，向独立评审模型请求二审建议。关闭开关或 `model` 未设置/不可用时，不会暴露 `advisor` 工具，也不会静默回退到当前主模型。在交互式 TUI 中，可用 [`/advisor`](../reference/slash-commands.md) 打开模型选择器或执行 `on` / `off` / `status`。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `false` | 是否启用顾问模式（需要同时配置有效的 `model` 别名） |
| `model` | `string` | — | 引用自 [`[models]`](#models) 的顾问模型别名 |
| `effort` | `string` | — | 顾问模型的 Thinking 思考档位（`off` / `low` / `medium` / `high` / `xhigh` / `max`）；不设置则使用顾问模型的默认档位 |
| `timeout_ms` | `integer` | `300000` | 单次顾问请求的超时上限（毫秒） |

## `prompt_optimizer`

`prompt_optimizer` 配置 Ctrl+P 提示词重写：执行重写的临时 agent 的思考等级，以及整个重写的等待上限。默认两项都不设置，重写跟随主 agent 当前设置。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `effort` | `string` | — | 重写的思考等级：`off` / `low` / `medium` / `high` / `xhigh` / `max`，以当前模型支持的档位为准。不设置则跟随主 agent 当前的思考等级；设置后重写的推理深度与会话本身互相独立 |
| `timeout_ms` | `integer` | `180000` | 整个重写的时限（毫秒）。一次重写是一到两次完整的模型请求，端点较慢或草稿较长时可能超出默认值；遇到超时应调大它，而不是反复重试 |

`/settings` → 提示词优化 可修改这两项；重写超时后也会就地提供“延长时限重试”，以 5 分钟预算重跑一次，不改本文件。

## `thinking`

`thinking` 设置 Thinking 模式的全局默认行为。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 新会话是否默认开启 Thinking，设为 `false` 可强制关闭 |
| `effort` | `string` | — | Thinking 强度：`low`/`medium`/`high`/`xhigh`/`max`；不在模型支持列表时回落默认档 |
| `forced_effort` | `string` | — | 强制本次会话的思考强度，覆盖 `effort` 并绕过模型声明的 `support_efforts`；仅 `kimi` 供应商生效。可被 `KIMI_MODEL_THINKING_EFFORT` 覆盖 |
| `keep` | `string` | `"all"` | 保留思考透传；`kimi` 以 `thinking.keep` 发送，`anthropic` 以 `clear_thinking_20251015` 编辑发送（走 beta API）；关值可禁用；Thinking 开启时注入，可被 `KIMI_MODEL_THINKING_KEEP` 覆盖 |

<details><summary>已废弃字段</summary>

| 字段 | 废弃版本 | 描述 |
| --- | --- | --- |
| `default_thinking` | 0.21.0 | 顶层布尔值，由 `[thinking] enabled` 取代，值不变 |
| `thinking.mode` | 0.21.0 | 可选值 `auto`/`on`/`off`，由 `[thinking] enabled` 取代；`off` 改 `enabled = false`，其余可删 |
| `loop_control.max_retries_per_step` | 0.32.0 | 由 `loop_control.max_attempts_per_step` 取代（本就是含首次尝试的总次数）；旧 key 不生效并警告 |
| `loop_control.max_steps_per_run` | 0.32.0 | 由 `loop_control.max_steps_per_turn` 取代；旧 key 不生效，启动警告，请手动改名 |

</details>

## `loop_control`

`loop_control` 控制 Agent 执行循环的步数上限、单步尝试次数上限，以及上下文自动压缩的触发阈值和尝试次数上限。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `max_steps_per_turn` | `integer` | — | 单轮最大步数；不设或设为 `0` 则无上限 |
| `max_attempts_per_step` | `integer` | `10` | 单步失败后的最大总尝试次数（含首次尝试） |
| `max_ralph_iterations` | `integer` | — | schema 接受该键，但 v2 引擎不消费它；`-1` 表示无上限 |
| `reserved_context_size` | `integer` | — | 预留给模型输出的 token 数；上下文窗口剩余量低于此值时触发自动压缩 |
| `compaction_trigger_ratio` | `number` | `0.85` | 触发自动压缩的上下文窗口占比，取值必须在 `0.5` 到 `0.99` 之间 |
| `compaction_max_attempts` | `integer` | `5` | 压缩请求失败后的最大总尝试次数（含首次尝试） |

`max_steps_per_turn` 可被环境变量 `KIMI_LOOP_MAX_STEPS_PER_TURN` 覆盖，`max_attempts_per_step` 可被 `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP` 覆盖，优先级均高于配置文件。旧的 `KIMI_LOOP_MAX_RETRIES_PER_STEP` 已废弃，但在新变量未设置时仍生效（启动时会给出警告）。

重试仅针对瞬时故障：连接错误、超时、HTTP 429 限流和 5xx 服务端错误。账户额度耗尽或余额不足导致的 429 不会重试，会立即失败：在充值之前重试不可能成功。

## `token_counting`

`token_counting` 决定对外上报的上下文 token 计数，即上下文大小显示所基于的值。内部逻辑（自动压缩触发、预算、超限退避）始终同时使用供应商实测与估算，不受本配置影响。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `strategy` | `"measured+estimated" \| "measured" \| "estimated"` | `"measured+estimated"` | 上下文 token 计数策略：`measured+estimated` 为实测加估算兜底，`measured` 仅实测（请求完成后更新），`estimated` 纯估算（供应商不上报用量时用） |

`strategy` 可被环境变量 `KIMI_TOKEN_COUNTING_STRATEGY` 覆盖，优先级高于 `config.toml`。

## `task`

`task` 控制后台任务（通过 `Bash` 工具或 `Agent` 工具的 `run_in_background=true` 参数启动）的并发数。`[background]` 是本节的旧名：仍然接受，两者同时存在时按键合并，`[task]` 优先。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `max_running_tasks` | `integer` | — | 同时运行的最大后台任务数 |
| `max_settled_tasks` | `integer` | `200` | 每个 agent 在内存中保留的已完成任务上限；超出后最老的已完成任务从活动表中移除：`TaskList`/`TaskOutput` 仍能按 id 回答，但输出预览只能来自磁盘日志文件 |
| `keep_alive_on_exit` | `boolean` | `false` | 会话关闭时是否保留仍在运行的后台任务；print 模式下仅作 `print_background_mode` 的回退：`true` 等价于 `drain` |
| `kill_grace_period_ms` | `integer` | `5000` | 任务被请求正常终止后，等待自行结束的宽限时间（毫秒），超时后强制停止 |
| `bash_auto_background_on_timeout` | `boolean` | `true` | 前台 `Bash` 命令超时后转为后台任务而非终止；设为 `false` 恢复超时即终止 |
| `bash_task_timeout_s` | `integer` | `600` | 后台 `Bash` 任务默认超时（秒）；`0` 表示无超时，任务运行到自行结束或被手动停止；显式传入的 timeout 不受影响，print 模式默认 0 |
| `print_background_mode` | `"exit" \| "drain" \| "steer"` | `"steer"` | 仅 print 模式生效；`"exit"` 立即退出、`"drain"` 等待终态（结果不回馈）、`"steer"` 由后台任务合成消息继续 turn（合成消息续跑至无未决任务） |
| `print_wait_ceiling_s` | `integer` | `2147483` | 等待/steer 循环的墙钟上限（秒），非 print 模式或 `"exit"` 时无效 |
| `print_max_turns` | `integer` | `100000` | steer 模式下后台任务触发新 turn 的数量上限，防止 steer 循环失控 |

对 Tower 而言，`max_running_tasks` 同时限制 worker 和 reviewer 的总运行数量。如果两个配置节与 `KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS` 都未设置该值，默认合计最多运行 256 个。

`keep_alive_on_exit` 可被环境变量 `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` 覆盖，`max_running_tasks` 可被 `KIMI_CODE_BACKGROUND_MAX_RUNNING_TASKS` 覆盖，`bash_task_timeout_s` 可被 `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S` 覆盖，`print_background_mode`、`print_wait_ceiling_s`、`print_max_turns` 可分别被 `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE`、`KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S`、`KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS` 覆盖，优先级均高于两个配置节。

在 print 模式（`kimi -p "<prompt>"`）下，只要还有未决的后台任务，Kimi Code 在 main agent 的 turn 结束后不会退出：每个任务完成都会以合成 user 消息回馈给 main agent，steer 出新的 turn（默认 `print_background_mode = "steer"`），直到某 turn 结束时没有任何未决任务才退出。该循环受 `print_wait_ceiling_s` 与 `print_max_turns` 约束，默认值都近似不设限。print 模式下后台工作也不会被墙钟超时杀掉：后台 `Bash` 任务默认无超时（`bash_task_timeout_s = 0`），subagent 默认无超时（`[subagent] timeout_ms` 与 `[swarm] timeout_ms` 未显式设置时均为 `0`），只有模型自己能停止任务。将 `print_background_mode` 设为 `"drain"` 可等待任务结束但不回馈结果，设为 `"exit"` 则在 main agent 结束后立即退出。

## `subagent`

`subagent` 控制 `Agent` 工具派生的 subagent 的运行方式。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000`（2 小时） | 单个 `Agent` subagent 允许运行的最长时间（毫秒）；超时以 `timed_out` 收尾，`0` 表示无超时 |

`timeout_ms` 可被环境变量 `KIMI_SUBAGENT_TIMEOUT_MS` 覆盖，优先级高于配置文件。

## `subagent_backend`

`subagent_backend` 配置 `Agent` 工具可以分派过去的实验性外部 subagent 后端——用外部 agent CLI 替代进程内 subagent。该功能默认关闭，需要开启 `subagent_backends` 开关（`KIMI_CODE_EXPERIMENTAL_SUBAGENT_BACKENDS=1`，或 `[experimental] subagent_backends = true`）。

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `claude_code.command` | `string` | `claude`（在 `PATH` 上解析） | claude CLI 的路径 |
| `claude_code.model` | `string` | — | 运行 Claude Code 用的模型；默认用 CLI 自身的默认值 |
| `codex.command` | `string` | `codex`（在 `PATH` 上解析） | codex CLI 的路径 |
| `codex.model` | `string` | — | 运行 Codex 用的模型；默认用 CLI 自身的默认值 |
| `acp.command` | `string` | — | `acp` 后端**必填**：启动 ACP server 的命令 |
| `acp.args` | `array<string>` | — | 传给 ACP server 命令的额外参数 |
| `acp.env` | `object` | — | 合并进 ACP server 进程的额外环境变量 |

选择某个未配置 `command` 的后端会报错。分派到外部后端的 subagent 是独立进程、处于工具边界之外，因此除非 `[sandbox]` 的 `mode` 为 `off`，否则一律拒绝。

## `swarm`

`swarm` 控制 `AgentSwarm` 工具启动的 subagent 的运行方式，与 `[subagent]` 相互独立、互不影响。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000`（2 小时） | `AgentSwarm` 单个 subagent 允许运行的最长时间（毫秒）；超时后中止，聚合报告标记 `Subagent timed out.`；0 为无超时 |

`timeout_ms` 可被环境变量 `KIMI_CODE_SWARM_TIMEOUT_MS` 覆盖，优先级高于配置文件。

## `mcp`

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `startup_timeout_ms` | `integer` | `30000`（30 秒） | 所有 MCP server 的全局默认连接（启动 + 工具发现）超时（毫秒）；`mcp.json` 的 `startupTimeoutMs` 优先于本节 |
| `startup_wait_ms` | `integer` | `2000`（2 秒） | 会话初始化时等待首轮 MCP 工具发现的时间上限（毫秒），到点即带着已就绪的工具开始对话，未就绪的 server 继续在后台连接且不会被终止；`0` 表示不等待，取值范围为 `0` 到 `2147483647` |
| `tool_timeout_ms` | `integer` | `60000`（60 秒） | 所有 MCP server 的全局默认单次工具调用超时（毫秒）；`mcp.json` 的 `toolTimeoutMs` 优先于本节 |
| `default_deferred` | `boolean` | `true` | [按需加载工具](../customization/mcp.md#按需加载工具)的全局默认：默认所有 MCP server 的工具按需加载，除非 server 在 `mcp.json` 中显式设置 `deferred: false`；server 字段始终优先于本节 |
| `auto_defer_tool_threshold` | `integer` | `24` | 启用工具数达到该值的 MCP server 自动 deferred，除非 server 显式设置 `deferred`；`0` 表示关闭自动 deferred |
| `compact_tool_schemas` | `boolean` | `false` | 把 MCP 参数描述截到首句，并移除 schema 的 `title` 与 `examples` 后再进入 prompt；参数类型、必填字段、枚举与约束保持不变 |
| `reconnect_initial_delay_ms` | `integer` | `5000`（5 秒） | MCP server 进入自动重连时，首次重试前的等待时间（毫秒）；每次失败后再翻倍，连接保持 60 秒以上才重新从这个值算起 |
| `reconnect_max_delay_ms` | `integer` | `300000`（5 分钟） | MCP server 自动重连退避等待的上限（毫秒） |

`startup_timeout_ms`、`startup_wait_ms`、`tool_timeout_ms` 和 `auto_defer_tool_threshold` 可分别被环境变量 `KIMI_MCP_STARTUP_TIMEOUT_MS`、`KIMI_MCP_STARTUP_WAIT_MS`、`KIMI_MCP_TOOL_TIMEOUT_MS` 和 `KIMI_MCP_AUTO_DEFER_TOOL_THRESHOLD` 覆盖，优先级高于配置文件。MCP server 的完整配置方式见 [MCP](../customization/mcp.md)。

`reconnect_initial_delay_ms` 和 `reconnect_max_delay_ms` 同样可分别被环境变量 `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` 和 `KIMI_MCP_RECONNECT_MAX_DELAY_MS` 覆盖。自动重连作用于 HTTP/SSE server 启动失败以及已建立连接后的意外断连；stdio server 首次启动失败会保持 `failed`，需手动重连。详见 [MCP](../customization/mcp.md)。

## `identity`

自定义 Agent 的身份标识。不设置时行为完全不变。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `name` | `string` | — | Agent 在系统提示词中的自称（填充 `${product_name}` 变量，你自己的 `SYSTEM.md` 和 agent 文件同样适用） |
| `slug` | `string` | 由 `name` 派生 | 协议字段中的机器标识：`User-Agent` 产品名与 MCP 客户端名；省略时由 `name` 派生（转小写，非字母数字折叠为 `-`） |

```toml
[identity]
name = "Acme Dev Agent"
slug = "acme-dev"        # 可选
```

两个字段都可以通过 `KIMI_CODE_IDENTITY_NAME` 和 `KIMI_CODE_IDENTITY_SLUG` 环境变量设置，优先级高于 `config.toml`，且不会被写回配置文件，适合不便写配置文件的容器和 CI 场景。

如果名称中不含任何 ASCII 字母或数字（例如纯中文名称），就无法派生出 slug，此时回退为 `agent`；需要特定协议标识请显式填写 `slug`。

身份在启动时解析一次，进程生命周期内保持不变：建立连接时它已宣告给 MCP 服务器和 provider，中途无法更换。修改本节配置在下次启动时对新会话生效；resume 的会话保留录制时的系统提示词，因为其历史轮次本就以原身份自称。同理，已完成的 MCP OAuth 授权保留其授予时的客户端注册；重置该服务器的认证即可在新身份下重新注册。

本节由 `agent-core-v2` 引擎读取，Kimi Code 的所有界面都运行在该引擎上。

## `tools`

`tools` 设置全局工具开关，对所有会话中的每个 Agent 生效，并在 Agent 自身的 `tools` / `disallowedTools` 策略之上再取一次交集。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `array<string>` | — | 全局允许列表：非空时仅列出的工具可用；省略或设为空数组均表示不约束 |
| `disabled` | `array<string>` | — | 全局禁止列表，在 `enabled` 之后应用 |

工具名匹配规则与 Agent 文件中的同名字段一致：内置工具按名称精确匹配（如 `Read`），MCP 工具用 glob 匹配（如 `mcp__github__*`）。有三种写法永远匹配不到任何工具，出现时会给出警告：`mcp__` 模式之外使用通配符（`enabled = ["*"]` 会禁用所有工具，而 `disabled = ["*"]` 什么也禁不掉）；缺少工具段的 `mcp__` 字面量（`mcp__github`，匹配整个服务器要用 `mcp__github__*`）；以及任何已注册或内置工具都没有的名字（匹配区分大小写）。

```toml
[tools]
disabled = ["WebSearch", "FetchURL", "mcp__github__*"]
```

::: warning 注意
与 Agent 文件中的 `tools` / `disallowedTools` 一样，本节不仅决定模型能"看到"哪些工具，还会在执行前再次强制检查。[权限规则](#permission)仍是独立的控制层，用于决定哪些操作需要审批。
:::

## `read`

`read` 控制 [`Read` 工具](../reference/tools.md) 的字符额度，包含文件正文、行号和状态信息，不额外叠加行数或 UTF-8 字节数上限。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `default_max_chars` | `integer` | `100000` | 工具调用未指定 `max_chars` 时的字符额度 |
| `max_chars` | `integer` | `100000` | 单次工具调用可申请的最大字符额度 |

```toml
[read]
default_max_chars = 100000
max_chars = 100000
```

两个值都必须是正整数。调用中的 `max_chars` 覆盖默认值，但不会超过配置的最大值；结果会说明实际生效的额度。如果配置的默认值超过最大值，默认读取也会按最大值执行。单次调用还会在估算 token 数达到 `max_chars` 的四分之一时停止（每个非 ASCII 字符计 1 个 token，每 4 个 ASCII 字符计 1 个），因此中文等非 ASCII 字符较多的文本每次返回的字符更少。如果希望单次调用返回超过 100000 个字符或约 25000 个 token，需要提高 `max_chars`；如果还希望较大的文档默认就能一次返回，无需 Agent 主动申请更大额度，再同时提高 `default_max_chars`。

## `image`

`image` 控制图片发送给模型前的压缩行为，对所有图片入口生效（粘贴图片、`Read` 读图、MCP 工具结果里的图片等）。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `max_edge_px` | `integer` | `2000` | 图片最长边上限（像素）。超过时按比例缩小到该值以内；调大可保留更多细节，代价是更大的请求体积 |
| `read_byte_budget` | `integer` | `262144`（256 KB） | 模型自行读取图片的单图字节预算（`Read` 默认读取）；`region` 与 `full_resolution` 回读不受此限制 |

`max_edge_px` 可被环境变量 `KIMI_IMAGE_MAX_EDGE_PX` 覆盖，`read_byte_budget` 可被 `KIMI_IMAGE_READ_BYTE_BUDGET` 覆盖，优先级均高于配置文件。

## `lsp`

`lsp` 配置实验性 [`lsp` 工具](../reference/tools.md) 背后的语言服务器。该工具只在开启 `lsp` 实验开关后注册；某个文件的扩展名没有配置服务器时，工具会返回如何配置的说明。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `servers` | `record<string, object>` | — | 语言服务器表，按 provider id 为键 |

`servers` 下的每个条目接受：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `command` | `string` | 是 | 以 stdio 启动语言服务器的命令（在 `PATH` 上解析） |
| `args` | `array<string>` | 否 | 传给命令的额外参数，如 `["--stdio"]` |
| `env` | `record<string, string>` | 否 | 合并进服务器进程的额外环境变量 |
| `extensionToLanguage` | `record<string, string>` | 是 | 文件扩展名（不带点）到 LSP `languageId` 的映射，如 `{ ts = "typescript" }` |
| `initializationOptions` | `unknown` | 否 | 在 initialize 请求中转发的任意选项 |
| `shutdownTimeoutMs` | `integer` | 否 | shutdown 请求的宽限期，超时后强制杀死（默认 `5000`） |
| `killGraceMs` | `integer` | 否 | SIGTERM 之后、SIGKILL 之前的宽限期（默认 `2000`） |
| `initializeTimeoutMs` | `integer` | 否 | initialize 握手的截止时限，超时后杀死服务器（默认 `10000`） |
| `cancelGraceMs` | `integer` | 否 | 请求被取消后、杀死服务器进程之前的宽限期（默认 `2000`） |

```toml
[lsp.servers.typescript]
command = "typescript-language-server"
args = ["--stdio"]
extensionToLanguage = { ts = "typescript", tsx = "typescriptreact" }
```

## `database`

`database` 控制会话索引和全局搜索背后的嵌入式存储引擎。会话索引默认开启；全局全文搜索索引默认关闭，开启后才会在后台扫描历史会话并提供 `POST /api/v1/search`。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `base` | `boolean` | `true` | 会话索引使用基于 minidb 的读模型；`false` 回退为直接读取会话元数据 |
| `global_search` | `boolean` | `false` | 是否构建全局全文搜索索引并提供 `POST /api/v1/search`；关闭时不扫描会话、不启动搜索 worker，搜索接口返回索引不可用 |
| `search` | `boolean` | `true` | 全局搜索开启时，在独立 worker 线程中运行索引；`false` 在服务器进程内运行 |
| `search_sync_session_cap` | `integer` | `500` | 单次同步写入搜索索引的会话数上限，其余留给后续同步 |
| `search_sync_debounce_ms` | `integer` | `2000` | 待处理的搜索索引同步开始前的防抖时间（毫秒） |

`base` 可被环境变量 `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` 覆盖，`global_search` 可被 `KIMI_CODE_GLOBAL_SEARCH` 覆盖，`search` 可被 `KIMI_CODE_SEARCH_WORKER` 覆盖，`search_sync_session_cap` 可被 `KIMI_CODE_SEARCH_SYNC_SESSION_CAP` 覆盖，`search_sync_debounce_ms` 可被 `KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS` 覆盖，优先级均高于配置文件。

## `watch`

`watch` 控制 local.toml、AGENTS.md、skills、MCP 配置以及 `config.toml` 自身的文件系统热更新。默认开启。把 `enabled` 设为 `false` 后进程内不再挂任何 watcher；之后改文件要重启才会再读。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 是否挂文件系统 watch；`false` 关闭进程内全部 `watch()` |

`enabled` 可被环境变量 `KIMI_CODE_WATCH` 覆盖，优先级高于配置文件。

## `workspace trust`

`workspace` 用于集中存放用户级 `config.toml` 中的工作区设置。其 `require_trust` 字段控制首次打开尚未受信任的工作区时是否要求信任确认；默认要求确认。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `require_trust` | `boolean` | `true` | 首次打开未受信任的工作区时要求信任确认；`false` 将所有工作区视为受信任并跳过启动信任提示 |

```toml
[workspace]
require_trust = false
```

::: warning 注意
关闭首次打开的信任确认后，项目级 MCP server 和其他受信任机制控制的项目配置都会不经确认直接加载。仅应在所有工作区均已可信时使用该配置。权限模式和 `dangerous_command_guard` 配置本身不变，但从 `.kimi-code/local.toml` 加载的[项目 `allow` 规则](#permission)可能跳过工具审批提示，包括敏感文件和 git 控制路径保护。
:::

配置变更在 `/reload` 后生效；已经运行的 TUI 不会补弹启动信任提示。`KIMI_CODE_TRUST_WORKSPACE=1` 仍是独立的进程级信任覆盖，假值不会在 `require_trust` 为 `false` 时恢复首次打开的信任确认。已有信任记录会保留，恢复该要求后继续使用。

## `sandbox`

`sandbox` 约束 agent 工具对机器的操作范围。模式在 agent 启动时读取一次。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `mode` | `"off" \| "read-only" \| "workspace-write"` | `"off"` | 在工具执行边界强制生效的副作用策略 |

- `off` —— 所有工具照常运行；策略钩子完全不注册。
- `read-only` —— 只允许声明了无副作用的工具运行。会写文件或修改状态的工具（Write、Edit、Memory、CronCreate、TaskStop 等）被拒绝；`run_code` 与 shell 工具（Bash、PowerShell、Workflow）同样被拒绝，因为无法证明一条 shell 命令不产生写入。未声明副作用类别的 MCP / 插件工具也一律拒绝（fail closed）。
- `workspace-write` —— 只读工具放行；写文件工具仅当其声明的全部写入目标都在工作区根目录内时才放行，越界写入被拒绝。无法声明写入目标的工具、shell 工具和 `run_code` 被拒绝：约束任意命令需要操作系统级沙箱后端，目前尚不可用（fail closed）。

```toml
[sandbox]
mode = "read-only"
```

这是工具边界上的策略检查，不是操作系统级隔离。审批提示永远不会覆盖沙箱拒绝。有两个明确的缺口：分派到外部后端（`[subagent_backend]`）的子代理是独立进程、处于工具边界之外，因此 `mode` 非 `off` 时整体拒绝；plan 模式下 Kimi Code 为自身记账写入的 plan 文件豁免。

## `llm_requester`

`llm_requester` 限制单次 LLM 请求体的大小。当组装出的请求超出预算时，会在发送前裁剪较早的内容。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `request_byte_budget` | `number` | `33554432`（32 MB） | 单次请求体的字节预算；必须为正整数 |

`request_byte_budget` 可被 `KIMI_LLM_REQUEST_BYTE_BUDGET` 环境变量覆盖，该变量优先级高于 `config.toml`。

## `model_catalog`

`model_catalog` 控制供应商模型目录的刷新方式，由服务端进程（`kimi web`）读取。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `refresh_interval_ms` | `number` | `21600000`（6 小时） | 模型目录的刷新间隔（毫秒）；`0` 关闭定时刷新 |
| `refresh_on_start` | `boolean` | `true` | 启动时是否刷新模型目录 |

两个字段均可被 `KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS` 与 `KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START` 覆盖，优先级高于 `config.toml`。

## `model_overrides`

`model_overrides` 设置作用于每一次模型请求的默认采样与生成长度上限。单次请求仍可按调用覆盖其中任意一项。

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `temperature` | `number` | — | 默认采样温度 |
| `top_p` | `number` | — | 默认核采样概率质量 |
| `thinking_keep` | `string` | — | 默认 thinking-keep 行为；优先级高于 `[thinking] keep` |
| `max_completion_tokens` | `integer` | — | 限制每次请求的补全长度 |

`thinking_keep` 的解析顺序是：`model_overrides.thinking_keep`，其次 `[thinking] keep`，最后 `all`；当 thinking effort 为 `off` 时该值完全不起作用。

## `experimental`

`experimental` 存放实验功能 flag 的持久化覆盖，以 flag id 为 key。每项是一个布尔值，对所有会话生效；交互式入口是 `/experiments` 命令（也可从 `/settings` 进入）。没有对应已注册 flag 的 key 不会生效。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `micro_compaction` | `boolean` | `false` | 提示词缓存未命中后，把出站请求里较旧的大型工具结果替换为标记，让重建的前缀保持较小 |
| `operation_log` | `boolean` | `false` | 在本地 Git 仓库中记录前台工具操作，启用 `/operation` 以及 `/undo` 的仓库恢复；详见 [Operation Log](../reference/slash-commands.md#operation-log实验性) |
| `superagent` | `boolean` | `false` | 在 `kimi web` 中运行实验性 [SuperAgent 模式](../guides/superagent.md)；只有服务启动时该开关已开启，运行时、对应路由与 `/superagent` 命令才存在 |

## `superagent`

`superagent` 配置实验性 [SuperAgent 模式](../guides/superagent.md)。该段在运行时启动时读取，修改后需要重启服务；只有同时设置 `[experimental] superagent = true`（或 `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`）时才生效。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `workspace_id` | `string` | — | 运行时绑定的工作区。未设置时使用包含服务工作目录的项目，没有记录时就从该目录建出隐式项目；启动时不会回落到其他已注册项目 |
| `accept_mode` | `string` | `observe` | `off` 不接任何 inferred 候选，但显式请求（allowlist 中的发送者点名 Agent、显式配置的 admission 单元格，或 allowlist 中的发送者继续已参与的线程）仍会通过；`observe` 只记录 would-accept 候选、不建单；`auto` 允许 inferred 候选在命中规则时建单 |
| `max_workers` | `integer` | `3` | 同时运行的 worker 会话上限；人的消息可以额外占一个槽位 |
| `review_ready` | `boolean` | `false` | 设为 `true` 时，worker 汇报 `ready` 且没有 Pull Request 的工单不会自动完成，而是停在 review，等待协调者用 `SuperAgentAccept` 验收；设为 `false` 时 `ready` 报告直接完成工单 |
| `router_model` | `string` | — | 创建 router 会话时绑定的模型别名（`[models]` 中的键）；未设置时使用默认模型 |
| `worker_model` | `string` | — | 创建 worker 会话时绑定的模型别名；未设置时跟随默认模型。典型用法是研判/协调用强模型、执行用更快或更便宜的模型 |
| `poll_interval_ms` | `integer` | `30000` | 事件源轮询间隔，最小 `50` |
| `drain_interval_ms` | `integer` | `1000` | Effect 排空间隔，最小 `20` |
| `source_stale_ms` | `integer` | `poll_interval_ms` × 3 | 事件源超过该窗口未轮询就报告为不健康，最小 `1` |
| `worker_inactive_ms` | `integer` | `900000` | 运行中的 worker 超过该时长没有任何产出就生成待决问题（`15` 分钟），最小 `1` |
| `attention_ttl_ms` | `integer` | `86400000` | 待决问题的可回答时长，超时后过期（`24` 小时），最小 `1` |
| `inbox_dir` | `string` | 状态目录 | 本地 inbox 事件源读取 JSON 触发文件的目录 |
| `allowed` | `string[]` | `[]` | 允许发起工作的 actor id，作用于所有事件源。列表为空只是移除了 allowlist：显式配置的 admission 单元格仍可发起，且在 `accept_mode` 不是 `off` 时，列出的 bot 或已参与线程中非直接定向的 follow-up 也可发起 |
| `rules` | `table[]` | 内置的 `copy` 与 `bug-report` | 模型研判逐条判断的主动规则；见 [`superagent.rules`](#superagent-rules) |

状态目录为 `<KIMI_CODE_HOME>/superagent/<workspace-id>/`。

### `superagent.rules`

`[[superagent.rules]]` 添加一条主动规则。研判会连同候选一起收到所有启用的规则，对每条规则恰好判断一次，并报告命中的规则。在 `auto` 模式下，命中规则且方向与意图证据明确时，inferred 候选会变成工单。

未配置 `rules` 时使用内置的两条规则：`copy`（明确的文案、错别字、标点或既有翻译修正）与 `bug-report`（可复现的缺陷报告：复现、定位原因并给出修复或精确诊断）。一旦配置了 `[[superagent.rules]]`，它会**整体替换**内置规则；写 `rules = []` 则一条规则都没有，此时不会命中任何规则，`auto` 本身不会接受 inferred 候选。默认 `accept_mode` 是 `observe`，内置规则只会产生 would-accept 记录。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | — | 规则 id：由 `a-z`、`0-9`、`-`、`_` 组成的小写 slug，最长 64 个字符；id 必须唯一 |
| `name` | `string` | — | 显示名称，最长 80 个字符 |
| `enabled` | `boolean` | `true` | 研判是否必须判断这条规则。禁用的规则仍会保存，之后可通过策略 API 或 TUI 重新启用 |
| `instruction` | `string` | — | 规则要求研判关注什么，最长 2000 个字符 |

```toml
[superagent]
accept_mode = "observe"

[[superagent.rules]]
id = "triage"
name = "Triage new issues"
instruction = "Label and route new issue reports without changing code"
```

先在 `observe` 模式下检查 would-accept 列表，再把 `accept_mode` 切换为 `auto`。`PATCH /policy` 会替换这里定义的规则，直到 `POST /policy:reset` 按配置文件重建策略。参见 [SuperAgent 模式](../guides/superagent.md#规则与先观察后自动的流程)。

### `superagent.github`

添加 GitHub 事件源。省略该表时只运行本地 inbox。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `repo` | `string` | — | `owner/name` 形式的仓库；只有设置后该事件源才存在 |
| `token_env` | `string` | — | 保存 token 的环境变量名。token 在轮询时读取，不会写入工单、prompt 或日志 |
| `base_url` | `string` | `https://api.github.com` | GitHub Enterprise Server 的 REST 基地址 |
| `me` | `string` | — | Agent 自己的登录名，用于过滤自己发出的消息 |
| `mention` | `string` | — | address Agent 的 handle，例如 `@kimi-agent` |
| `bots` | `string[]` | — | 其消息可以成为 inferred 候选的机器人登录名 |
| `allowed` | `string[]` | 继承 `superagent.allowed` | 允许在该事件源发起工作的 GitHub 登录名 |
| `comments` | `boolean` | `true` | 轮询 Issue 评论，以及已跟踪 Pull Request 的 review 评论与 review |
| `comments_on` | `string` | `thread` | 读取哪些评论：`mention`、`thread` 或 `all` |
| `issues` | `boolean` | `true` | 轮询新 Issue |
| `pull_requests` | `boolean` | `true` | 轮询新 Pull Request，并跟踪 Pull Request 线程的状态与 head commit 的 check run |
| `per_page` | `integer` | `50` | 每页数量，最大 `100` |
| `backfill` | `boolean` | `false` | 从头读取历史，而不是从第一次轮询开始 |
| `timeout_ms` | `integer` | `30000` | 该事件源每次 GitHub API 请求的 HTTP 超时，单位毫秒；必须为正整数 |

### `superagent.feishu`

添加飞书（Lark）事件源。它由 webhook 驱动，运行时不轮询飞书；省略该表则不启用。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `app_id` | `string` | — | 飞书应用 id；只有设置后该事件源才存在 |
| `app_secret_env` | `string` | — | 保存应用密钥的环境变量名 |
| `verification_token_env` | `string` | — | 保存校验 token 的环境变量名；webhook 只在 token 匹配时返回 challenge 并接收事件 |
| `encrypt_key_env` | `string` | — | 保存 Encrypt Key 的环境变量名，用于启用请求签名与正文解密。飞书会对每个回调签名，并在设置 Encrypt Key 后用 AES-256-CBC 加密事件正文，路由负责解密 |
| `mention` | `string` | — | 把群消息标记为 address 的机器人显示名或 id；未设置时任何 @ 都算 |
| `allowed_chats` | `string[]` | — | 事件可以进入 Gate 的会话 id（`oc_...`）；其他会话的消息会被丢弃 |
| `allowed_users` | `string[]` | 继承 `superagent.allowed` | 允许发起工作的发送者 open id（`ou_...`）；其他发送者会被丢弃 |
| `base_url` | `string` | `https://open.feishu.cn` | 开放平台基地址，例如 `https://open.larksuite.com` |
| `timeout_ms` | `integer` | `30000` | 获取 tenant token 与发送回复的 HTTP 超时 |
| `timestamp_tolerance_ms` | `integer` | `300000` | `X-Lark-Request-Timestamp` 签名头与服务器时钟之间允许的最大偏差，单位毫秒 |

每个字段也可以来自环境变量：`KIMI_SUPERAGENT_FEISHU_APP_ID` 以及对应的 `*_ENV` 变量名。密钥不再从配置文件读取：应用密钥来自 `app_secret_env` 指定的变量或 `FEISHU_APP_SECRET`；webhook 的校验 token 来自 `verification_token_env` 或 `FEISHU_VERIFICATION_TOKEN`，Encrypt Key 来自 `encrypt_key_env` 或 `FEISHU_ENCRYPT_KEY`。它们只在运行时注入事件源，不会写入状态目录或工单。

配置 Encrypt Key 后，webhook 还会校验 `X-Lark-Request-Timestamp`：时间戳（秒）与服务器时钟相差超过容差窗口的回调会以 `40001` 拒绝。窗口默认五分钟；`timestamp_tolerance_ms` 用于设置它，`FEISHU_TIMESTAMP_TOLERANCE_MS` 可以按毫秒覆盖该值。未配置 Encrypt Key 时 webhook 只校验静态的 verification token，并在第一次接受事件时打印一条一次性警告；只要回调地址可能被你不掌控的来源访问，就应配置 Encrypt Key。

```toml
[experimental]
superagent = true

[superagent]
accept_mode = "observe"
max_workers = 3
allowed = ["alice"]

[superagent.github]
repo = "owner/name"
token_env = "SUPERAGENT_GITHUB_TOKEN"
mention = "@kimi-agent"

[superagent.feishu]
app_id = "cli_xxxxxxxxxxxx"
app_secret_env = "FEISHU_APP_SECRET"
verification_token_env = "FEISHU_VERIFICATION_TOKEN"
mention = "@kimi-agent"
allowed_users = ["ou_xxxxxxxxxxxxxxxx"]
```

## `operationLog`

`operationLog` 配置实验性 [Operation Log](../reference/slash-commands.md#operation-log实验性) 的保留上限。只有设置 `[experimental] operation_log = true`（或 `KIMI_CODE_EXPERIMENTAL_OPERATION_LOG=1`）开启功能后，这些上限才会生效。

| 字段 | 类型 | 默认值 | 环境变量覆盖 | 说明 |
| --- | --- | --- | --- | --- |
| `maxOperations` | `integer` | `1000` | `KIMI_CODE_OPERATION_LOG_MAX_OPERATIONS` | 最大操作数，必须为正整数 |
| `maxAgeMs` | `integer` | `2592000000`（30 天） | `KIMI_CODE_OPERATION_LOG_MAX_AGE_MS` | 追加新操作时已有条目的最大年龄；`0` 表示不按年龄接受任何已有条目 |
| `maxTotalBytes` | `integer` | `1073741824`（1 GiB） | `KIMI_CODE_OPERATION_LOG_MAX_TOTAL_BYTES` | 操作记录与视图的最大总字节数，必须为正整数 |

任一上限先超限时都会拒绝追加。Operation Log 不会为腾出空间而静默淘汰历史。

## `services`

`services` 配置网页搜索（`moonshot_search`）和网页抓取（`moonshot_fetch`）两项内置服务。只识别这两个固定 key，其他 key 会被忽略。两项字段相同：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `base_url` | `string` | 否 | 服务 API URL |
| `api_key` | `string` | 否 | API 密钥 |
| `oauth` | `table` | 否 | OAuth 凭据引用，结构同 `providers.*.oauth` |
| `custom_headers` | `table<string, string>` | 否 | 请求时附加的自定义 HTTP 头 |

`base_url` 和 `api_key` 也可由环境变量提供，环境变量优先于配置文件：`KIMI_WEB_SEARCH_BASE_URL` / `KIMI_WEB_SEARCH_API_KEY` 对应 `moonshot_search`，`KIMI_WEB_FETCH_BASE_URL` / `KIMI_WEB_FETCH_API_KEY` 对应 `moonshot_fetch`。`KIMI_WEB_SEARCH_BASE_URL` 和 `KIMI_WEB_FETCH_BASE_URL` 定义的是独立服务端点，因此文件中持久化的 API 密钥、OAuth 引用和自定义 header 都不会发送给它；该端点需要鉴权时，请同时设置对应的环境变量 API 密钥。只设置环境变量 API 密钥时，配置中的端点和自定义 header 保持不变，但两种配置凭据都会被替换。不写配置段、只通过环境变量设置 base URL 和 API 密钥，也可以启用对应服务。

```toml
[services.moonshot_search]
base_url = "https://api.kimi.com/coding/v1/search"
api_key = "sk-xxx"

[services.moonshot_fetch]
base_url = "https://api.kimi.com/coding/v1/fetch"
api_key = "sk-xxx"
```

## `github`

配置内置的 GitHub 工具——Agent 处理 GitHub 上的 PR、issue、提交和搜索时用的那组工具。只有配好 token，这组工具才会进入 Agent 的工具列表；没配就完全没有 `GitHub*` 工具，这一段也可以整段不写。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `token` | `string` | — | 内置 GitHub 工具使用的 GitHub 个人访问令牌。未设置时回退到 `GITHUB_TOKEN`，再到 `GH_TOKEN` |
| `base_url` | `string` | `https://api.github.com` | REST API 基地址。要连 GitHub 企业版（GitHub Enterprise Server）实例时改它，而不是用 GitHub 公网 API |

```toml
[github]
token = "YOUR_GITHUB_TOKEN"
base_url = "https://github.example.com/api/v3" # 可选 —— GitHub 企业版实例
```

写在这里的值始终优先于环境变量：`GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_API_URL` 只在配置文件没有给出对应字段时被当作回退读取，并且来自环境变量的值永远不会写回 `config.toml`——容器和 CI 里写配置文件不方便，这个行为正好用得上。详见[环境变量：GitHub 凭证](./env-vars.md#github-凭证)。

token 是在工具激活时读取的，不是只在启动时读一次：在这里补上 `token`（或导出 `GITHUB_TOKEN`）之后，正在运行的那一轮的下一步就能用上这些工具，不需要重启。反过来撤掉 token，不会从已经激活这些工具的 Agent 手里收回它们——要彻底收回，请新开一个会话。

工具清单和审批规则见[内置工具](../reference/tools.md#github)。

## `github_proxy`

只对 GitHub 流量提速，不干扰其余网络。两个独立的开关，作用域都限定在 GitHub 域名：

```toml
[github_proxy]
proxy = "http://127.0.0.1:7890"        # HTTP(S) 或 SOCKS 代理，只作用于 GitHub 域名
mirror = "https://gh.example.com"      # 把 GitHub 下载改写到镜像
domains = ["github.com", "*.github.com", "githubusercontent.com", "*.githubusercontent.com"]
fallback = true                        # 加速链路失败时回退直连原始 URL
```

`mirror` 只作用于 `GET`/`HEAD`，遵循 gh-proxy 约定——`https://mirror/<原始URL>`——于是 raw 下载变成 `https://mirror/https://raw.githubusercontent.com/...`。写操作永不改写；若同时配置了 `proxy`，写操作走代理。

`proxy` 接受 `http://`、`https://` 与 `socks4://`/`socks5://`。只对 `domains` 里列出的域名生效（`*.example.com` 只匹配子域，不匹配主域），其余流量一律直连，慢代理拖不慢其它请求。

`fallback` 默认为 `true`：代理或镜像在网络层失败时，用原始 URL 无加速重试一次。`404` 这类 HTTP 错误会原样返回，不重试。

覆盖的是 kimi-code 自己发出的请求——GitHub 工具以及它抓取的 GitHub URL。如果还要加速 shell 工具里的 `git clone`/`git push`，请让 git 也指向同一个代理：`git config --global http.https://github.com.proxy http://127.0.0.1:7890`。

## `permission`

`permission` 设置会话启动时自动加载的权限规则，控制 Agent 调用工具时是否需要用户确认。规则用 `[[permission.rules]]` 数组表写出。命中的 `deny` 规则优先于 `ask` 规则，`ask` 规则优先于 `allow` 规则。

用户规则在会话启动时从用户 `config.toml` 加载。为兼容旧配置，用户 `config.toml` 中的 `turn-override` 和 `session-runtime` 规则会静默忽略，不产生警告。

如果用户 `config.toml` 无法读取、TOML 解析失败或配置节校验失败，会话会使用默认值或最后一份有效的校验后配置继续运行，error 和 warning 诊断仍会显示在配置诊断及非交互输出中。文件无法读取或解析期间，配置写回仍会被阻止。

项目规则仅在本地环境且 workspace 已信任时从 `.kimi-code/local.toml` 读取，省略 `scope` 时默认为 `project`。远程环境不支持项目规则。项目规则修改后需要新建会话生效，不会热重载。

也可以在 `[permission]` 下设置 `dangerous_command_guard = false` 完全关闭所有内置 guard 确认策略：危险命令、敏感文件（如 `.env`、`id_rsa`）访问、git 控制路径访问在 "Always Ask" 和 "Ask When Needed" 模式下不再触发审批（"Never Ask" 模式本就不启用这些策略），默认 `true`。环境变量 `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false` 会覆盖文件设置。全部内置 guard 关闭后，"Ask When Needed" 模式下只有你自己配置的 `ask` 规则仍会要求确认；"Always Ask" 模式下未被自动放行的工具照旧逐个询问。`Read`/`Write`/`Edit` 对秘密文件的硬阻断保持不变。此开关只适用于已经在 Agent 之外统一命令限权的环境。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `decision` | `string` | 是 | 匹配后的处置：`allow`（直接放行）、`deny`（直接拒绝）、`ask`（每次询问） |
| `scope` | `string` | 否 | 规则有效范围：`turn-override`、`session-runtime`、`project`、`user`，在用户配置中默认 `user`；项目配置仅接受 `project` 和 `user` |
| `pattern` | `string` | 是 | 匹配模式，格式为 `工具名` 或 `工具名(参数模式)`，如 `Read`、`Bash(rm -rf*)` |
| `reason` | `string` | 否 | 规则说明，仅用于调试和审计 |

内置工具名见[内置工具](../reference/tools.md)。大多数支持规则参数的内置工具会定义自己的匹配对象，例如 `Bash(command-pattern)` 或 `Read(path-pattern)`。`AgentSwarm`、MCP 工具和自定义工具只能按工具名匹配，不支持参数模式。

```toml
[[permission.rules]]
decision = "allow"
pattern = "Read"

[[permission.rules]]
decision = "allow"
pattern = "Grep"

[[permission.rules]]
decision = "deny"
pattern = "Bash(rm -rf*)"

[[permission.rules]]
decision = "ask"
pattern = "Bash"
```

::: tip
MCP server 的声明配置写在 `~/.kimi-code/mcp.json` 或项目内 `.kimi-code/mcp.json` 中，不在 `config.toml` 里。交互式配置入口是 `/mcp-config`，详见 [Model Context Protocol](../customization/mcp.md)。
:::

## `environments`

`environments` 声明远程环境——SSH 主机、Docker 兼容容器或自定义启动命令——会话绑定后，Agent 的工具即在目标环境中执行。功能介绍、边界与限制见 [远程环境](../guides/remote-environment.md)。

每个条目以环境 id 为键：不超过 64 个字符，首尾不能有空白，`local` 和 `default` 是保留字。同一条目内 `type` 与 `command` 互斥。

远端工作目录必须是 POSIX 绝对路径或 Windows 盘符路径；相对路径和 `~` 不会展开。Git Bash 与启动器要求详见 [Windows 目标环境](../guides/remote-environment.md#windows-目标环境)。

可选的顶层 `default` 指定创建会话时未显式给出绑定时使用的环境。它必须指向一个已配置的条目，且该条目必须设置 `defaultCwd`——绑定由环境和工作目录成对构成，缺了工作目录的默认绑定会悬空。未设置 `default` 时，这些会话从 `local` 开始。TUI 的 `/new` 不用这个 default，而是保留当前环境。详见 [远程环境](../guides/remote-environment.md)。

环境配置节非法时，隐式会话创建不会直接失败：有历史有效声明时沿用历史声明，否则回退到本地环境并给出警告。这可能改变命令的执行位置；依赖配置的远程环境前，请先查看配置诊断。

### SSH 条目

| 字段 | 类型 | 是否必填 | 说明 |
| --- | --- | --- | --- |
| `type` | `string` | 是 | `"ssh"` |
| `host` | `string` | 是 | SSH 主机；经系统 `ssh` 启动，`~/.ssh/config`（用户、端口、密钥、`ProxyJump`、`ControlMaster`）照常生效 |
| `remoteBin` | `string` | 否 | 目标上 `kimi` 的路径：POSIX 默认 `~/.kimi-code/bin/kimi`，Windows 默认 `~/.kimi-code/bin/kimi.exe`。支持含空格的绝对路径、目标账号 home 下的 `~/` 路径，或 `PATH` 上的裸名（如 `kimi`） |
| `defaultCwd` | `string` | 否 | 绑定会话时工作目录的预填值，不在本机校验 |

### Docker 条目

| 字段 | 类型 | 是否必填 | 说明 |
| --- | --- | --- | --- |
| `type` | `string` | 是 | `"docker"` |
| `container` | `string` | 是 | 运行中的容器名或 id，经 `docker exec` 接入 |
| `context` | `string` | 否 | Docker context（例如 `orbstack`） |
| `remoteBin` | `string` | 否 | 容器内 `kimi` 的路径，默认为容器用户 home 下的 `~/.kimi-code/bin/kimi`；启动命令经 `docker exec … sh -c` 执行，`~` 前缀由容器内的 shell 展开 |
| `defaultCwd` | `string` | 否 | 绑定会话时工作目录的预填值 |

### command 条目

通用启动器形式，用于内置启动器未覆盖的环境（OrbStack 机器、`kubectl exec`、Apple Container、受管沙箱等）。`command` 与 `args` 描述如何进入目标：启动器必须在目标上执行跟在它后面的参数，`ssh host`、`kubectl exec -i pod --`、`docker exec -i container` 都是这样。Kimi Code 会在 `args` 末尾追加 `<remoteBin> exec-server`；`args` 已经调用 `exec-server` 时不追加。

| 字段 | 类型 | 是否必填 | 说明 |
| --- | --- | --- | --- |
| `command` | `string` | 是 | 启动器可执行文件：按 `PATH` 解析的名称，或绝对路径。解析结果落在工作目录内会被拒绝，项目无法用同名二进制冒名顶替启动器 |
| `args` | `array<string>` | 否 | 进入目标的启动器参数。某个参数已经调用 `exec-server` 时（例如 `--command "~/.kimi-code/bin/kimi exec-server"`），不再追加，按原样执行 |
| `env` | `table<string, string>` | 否 | 本机启动器进程的环境变量，不会传播到目标环境执行的命令中 |
| `remoteBin` | `string` | 否 | 目标上 `kimi` 的路径，追加在 `args` 之后，默认 `~/.kimi-code/bin/kimi`。应为不含空格和 shell 特殊字符的路径。只有经目标上的 shell 执行参数的启动器（如 ssh）会展开 `~`；`kubectl exec`、`docker exec` 这类原样传递参数的启动器需要绝对路径 |
| `defaultCwd` | `string` | 否 | 绑定会话时工作目录的预填值 |

```toml
[environments]
default = "dev-box"

[environments.dev-box]
type = "ssh"
host = "dev-box"
defaultCwd = "/home/me/projects"

[environments.dev-container]
type = "docker"
container = "myapp-dev"

[environments.sandbox]
command = "sandbox"
args = ["ssh", "i-1234567890", "--"]
env = { SANDBOX_TOKEN = "..." }
defaultCwd = "/home/me/kimi-code"

[environments.k8s]
command = "kubectl"
args = ["exec", "-i", "dev-pod", "--"]
remoteBin = "/root/.kimi-code/bin/kimi"
defaultCwd = "/workspace"
```

## `tui.toml`

除了 `config.toml`，CLI 还在同一目录下用一份配套的 `tui.toml` 保存终端界面与客户端偏好（`~/.kimi-code/tui.toml`，或覆盖后的 `$KIMI_CODE_HOME/tui.toml`）。它在首次运行时以默认值创建，交互式命令 `/config`、`/theme`、`/editor` 会自动写入，通常无需手动编辑。文件格式有误时，CLI 会回退到默认值并给出提示，而不是启动失败。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `theme` | `string` | `auto` | 配色主题：`auto`（跟随终端）、`dark`、`light`，或[自定义主题](../customization/themes.md)的名字 |
| `locale` | `string` | 自动探测 | 终端界面语言：`en` 或 `zh`，用 `/settings` 对话框即可切换并写入。未设置时，若 `KIMI_LANG` 或系统的 `LANG` / `LC_ALL` / `LC_MESSAGES` 表明是中文则取 `zh`，否则取 `en`；显式设置可固定为某一种语言 |
| `tui_mode` | `string` | `fullscreen` | 界面布局：`regular` 渲染进终端滚动缓冲区；`fullscreen` 接管鼠标，支持滚轮翻会话记录与面板、拖选复制、点击选中列表行与标签，以及在问题对话框中点选选项；`textual`（实验性）以独立 sidecar 进程运行 Rust textual-rs 前端，pi-tui 完全不启动、终端由 sidecar 独占，需先在 `apps/kimi-code/rust` 执行一次 `cargo build`；切换后需重启生效 |
| `copy_on_select` | `boolean` | `true` | 仅全屏模式：选中文本即复制；也可以按 `Ctrl-C` 复制 |
| `wheel_scroll_lines` | `string` / `number` | `auto` | 仅全屏模式：每次滚轮事件滚动的行数。`auto` 跟随终端上报的滚轮行为；正整数表示固定行数 |
| `render_latex` | `boolean` | `true` | 将 Markdown 消息中的 LaTeX 公式（`$…$`、`$$…$$`）渲染为 Unicode 文本；`false` 则保留原始源码 |
| `disable_paste_burst` | `boolean` | `false` | 禁用非 bracketed paste 的粘贴突发兜底；默认开启，避免快速多行粘贴被逐行提交 |
| `cache_expiry_hint` | `boolean` | `true` | resume 或长时间空闲后发消息时，若上下文缓存可能过期则提醒，可先压缩或新建会话（仅 v2 引擎） |
| `auto_session_title` | `boolean` | `true` | 首个完成的轮次后由 TUI 自动生成会话标题；设为 `false` 只关闭 TUI 的触发，不影响 `config.toml` 中的全局 `auto_session_title` |
| `follow_up_behavior` | `string` | `queue` | Agent 工作期间按 `Enter` 是将消息排队（`queue`）还是注入正在运行的轮次（`steer`） |
| `[editor].command` | `string` | `""` | 编写长输入用的外部编辑器命令；留空则回退到 `$VISUAL` / `$EDITOR` |
| `[notifications].enabled` | `boolean` | `true` | 是否发送桌面通知 |
| `[notifications].notification_condition` | `string` | `unfocused` | 何时通知：`unfocused`（仅终端失去焦点时）或 `always`（总是） |
| `[upgrade].auto_install` | `boolean` | `true` | 是否自动安装新版本 |
| `[markdown].mermaid` | `string` | `final` | 在终端里把 Mermaid 代码块画成图：`final` 在代码块结束后渲染，`off` 保留高亮源码 |
| `[transcript].tool_call_density` | `string` | `compact` | `fullscreen` 模式下的工具调用密度：`compact`、`balanced` 或 `detailed` |
| `[transcript].thinking` | `string` | `grouped` | `fullscreen` 模式下的思考折叠：`grouped` 或 `ungrouped` |
| `[status_line].items` | `string[] \| null` | `null` | 底部状态栏第一行的内置槽位及顺序：`mode`、`goal`、`model`、`tasks`、`cwd`、`git`、`tips`；`null` 表示沿用内置布局，未知 id 跳过并告警 |
| `[status_line].command` | `string \| null` | `null` | 自定义状态栏命令：stdout 首行替换状态栏，stdin 收 JSON 快照；`null` 表示关闭。上限 300ms、每秒一次，失败回退内置布局 |

<details>
<summary>command 的 stdin 输入</summary>

model、cwd、git 分支、permission 模式、plan 模式、spec 模式、swarm 模式、hello-world 模式、tower 模式、上下文用量、session id、版本。

</details>

```toml
# ~/.kimi-code/tui.toml
theme = "auto" # "auto" | "dark" | "light" | 自定义主题名
# tui_mode = "fullscreen" # "fullscreen" | "regular" | "textual"（"textual" 为实验性）
copy_on_select = true # 仅全屏模式：false 表示按 Ctrl-C 才复制
wheel_scroll_lines = "auto" # 仅全屏模式："auto" 或每次滚轮事件滚动的行数（如 1、2、3、5、10）
render_latex = true # false 表示消息中的 LaTeX 公式保留原始源码
disable_paste_burst = false # true 表示禁用非 bracketed paste 的粘贴突发兜底
cache_expiry_hint = true # false 表示关闭 resume / 空闲提交时的"缓存已过期"提醒弹窗
auto_session_title = true # false 表示 TUI 不在首个完成的轮次后自动生成会话标题
# follow_up_behavior = "queue" # "queue" | "steer"

[editor]
command = "" # 留空则使用 $VISUAL / $EDITOR

[notifications]
enabled = true
notification_condition = "unfocused" # "unfocused" | "always"

[upgrade]
auto_install = true

# [markdown]
# mermaid = "final" # "final" | "off"

[transcript] # 仅 fullscreen 模式生效
tool_call_density = "compact" # "compact" | "balanced" | "detailed"
thinking = "grouped" # "grouped" | "ungrouped"

# [status_line]
# items = ["mode", "goal", "model", "tasks", "cwd", "git", "tips"]
# command = "~/.kimi-code/statusline.sh"
```

修改在下次启动时生效，或用 `/reload-tui` 立即生效（只重载 `tui.toml`）；`/reload` 会同时重载 `config.toml` 和 `tui.toml`。

## 项目级本地配置

除了 `~/.kimi-code` 下的用户级文件，Kimi Code 还会读取位于 `<项目根目录>/.kimi-code/local.toml` 的项目级本地配置文件。它保存的是与某一个项目检出相关、通常不应与队友共享的设置。

该文件会在你通过 [`/add-dir`](../reference/slash-commands.md) 添加额外工作目录并选择记入项目时自动创建，通常无需手动编辑。

### `[workspace]`

`[workspace]` 表用于存放项目级的工作区设置：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `additional_dir` | `array<string>` | 否 | 额外工作目录列表（绝对路径）；在 `/add-dir` 确认"记住此目录"时自动写入，该项目每个会话可用 |

```toml
[workspace]
additional_dir = ["/absolute/path/to/shared"]
```

目录以绝对路径存储，与具体机器相关。因此建议把 `.kimi-code/local.toml` 加入项目的 `.gitignore`，避免被提交。

除了 `local.toml`，项目 `.kimi-code/` 目录还可以放 `mcp.json`（项目级 MCP server），受工作区信任门控：在启动提示中选择信任该项目后才生效。详见 [Model Context Protocol](../customization/mcp.md)。

## 组织受管策略

企业 IT 管理员可以通过操作系统级管理员目录统一下发配置、指令、hooks、MCP server、受管插件和允许/拒绝约束（例如通过 MDM，即向员工设备推送配置的设备管理工具部署）。Kimi Code 只读取该目录，永远不会向其中写入内容。完整字段与行为说明见[组织受管策略](./managed-policy.md)。

受管根目录的默认位置因平台而异：

| 平台 | 默认目录 |
| --- | --- |
| macOS | `/Library/Application Support/Kimi/Code/` |
| Linux | `/etc/kimi/code/` |
| Windows | `C:\Program Files\Kimi\Code\` |

该路径固定由操作系统决定，不能通过环境变量或用户配置修改，防止普通用户将查找路径重定向到空目录以绕过管控。目录不存在时，Kimi Code 的行为与之前完全一致。

### 受管文件

| 文件 | 作用 |
| --- | --- |
| `config.toml` | 最高优先级的配置值，使用与用户 `config.toml` 相同的 snake_case 字段结构 |
| `config.d/*.toml` | 额外配置分片，按文件名排序依次合并到 `config.toml` 之后 |
| `policy.toml` | 针对模型、权限模式、hooks、工具、MCP server 和插件的允许/拒绝约束 |
| `AGENTS.md` | 追加到系统提示词末尾的组织级指令 |
| `rules/*.md` | 额外指令分片，按文件名排序追加在 `AGENTS.md` 之后 |
| `mcp.json` | 只读的 `managed` MCP 来源（`{ "mcpServers": { ... } }`），优先级高于所有其他 MCP 来源 |
| `plugins/<dir>/` | 只读的受管插件包（`kimi.plugin.json` 或 `.kimi-plugin/plugin.json`），同名时遮蔽用户自装插件且不可被禁用或卸载 |

受管 `config.toml` 与 `config.d/*.toml` 中的配置值覆盖用户 `config.toml`、环境变量覆盖项和运行时设置。其中两节采用追加而非替换用户数组：`[[hooks]]` 先于用户和插件 hooks 执行，`[[permission.rules]]` 先于所有其他权限规则评估。

受管的 `AGENTS.md` 与 `rules/*.md`（合计上限 64 KB）在每次请求时追加到主 Agent 和 subagent 的系统提示词末尾；上下文压缩、生成会话标题等内部调用不追加。这些内容不会写入会话快照，因此修改后在下一轮对话以及恢复旧会话时都会生效。

`mcp.json` 中的 server 作为只读的 `managed` 来源随会话启动，即使项目未受信任也会生效，用户无法禁用或覆盖。低优先级来源中的同名 server 不会启动；将某个条目设为 `{ "enabled": false }` 可在所有其他来源中禁用该名称的 server。`stdio` server 的相对 `cwd` 按受管根目录解析。

### `policy.toml` 约束

`policy.toml` 限制用户和低优先级来源可选用的取值。字符串列表支持精确名称或 `*` 通配符；未知小节或字段会被忽略并在启动时告警，已知字段类型或取值非法会导致启动失败。

```toml
[models]
allowed_providers = ["kimi"]
allowed_models = ["kimi-code/*"]
denied_models = ["*/legacy-*"]

[permission]
allowed_modes = ["manual", "yolo"]
allow_managed_rules_only = true

[hooks]
allow_managed_only = false
disabled = ["Notification"]

[tools]
disabled = ["FetchURL"]

[mcp]
allow_managed_only = false
allowed_servers = ["org-*"]
denied_servers = ["org-legacy-*"]

[plugins]
allow_managed_only = false
allowed_plugins = ["acme-*"]
denied_plugins = ["acme-legacy-*"]
```

| 小节 | 字段 | 作用 |
| --- | --- | --- |
| `[models]` | `allowed_providers`、`allowed_models`、`denied_models` | 限制可用供应商（按供应商名称或类型匹配）和模型（按别名或模型 ID 匹配） |
| `[permission]` | `allowed_modes`、`allow_managed_rules_only` | 限制可用权限模式；`allow_managed_rules_only = true` 时忽略非受管来源的 `allow` 规则及此前的会话审批记录 |
| `[hooks]` | `allow_managed_only`、`disabled` | `allow_managed_only = true` 时只执行受管 hooks；`disabled` 关闭列出的 hook 事件 |
| `[tools]` | `disabled` | 隐藏并阻止执行列出的工具（匹配规则与 `config.toml` 的 `[tools] disabled` 相同） |
| `[mcp]` | `allow_managed_only`、`allowed_servers`、`denied_servers` | `allow_managed_only = true` 时屏蔽所有非受管 MCP 来源（受管插件的 MCP 仍生效）；`allowed_servers` 和 `denied_servers` 对所有来源的 server 名称生效 |
| `[plugins]` | `allow_managed_only`、`allowed_plugins`、`denied_plugins` | `allow_managed_only = true` 时仅加载受管插件并阻止内置能力自动安装；`allowed_plugins` 和 `denied_plugins` 对所有来源的插件 ID 生效 |

### 信任校验与会话恢复

为防止本机普通用户篡改策略，所有受管目录和文件都必须归管理员所有，且普通用户不可写：

- **macOS 和 Linux**：属主为 `root`（`uid 0`），不能是符号链接，且不能有 group/other 写权限（例如目录权限为 `755`、文件权限为 `644`）。
- **Windows**：属主为 `SYSTEM` 或 `Administrators`，不能是符号链接或重解析点（reparse point），且不能向非管理员账户授予写入、修改或删除权限。

未通过校验的文件或子目录会被跳过，并输出包含具体路径的告警。如果可信文件读取失败，或未通过 TOML、JSON、schema 校验（或指令合计超过 64 KB），启动会直接失败并指出具体文件。

当受管 `config.toml` 设置了 `default_model` 或 `default_permission_mode`，或 `policy.toml` 对其作出限制时，用户无法通过 `-m`、`--yolo`、`--auto`、`/model` 或 subagent 设置切换到被禁用的模型或权限模式，相关操作会被拒绝并提示 `Blocked by managed policy`。恢复（resume）或分叉（fork）旧会话时，会按当前策略重新校验快照中的模型、权限模式、工具和规则：越界值会回落到受管默认值（未钉住权限模式时回落为 `manual`）并发出告警；若没有任何合法模型可用，则拒绝恢复会话。

## 下一步

- [平台与模型](./providers.md) — 各供应商类型（Kimi、Claude、OpenAI、Gemini）的接入示例
- [配置覆盖](./overrides.md) — CLI 选项、配置文件、环境变量的优先级规则
- [环境变量](./env-vars.md) — `KIMI_CODE_HOME` 等运行时变量的完整列表
