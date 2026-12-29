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

### 某一段写错时

某一段校验不通过时（例如 `[permission]` 下的 `rules` 写成了字符串，而不是规则列表），Kimi Code 会忽略这一段现在写的内容，照常运行。这时生效的是哪套值，取决于这一段是什么时候写错的：启动时就已经写错的，这一段用默认值；运行中把原本合法的一段改错的，继续沿用这一段上一次合法的内容，直到你改好文件。重启之后，仍然写错的段会改用默认值。同时给出一条警告，写明是哪一段、哪个键出错，例如 `Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string`。终端界面在启动时、以及运行中把文件改错时，把警告显示在对话里；桌面端和 Web 界面显示一条提示，直到你手动关掉；使用 `kimi acp` 时，编辑器在每个会话里显示。

## 完整示例

以下示例覆盖最常用的配置项，可直接复制后按需修改：

```toml
default_model = "kimi-code/k3.1-pro"
default_permission_mode = "manual"
default_plan_mode = false
merge_all_available_skills = true
telemetry = true

[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.kimi.com/coding/v1"
api_key = ""

[models."kimi-code/k3.1-pro"]
provider = "managed:kimi-code"
model = "k3.1-pro"
max_context_size = 1048576 # 1M 上下文需要 Pro 及以上档位（老套餐为 Allegretto 及以上）。
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
display_name = "K3.1 Pro"
support_efforts = [ "low", "high", "max" ]
default_effort = "high"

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
command = "node ~/.kimi-code/hooks/check-bash.mjs"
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
| `cloud_instructions` | `boolean` | `true` | 在 CLI 或桌面端使用已登录的 Kimi Code 模型时，如果云端为该模型下发了调优过的内置指令，main agent 是否用它替代打包的内置指令；设为 `false` 则始终使用打包的指令。未引用 `${base_prompt}` 的 `SYSTEM.md` 或 Agent 文件始终使用自己的正文 |
| `telemetry` | `boolean` | `true` | 是否启用匿名遥测；显式设为 `false` 时关闭 |
| `auto_session_title` | `boolean` | `true` | 是否允许客户端自动生成会话标题；显式设为 `false` 时关闭 |
| `disable_feedback_survey` | `boolean` | `false` | 关闭 CLI 和桌面端偶尔出现的会话评分提示 |
| `update_channel` | `"latest" \| "canary" \| "stable"` | — | 更新渠道；`stable` 只以较低频率接收经过验证的正式版，本地版本更高时不自动降级 |
| [`providers`](#providers) | `table` | `{}` | API 供应商表 |
| [`models`](#models) | `table` | — | 模型别名表 |
| [`thinking`](#thinking) | `table` | — | Thinking 模式默认参数 |
| [`loop_control`](#loop-control) | `table` | — | Agent 循环控制参数 |
| [`auto_review`](#auto-review) | `table` | — | "Ask When Needed" 和 "Never Ask" 模式下的实验性 LLM 复核 |
| [`prompt_prediction`](#prompt-prediction) | `table` | `{ enabled: true }` | 下一条提示词预测（空输入框中的占位建议） |
| [`task`](#task) | `table` | — | 后台任务与 Tower Agent 运行参数；`background` 为 legacy 配置节名称 |
| [`tools`](#tools) | `table` | — | 全局工具开关 |
| [`skills`](#skills) | `table` | — | 按名称或路径禁用 Skill |
| [`image`](#image) | `table` | — | 图片压缩参数 |
| [`workspace`](#workspace-trust) | `table` | — | 工作区设置，包括信任机制 |
| [`services`](#services) | `table` | — | 内置外部服务配置 |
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
| `api_key` | `string` | 否 | API 密钥，明文写在配置文件里 |
| `api_key_env` | `string` | 否 | 指定一个 shell 环境变量名，从该变量读取 API 密钥，密钥不写入配置文件；每次请求时读取。与 `api_key`、`oauth` 互斥；变量未设置或为空时请求报错并指明变量名 |
| `base_url` | `string` | 否 | API 基础 URL |
| `search_url` | `string` | 否 | 该供应商下模型使用的可选 `WebSearch` 端点 URL（携带该供应商的凭证鉴权） |
| `feedback_url` | `string` | 否 | 该供应商下模型使用的可选 `/feedback` 端点 URL（携带该供应商的凭证鉴权） |
| `oauth` | `table` | 否 | OAuth 凭据引用（`storage`、`key` 两个字段），由登录流程自动注入，通常无需手写 |
| `env` | `table<string, string>` | 否 | 供应商凭证的备用来源，见 `env` 子表 |
| `custom_headers` | `table<string, string>` | 否 | 每次请求附加的自定义 HTTP 头 |
| `registry` | `string` | 否 | 该供应商导入自哪个 [`provider_registries`](#provider-registries) 条目，由 api.json 导入写入。设置后供应商从这个源读取凭证，自身的 `api_key`、`api_key_env` 只是供旧版本读取的副本，会被忽略；不能设置 `oauth` |

**`env` 子表**：可以把供应商惯用的键名（如 `KIMI_API_KEY`）写在 `[providers.<name>.env]` 里，作为 `api_key` / `base_url` 的备用来源。这个子表**只在配置文件里读取**，不会修改 shell 环境：

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

优先级：`api_key` 或 `api_key_env`（互斥替代项，只能设置其中一个）> `env` 子表键（两者都不存在时才读）> 全部缺失时启动报错。刷新 `/models` 时，声明的变量未设置或为空的供应商会被记为失败，不影响其他供应商。

## `provider_registries`

每一项对应一个通过 `kimi provider add`、TUI 或桌面端设置导入的自定义 registry（列出多个供应商的 `api.json` 文档，下文称 api.json 源）。导入时创建这一项，并让它列出的每个供应商通过 `registry` 指向它。源的密钥以这里为准：轮换一次，源下所有供应商同时生效。导入、刷新和在桌面端设置里改密钥时，还会把同一把密钥复制到每个供应商的 `api_key`（或 `api_key_env`），供尚未升级的旧版本读取；当前版本忽略这份副本，手动修改它不会生效。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `url` | `string` | 是 | 源的地址。用同一个地址再次导入时复用这一项 |
| `api_key` | `string` | 否 | 拉取源时作为 Bearer token 发送的密钥，源下所有供应商的请求也用它 |
| `api_key_env` | `string` | 否 | 改从这个 shell 环境变量读取上述密钥。与 `api_key` 互斥 |
| `exclude` | `string[]` | 否 | 你从这个源里删除过的供应商 id，刷新时跳过它们。用同一个地址再次导入时清空 |

```toml
[provider_registries.llm-corp-example-com]
url = "https://llm.corp.example.com/api.json"
api_key = "sk-xxx"

[providers.corp-openai]
type = "openai"
base_url = "https://llm.corp.example.com/openai/v1"
registry = "llm-corp-example-com"
```

条目的 id 由源的域名生成。在桌面端设置里删除源中的某一个供应商时，它会被记进 `exclude`；删除源里最后一个供应商，或者选择 **移除 api.json 源**，会把整个条目连同它下面的供应商一起删掉。旧版本写下的配置（每个导入的供应商各自带 `api_key` 和 `source` 子表）会在下次启动或刷新时自动迁移成这种结构。旧版本读不了迁移后的结构，降级后需要重新导入一次。

## `models`

`models` 表的每一项定义一个模型别名（即 `default_model` 或 `-m` 参数里使用的名称），以唯一名称为 key。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `provider` | `string` | 是 | 使用的供应商名称，必须在 `providers` 中定义 |
| `model` | `string` | 是 | 调用 API 时实际传给服务端的模型 ID |
| `max_context_size` | `integer` | 是 | 最大上下文长度（token 数），必须 ≥ 1 |
| `max_input_size` | `integer` | 否 | 模型声明的单次请求输入上限；压缩、溢出检查与用量比率优先使用它，补全预算仍用总窗口 |
| `max_output_size` | `integer` | 否 | 单次请求的输出 token 上限（对应 `max_tokens`），目前仅 `anthropic` 供应商读取 |
| `capabilities` | `array<string>` | 否 | 显式追加的能力标签：`thinking`、`always_thinking`、`image_in`、`video_in`、`audio_in`、`tool_use`、`dynamically_loaded_tools`，只能追加不能移除 |
| `support_efforts` | `array<string>` | 否 | 模型接受的 Thinking 档位；解析时配置值不受支持会回落到模型的 `default_effort` 并同步给 UI；选列表外的值会报错，managed 刷新会改写（固定请用 overrides） |
| `default_effort` | `string` | 否 | 模型的默认 Thinking 档位；managed/open-platform 刷新可能改写，固定请用 [模型覆盖项](#模型覆盖项) |
| `off_effort` | `string` | 否 | 关闭 Thinking 时在线上传输的 effort 编码（如 xai grok 的 `none`）；对默认就会推理的模型，这是真正关闭推理的唯一方式 |
| `fold` | `boolean` | 否 | 为 `true` 时在模型选择器中收进「更多模型」入口，仍可在搜索中找到；默认 `false`，managed 刷新会改写 |
| `upgrade` | `object` | 否 | 自定义 registry 的模型升级声明（`model`、`migration_markdown` 和可选 `retirement_at`）；managed 刷新会改写 |
| `base_url` | `string` | 否 | 模型级端点覆盖（catalog 导入网关模型时写入）；解析时优先于供应商的 `base_url`，仅与 `protocol` 配合时生效 |
| `display_name` | `string` | 否 | UI 中显示的名称，未设时回退到 `model` |
| `reasoning_key` | `string` | 否 | 仅 `openai` 供应商；网关用非标准字段名返回推理内容时才需要设置，默认自动识别 `reasoning_content` 等 |
| `adaptive_thinking` | `boolean` | 否 | 仅 `anthropic` 供应商；强制开关 adaptive thinking，省略时按模型名自动推断（Claude ≥ 4.6 用 adaptive） |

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

subagent 默认继承 main agent 正在运行的模型。`[secondary_model]` 节把这件事变成可配置的：固定让所有 subagent 使用某一个模型，或准备一批候选模型（模型池）由 main agent 在每次派生时从中挑选。典型用法是给不需要主模型能力的子任务换一个更便宜的模型。

### subagent 模型池

模型池始终可用，无需任何开启动作；未配置 `[secondary_model]` 时，subagent 继承调用方模型。

最小配置只在 `[secondary_model.models]` 中写一个条目，所有 subagent 都会固定运行在这个模型上：

```toml
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = ""
```

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `models` | `table<string, string \| table>` | — | 候选模型及其挑选提示与档位；key 为 [`[models]`](#models) 条目别名，value 为提示字符串或 `{ description, effort }` 内联表 |
| `providers` | `string[]` | — | 把这些供应商当前在 [`[models]`](#models) 下配置的全部模型加入候选，随供应商模型刷新自动增减；与 `models` 同时点名同一别名时，以 `models` 条目为准 |
| `follow_main` | `boolean` | — | 设为 `true` 时，候选中加入保留值 `inherit`，选中它的 subagent 继承调用方当前的模型与 Thinking 档位 |
| `rule` | `string` | — | 总体挑选规则，候选不少于 2 个时随可选模型列表注入 main agent 上下文 |

字段之间的约束：

- 候选集合是 `models` 的 key、`providers` 下配置的全部模型；开启 `follow_main` 时再加上保留值 `inherit`。可选模型列表按 [`[models]`](#models) 中条目的顺序列出候选（`inherit` 排在最前，未在 `[models]` 中配置的别名排在最后），与本节的书写顺序无关。
- `models`：字符串 value 等价于只写 `description`，中英文均可，空字符串表示只列出别名、不给提示。未设置 `effort` 时保存配置仍写成纯字符串，只有显式设置 `effort` 时才写成 `{ description, effort }` 表；内联表与 `[secondary_model.models."<alias>"]` 子表两种写法等价。
- `providers`：按供应商 ID 动态展开 `[models]` 里的条目，供应商刷新新增或下架模型时，可选模型列表在下一回合自动更新；某个供应商暂时没有已配置模型时，它贡献 0 个候选。如果全部来源展开后没有任何候选且未开启 `follow_main`，派生会报配置错误，不会静默回退到主模型。在 `models` 里为其中某个模型单独写描述或 `effort` 会覆盖默认值，无需把整组模型抄进 `models`。
- `follow_main`：只在已有池条目（`models` 或 `providers`）时生效；单独写 `follow_main = true` 等同于未配置本节。
- `rule`：候选只有 1 个时不注入，因为 main agent 没有可挑选的余地；规则会保留在配置里，候选重新变为 2 个及以上时恢复生效。
- 条目 `effort`：候选中的每个模型都必须支持自己条目上写的档位；未写 `effort` 的模型使用自己的默认档位。

下面的配置把 Kimi 订阅下的全部已配置模型加入候选，并给其中一个模型单独写了说明：

```toml
[secondary_model]
follow_main = true
providers = ["managed:kimi-code"]
rule = "常规检索与总结优先使用轻量模型，复杂任务使用高阶模型。"

[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "速度快，适合小改动与总结。"
```

池别名和 `providers` 引用的是供应商与 `[models]` 的当前配置：如果之后删除供应商、登出账号，或其刷新后的模型列表不再包含 `models` 中列出的某个别名，会话仍可正常启动，main agent 不受影响，但每次绑定到该别名的派生都会报出指明失效别名的配置错误；它是唯一候选时，所有派生都会失败。修正或移除对应条目即可恢复。系统不会自动改写 `[secondary_model]` 节。在桌面端或 Web 设置页中，无法解析的模型会标注「不可用」，已删除的供应商仍列在「候选模型」中，可以直接在那里移除。

在交互式 TUI 中，可以用 [`/secondary-model`](../reference/slash-commands.md) 命令（别名 `/subagent-model`）让 subagent 只用一个模型：不带参数或传入模型别名时打开模型选择器，选择后将 `[secondary_model.models]` 设为仅含该模型，并移除其他候选（连同它们的描述）、`providers` 和 `follow_main`；所选模型已有的描述与档位以及 `rule` 会保留。已有多个候选时，选择器标题会提示选择后将替换现有候选池，按 Esc 可取消。`/secondary-model follow`（同义词 `reset`、`clear`、`off`）清空本节并恢复跟随主模型。

在桌面端或 Web 设置页的「智能体与会话 → 子智能体」下，「候选模型」多选框支持同时勾选「跟随当前会话」（对应 `follow_main`）和多个具体模型。每个供应商分组下还有「全部模型」选项：勾选后该供应商当前及后续刷新的模型都会加入候选，组内模型自动勾选；仍可单独编辑描述和 Thinking 档位（写入 `models` 覆盖），取消「全部模型」时移除该供应商下的全部已选模型。在下拉框或下方列表中移除整组选中的某个模型时（从下方列表移除有多个模型的整组中的某一项前会先弹出确认），该供应商不再整组选中（复选框转为半选态），其余模型改为单独选中并保留已有的描述和档位，此后该供应商新增的模型不再自动加入。已选模型逐行展示，可为每个具体模型选择实际生效的 Thinking 档位（不支持 Thinking 的模型标注「不支持思考」；仅单一固定档位的模型直接显示档位文本；未单独设置时显示模型自己的默认档位）。移除模型或整组供应商立即生效，其描述随之移除；在下方列表中移除最后一个具体模型后回到仅跟随当前会话（已有的规则会保留），而在下拉框内可先取消全部勾选再勾选新候选（未选任何项时按 Esc 或切走页面将放弃清空并保留原选择）。描述和规则的修改在编辑框失去焦点或关闭设置时自动保存，按 Esc 或点「取消」放弃。平级的「模型选择规则」卡片始终显示且可编辑，可添加、点击文本或按钮修改、清空规则；规则在实际候选模型不少于 2 个（含「跟随当前会话 + 1 个具体模型」）时生效。配置了 SSH 主机时，该区块会注明这些设置仅对本机项目生效。所有修改实时生效，当前会话下一次派生即按新配置执行，无需重启会话。

配置模型池后，subagent 只会运行在候选模型上：当实际候选只有 1 个时，新的 subagent 自动绑定到该模型，系统提醒只把这个模型及其描述、档位告知 main agent，不要求传 `model`；当实际候选有 2 个及以上时，可选模型列表通过系统提醒注入上下文，main agent 每次派生新的 subagent 都必须通过 `Agent`、`AgentSwarm`（带 `items` 时）和 Tower 的 `tower.spawn`（在 `TowerExec` 内，用于 worker）的 `model` 参数指定其中一个（Tower 的 reviewer 可以省略 `model`，此时继承 Tower 当前模型）。系统提醒中 `follow_main` 列为 `inherit` 一条（注明当前主模型），条目档位标注 `[effort: ...]`，`rule` 附在 `Selection rule:` 之后，因此会话运行中修改 `[secondary_model]` 不会改变工具定义。池 key 只能引用已配置的 [`[models]`](#models) 条目。下面的 `kimi-code/*` 别名由 `/login` 自动提供：

```toml
[secondary_model]
follow_main = true
rule = "检索、阅读、总结与简单修改优先使用轻量模型；复杂推理、架构设计与深度调试使用主模型。"
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "速度快但单价较高。适合日常重构、代码解释、小改动、总结等看重响应速度的任务。"
"kimi-code/kimi-for-coding" = "均衡的编码主力。适合大多数功能开发和代码修改任务。"
```

`model` 参数的取值规则：

- 未配置模型池时，subagent 继承调用方的模型与 Thinking 设置，不注入可选模型列表，传入任何 `model` 都会被拒绝。
- 实际候选只有 1 个时，系统提醒只告知这个模型，省略 `model` 会自动绑定到该唯一候选（显式传入该候选别名也允许；Tower reviewer 省略时仍继承 Tower 当前模型）。
- 实际候选不少于 2 个时，只接受候选模型，省略 `model` 会使本次派生报错并列出可选值。开启 `follow_main` 时，`inherit` 始终是候选之一，传入它会继承主会话当前的模型与实时 Thinking 档位。传入池别名始终按池条目自身的档位绑定，即使该别名就是主会话当前的模型。未开启 `follow_main` 时，main agent 自己的模型不是候选：如果希望难的子任务能用主模型，开启 `follow_main` 或把主模型的别名写进模型池。
- 绑定池中别名时，Thinking 档位取该条目的 `effort`；未设置时使用所绑定模型自己的默认档位（模型声明且在 `support_efforts` 中的 `default_effort`，否则取 `support_efforts` 的中间项）。全局 `[thinking]` 节（包括 `enabled` 和 `effort`）只作用于 main agent，不影响池中模型；想让池中模型关闭 Thinking，请在条目上写 `effort = "off"`。
- 传入不在可选列表中的值时，本次派生报错并列出可选值；恢复已有 subagent 或未传 `items` 调用 `AgentSwarm` 时传入 `model`，也会报错。

### 为池内条目配置不同 Thinking 档位

在 `[secondary_model.models]` 中把条目写成 `{ description, effort }` 内联表，就能为单个模型固定 Thinking 档位；未写 `effort` 的条目使用所绑定模型自带的默认档位：

```toml
[secondary_model.models]
"kimi-code/kimi-for-coding-highspeed" = "日常检索与小改动。"
"kimi-code/k3.1-pro" = { description = "最难的子任务，固定使用 max 档位。", effort = "max" }
```

条目的 `effort` 应从模型的 `support_efforts` 列表中选择。允许关闭 Thinking 的模型还可以使用 `off`。K3.1 Pro 必须开启 Thinking，支持 `low`、`high`（默认）和 `max`。派生绑定到 `effort` 不受支持的条目时会报错并指明对应别名，池中其他条目不受影响。

如果希望把某个档位封装成独立别名、供 main agent 和 subagent 共用，也可以为同一底层模型注册一个「变体」条目，让 main agent 选别名时同时选定档位：

1. 在 [`[models]`](#models) 中为同一底层模型再注册一个条目，用 [`[models."<alias>".overrides]`](#模型覆盖项) 只覆盖 `default_effort`。
2. 把原别名和变体别名都放进模型池。

```toml
# /login 提供的 "kimi-code/k3.1-pro" 默认使用 high 档位。
# 这里为同一模型注册一个 max 档位变体。
[models."k3.1-pro-max"]
provider = "managed:kimi-code"
model = "k3.1-pro"
max_context_size = 1048576 # 按你的套餐复制 "kimi-code/k3.1-pro" 条目中的值。
capabilities = [ "thinking", "always_thinking", "image_in", "video_in", "tool_use" ]
support_efforts = [ "low", "high", "max" ]

[models."k3.1-pro-max".overrides]
default_effort = "max"

[secondary_model.models]
"kimi-code/k3.1-pro" = "默认 high 档位。适合大多数实现、分析和多轮交互任务。"
"k3.1-pro-max" = "同一模型的 max Thinking 档位。适合最难的子任务。"
```

变体有两个前提：

- 底层模型必须声明了 `support_efforts`。
- 变体是独立条目，不会继承被指向条目的字段：`capabilities`、`support_efforts` 等元数据要完整照抄，否则 `default_effort` 不生效（它必须是 `support_efforts` 列表中的值）。

另外注意 main agent 与 subagent 的不对称：对 main agent，全局 `[thinking].effort` 一旦设置就压过变体的 `default_effort`；对绑定池内别名的 subagent，全局 `[thinking]` 不生效，档位只来自条目 `effort` 或变体自己的 `default_effort`。取值与回落规则同 [`[models]` 条目的 `default_effort`](#models)。

::: warning 注意
配置错误一律直接报错，不做静默回退。这些错误不会阻止会话的创建、恢复（resume）与 fork；出现以下情况时，该次派生会报出指明对应条目的配置错误：

- 派生绑定的别名无法解析到已配置的 [`[models]`](#models) 条目。
- 派生绑定的模型不支持其条目上写的 `effort`。
- 保留别名 `inherit` 成了池中候选（写在 `models` 里，或由 `providers` 展开得到）。
- 未开启 `follow_main`，且 `models`、`providers` 展开后没有任何可用候选（例如所选供应商当前都没有配置模型）；`providers` 中有未配置的供应商时，报错会点名该供应商。

每次派生都按当前配置检查，因此会话运行中修改的配置从下一次派生起生效。除上述情况外，`providers` 中未配置的供应商会被跳过；在桌面端或 Web 设置页中，它仍列在「候选模型」中，可以直接取消勾选。
:::

## `model_overrides`

`model_overrides` 覆盖当前活跃模型的请求参数，对该模型的所有请求生效（对话轮次、子 Agent、上下文压缩等）；未设置的字段保持默认。表名写成 `[modelOverrides]` 等价。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `temperature` | `number` | — | 每次请求的采样温度 |
| `top_p` | `number` | — | 每次请求的核采样 `top_p` |
| `thinking_keep` | `string` | — | 思考内容在后续请求中的保留策略，覆盖 `[thinking] keep` |
| `max_completion_tokens` | `integer` | — | 单次请求补全 token 的硬上限 |
| `stream` | `boolean` | `true` | 是否使用流式请求；设为 `false` 时改用非流式（每次请求等待模型一次性返回完整回复，而不是逐段推送），支持 OpenAI / Anthropic / OpenAI Responses / Google GenAI 协议 |

```toml
[model_overrides]
stream = false
```

每个字段都有优先级更高的环境变量对应项：`stream` 对应 `KIMI_CODE_MODEL_STREAM`，其余对应 `KIMI_MODEL_TEMPERATURE`、`KIMI_MODEL_TOP_P`、`KIMI_MODEL_THINKING_KEEP`、`KIMI_MODEL_MAX_COMPLETION_TOKENS`，详见[环境变量](./env-vars.md#运行时开关)。

::: warning 注意
Anthropic 官方 SDK 会拒绝预计生成时间超过 10 分钟的非流式请求（例如 `max_tokens` 超过约 `21333` 或超出模型的非流式上限）。对 Anthropic 协议开启 `stream = false` 时，请通过模型的 `max_output_size` 或 `max_completion_tokens` 将输出上限控制在允许范围内；长时间思考的超时可配合 `KIMI_CODE_LLM_HEADERS_TIMEOUT_MS` 调整。
:::

## `thinking`

`thinking` 设置 Thinking 模式的全局默认行为。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 新会话是否默认开启 Thinking，设为 `false` 可强制关闭 |
| `effort` | `string` | — | Thinking 强度：`low`/`medium`/`high`/`xhigh`/`max`；不在模型支持列表时回落默认档 |
| `keep` | `string` | `"all"` | 保留思考透传；`kimi` 以 `thinking.keep` 发送，`anthropic` 以 `clear_thinking_20251015` 编辑发送（走 beta API）；关值可禁用；Thinking 开启时注入，可被同名环境变量覆盖 |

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
| `reserved_context_size` | `integer` | — | 预留给模型输出的 token 数。仅当该值大于 0 且小于窗口大小时生效 |
| `compaction_trigger_ratio` | `number` | `0.85` | 触发上下文自动压缩的用量比例；接受 `0.5` 到 `0.99`（含边界）的值 |
| `compaction_max_attempts` | `integer` | `5` | 压缩请求失败后的最大总尝试次数（含首次尝试） |

默认情况下，上下文用量达到窗口的 85% 时触发自动压缩。如果还设置了 `reserved_context_size`，剩余空间降到预留值时也会触发压缩，两个条件以先达到的为准。要沿用之前预留 50,000 个 token 的行为，请在 `[loop_control]` 下设置 `reserved_context_size = 50000`。

`max_steps_per_turn` 可被环境变量 `KIMI_LOOP_MAX_STEPS_PER_TURN` 覆盖，`max_attempts_per_step` 可被 `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP` 覆盖，`compaction_trigger_ratio` 可被 `KIMI_LOOP_COMPACTION_TRIGGER_RATIO` 覆盖，优先级均高于配置文件。旧的 `KIMI_LOOP_MAX_RETRIES_PER_STEP` 已废弃，但在新变量未设置时仍生效（启动时会给出警告）。

重试仅针对瞬时故障：连接错误、超时、HTTP 429 限流和 5xx 服务端错误。账户额度耗尽或余额不足导致的 429 不会重试，会立即失败：在充值之前重试不可能成功。

## `auto_review`

`auto_review` 配置 "Ask When Needed" 和 "Never Ask" 模式下对 `Bash` 和 MCP 工具调用的实验性工具审批复核，默认关闭。设置 `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW=1`、在 `[experimental.cli]` / `[experimental.desktop]` 下设置 `auto_review = true`，或在 `/lab` 与设置 > 实验室中开启**工具审批复核**即可启用。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `model` | `string` | 官方复核模型 / 主模型 | 独立复核请求使用的模型别名（已登录 Kimi Code 时优先使用官方云端复核模型，否则跟随主模型） |
| `effort` | `string` | — | 复核请求的 Thinking 档位，必须是复核模型支持的档位，否则报配置错误 |
| `timeout_ms` | `integer` | `30000` | 复核截止时间（毫秒），范围 `1000` 到 `120000` |

未命中显式权限规则时，[受信的只读 MCP 工具](../customization/mcp.md#信任工具的只读声明)会跳过模型复核。桌面端内置浏览器查询设备预设、浏览器和标签页状态，以及获取页面文本、元素和截图时也会跳过复核。导航、点击、输入、上传、查询浏览历史和下载记录仍会复核。

只复核 `Bash` 和 MCP 工具调用中、未被显式规则放行且静态分析无法确认安全的调用（包括未命中规则的危险命令和普通写命令）；`Edit`、`Write` 等其他内置工具不参与复核，沿用当前权限模式的静态结果。你配置的 `allow` 规则、本会话已批准的调用、组织受管策略（managed policy）中的 `allow` 规则，以及静态可确认只读的 `Bash` 命令会直接放行，不再触发内置护栏或复核。组织受管策略中的 `ask` 规则始终直接请你确认，不交给复核模型；你显式配置的 `ask` 规则在 "Ask When Needed" 模式下同样直接请你确认（即使命中危险命令），在 "Never Ask" 模式下则交给复核模型审查。复核结果为 `allow` 时直接执行；为 `deny` 时在 "Ask When Needed" 和 "Never Ask" 模式下均直接拒绝执行并返回错误，交由主 Agent 继续处理；为 `escalate`（用户指令范围有歧义或动作影响难以单凭上下文定性）、配置或鉴权错误，或复核模型被[受管策略](./managed-policy.md)禁止时，"Ask When Needed" 模式转人工确认，"Never Ask" 模式不执行工具并返回错误，引导主 Agent 优先改用更收敛的安全做法或在回复中向你确认。如果复核超时，Kimi Code 会静默回退到各模式原有的审批规则（例如 `kimi -p` 按原有规则直接放行）；如果因限流、服务异常、返回格式非法或请求超出模型窗口而暂时不可用，则会提示警告并回退到各模式原有的审批规则。

复核模型的系统提示词会包含当前组织受管指令；复核模型还会收到当前工作目录、当前的 AGENTS.md 快照、压缩后仍在上下文里的用户和父级指令（每条用户指令附带它所回复的上一条 Agent 回复，最多取末尾 2000 个字符）、压缩摘要（仅用于保留显式边界，不作为放行授权）、已完成的历史工具调用（含用户人工批准标记；`Edit` 调用的 `old_string` 最多取前 3000 个字符，`new_string` 完整保留），以及待审工具的完整参数与目标目录的 Git 工作树状态（仅探测工作区和已批准附加目录内的路径）。工具输出文本和媒体不会发送。请求超出模型窗口时，这次复核失败。

复核请求的 Thinking 档位独立于主循环与全局 `[thinking]` 配置，也不会借用 `[secondary_model]`。设置了 `effort` 时按它请求；未设置时，支持 Thinking 的复核模型默认使用除 `off` 外的最低档（仅支持开关的模型为 `on`，不支持 Thinking 的模型为 `off`），不受 `[thinking].enabled = false` 或 `[thinking].effort` 影响。档位越高复核越慢，频繁超时时可调低 `effort` 或调大 `timeout_ms`。

```toml
[auto_review]
model = "kimi-code/kimi-for-coding-highspeed"
timeout_ms = 30000
```

## `prompt_prediction`

`prompt_prediction` 控制主 Agent 正常完成轮次后的下一条提示词预测（显示为空输入框的占位建议），默认开启。TUI 中按 `Tab` 或 `→` 填入建议；桌面端和 Web UI 也可以在 **设置 > 智能体与会话 > 输入框** 中开关（对应同一个配置项，修改后立即生效）。非交互模式（`kimi -p`）、已取消、失败或阻塞的轮次不会生成预测。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 是否在轮次结束且会话空闲时预测下一条提示词；设为 `false` 关闭 |

```toml
[prompt_prediction]
enabled = false
```

## `token_counting`

`token_counting` 决定对外上报的上下文 token 计数，即上下文大小显示所基于的值。内部逻辑（自动压缩触发、预算、超限退避）始终同时使用供应商实测与估算，不受本配置影响。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `strategy` | `"measured+estimated" \| "measured" \| "estimated"` | `"measured+estimated"` | 上下文 token 计数策略：`measured+estimated` 为实测加估算兜底，`measured` 仅实测（请求完成后更新），`estimated` 纯估算（供应商不上报用量时用） |

`strategy` 可被环境变量 `KIMI_TOKEN_COUNTING_STRATEGY` 覆盖，优先级高于 `config.toml`。

<a id="background"></a>

## `task`

`task` 控制后台任务（通过 `Bash` 工具或 `Agent` 工具的 `run_in_background=true` 参数启动）的并发数。legacy `background` 配置节接受相同字段。同时设置两个配置节时，`task` 中已设置的字段覆盖对应的 `background` 值；未在 `task` 中设置的字段仍沿用旧配置节的值。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `keep_alive_on_exit` | `boolean` | `false` | 会话关闭或 Kimi Code 退出时是否保留本机上仍在运行的后台 `Bash` 命令；后台子 Agent 以及远程环境中的命令始终会停止。保留的命令不再受 Kimi Code 管理，重新打开会话后显示为已丢失，需要自行结束。print 模式下另作 `print_background_mode` 的回退：`true` 等价于 `drain` |
| `kill_grace_period_ms` | `integer` | `5000` | 任务被请求正常终止后，等待自行结束的宽限时间（毫秒），超时后强制停止 |
| `bash_task_timeout_s` | `integer` | `0` | 后台 `Bash` 任务默认超时（秒），也用于前台命令转入后台后的重新计时；缺省或 `0` 表示无超时，任务运行到自行结束或被手动停止；单次调用显式传入的 `timeout` 不受影响 |
| `print_background_mode` | `"exit" \| "drain" \| "steer"` | `"steer"` | 仅 print 模式生效；`"exit"` 立即退出、`"drain"` 等待终态（结果不回馈）、`"steer"` 由后台任务合成消息继续 turn（合成消息续跑至无未决任务） |
| `print_wait_ceiling_s` | `integer` | `2147483` | 等待/steer 循环的墙钟上限（秒），非 print 模式或 `"exit"` 时无效 |
| `print_max_turns` | `integer` | `100000` | steer 模式下后台任务触发新 turn 的数量上限，防止 steer 循环失控 |

`keep_alive_on_exit` 可被环境变量 `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` 覆盖，`bash_task_timeout_s` 可被 `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S` 覆盖，`print_background_mode`、`print_wait_ceiling_s`、`print_max_turns` 可分别被 `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE`、`KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S`、`KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS` 覆盖，优先级均高于两个配置节。

在 print 模式（`kimi -p "<prompt>"`）下，只要还有未决的后台任务，Kimi Code 在 main agent 的 turn 结束后不会退出：每个任务完成都会以合成 user 消息回馈给 main agent，steer 出新的 turn（默认 `print_background_mode = "steer"`），直到某 turn 结束时没有任何未决任务才退出。该循环受 `print_wait_ceiling_s` 与 `print_max_turns` 约束，默认值都近似不设限。print 模式下后台工作也不会被墙钟超时杀掉：后台 `Bash` 任务默认无超时（`bash_task_timeout_s = 0`），subagent 默认无超时（`[subagent] timeout_ms` 与 `[swarm] timeout_ms` 未显式设置时均为 `0`），只有模型自己能停止任务。将 `print_background_mode` 设为 `"drain"` 可等待任务结束但不回馈结果，设为 `"exit"` 则在 main agent 结束后立即退出。

## `subagent`

`subagent` 控制 `Agent` 工具派生的 subagent 的运行方式。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `timeout_ms` | `integer` | `7200000`（2 小时） | 单个 `Agent` subagent 允许运行的最长时间（毫秒）；超时以 `timed_out` 收尾，`0` 表示无超时 |

`timeout_ms` 可被环境变量 `KIMI_SUBAGENT_TIMEOUT_MS` 覆盖，优先级高于配置文件。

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
| `max_stdio_message_bytes` | `integer` | `33554432`（32 MiB） | stdio MCP server 单条按换行分隔的消息最大字节数；超过上限的消息或无换行持续输出会关闭连接并终止该 server。取值范围为 `1` 到 `536870888`，对新建立的连接生效 |
| `default_deferred` | `boolean` | `true` | [按需加载工具](../customization/mcp.md#按需加载工具)的全局默认：默认所有 MCP server 的工具按需加载，除非 server 在 `mcp.json` 中显式设置 `deferred: false`；server 字段始终优先于本节 |
| `reconnect_initial_delay_ms` | `integer` | `5000`（5 秒） | MCP server 进入自动重连时，首次重试前的等待时间（毫秒）；每次失败后再翻倍，连接保持 60 秒以上才重新从这个值算起 |
| `reconnect_max_delay_ms` | `integer` | `300000`（5 分钟） | MCP server 自动重连退避等待的上限（毫秒） |

`startup_timeout_ms`、`startup_wait_ms`、`tool_timeout_ms` 和 `max_stdio_message_bytes` 可分别被环境变量 `KIMI_MCP_STARTUP_TIMEOUT_MS`、`KIMI_MCP_STARTUP_WAIT_MS`、`KIMI_MCP_TOOL_TIMEOUT_MS` 和 `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` 覆盖，优先级高于配置文件。MCP server 的完整配置方式见 [MCP](../customization/mcp.md)。

`reconnect_initial_delay_ms` 和 `reconnect_max_delay_ms` 同样可分别被环境变量 `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` 和 `KIMI_MCP_RECONNECT_MAX_DELAY_MS` 覆盖。自动重连作用于 HTTP/SSE server 启动失败以及已建立连接后的意外断连；stdio server 首次启动失败会保持 `failed`，需手动重连。详见 [MCP](../customization/mcp.md)。

## `skills`

`skills` 用于在不修改或删除 `SKILL.md` 的前提下禁用已发现的 Skill。在 `[[skills.config]]` 中逐条声明规则：

```toml
[[skills.config]]
name = "review-pr"
enabled = false

[[skills.config]]
path = "/Users/me/.agents/skills/deploy/SKILL.md"
enabled = false
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | `string` | 与 `path` 二选一 | 按 Skill 名称匹配（大小写不敏感），命中所有同名 Skill；插件 Skill 可写 `plugin:skill` |
| `path` | `string` | 与 `name` 二选一 | 按 `SKILL.md`（或扁平 `.md` 文件）的绝对路径精确匹配单个 Skill 文件 |
| `enabled` | `boolean` | 是 | `false` 表示禁用；多条规则命中同一 Skill 时，以最后一条为准 |

被禁用的 Skill 不会出现在模型上下文、斜杠命令补全或客户端 Skill 列表中，也无法通过 `/skill:<name>` 或 API 调用。修改后当前会话立即生效；禁用前已加载到对话历史中的内容不会撤回。只想禁止模型自动调用、保留手动调用时，请改用 `SKILL.md` frontmatter 中的 `disableModelInvocation: true`，详见 [Agent Skills](../customization/skills.md#禁用-skill)。

## `identity`

自定义 Agent 的身份标识。不设置时行为完全不变。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `name` | `string` | — | Agent 在内置系统提示词中的自称（填充内置模板中的 `${product_name}`；自定义 `SYSTEM.md` 和 Agent 文件不展开 `${product_name}`） |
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

`disabled` 也可以用环境变量 `KIMI_CODE_TOOLS_DISABLED` 设置（逗号分隔，语义相同）；设置时整体替换本字段且不写回配置文件，适合不便改配置的容器和 CI 场景，见 [环境变量](./env-vars.md#运行时开关)。

::: warning 注意
与 Agent 文件中的 `tools` / `disallowedTools` 一样，本节不仅决定模型能 "看到" 哪些工具，还会在执行前再次强制检查。[权限规则](#permission)仍是独立的控制层，用于决定哪些操作需要审批。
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

`image` 控制图片发送给模型前的压缩行为，对所有图片入口生效（粘贴或附加的图片、`Read` 读图、MCP 工具结果里的图片等）。图片进入会话时会无损保存原图，并在每次构建模型请求时按本次发送通道从原图做一次适配。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `max_edge_px` | `integer` | `2000` | 图片最长边上限（像素）。超过时按比例缩小到该值以内；调大可保留更多细节，代价是更大的请求体积 |
| `read_byte_budget` | `integer` | `512000`（500 KB） | 图片以内嵌方式（base64 编码放进请求体）发给模型时的单图字节预算，超出时在发送前压缩。以文件上传方式发给模型（例如 Kimi 模型）的图片不占请求体，不受此限制，只受 `max_edge_px` 约束；使用 `ReadMediaFile` 的 `full_resolution`（仅在媒体读取并入 [`Read`](../reference/tools.md#文件类) 之前创建的会话中可用）读取的图片跳过默认适配，内嵌发送时超出供应商单图字节硬上限（或调高后的 `read_byte_budget`）会被省略并提示裁剪，文件上传发送时按原图上传 |

无法重新编码的图片（例如 GIF、动态 WebP 或解码器无法读取的图片）跳过压缩，内嵌发送时在供应商单图字节上限内原样发送，不受 `read_byte_budget` 控制。

`max_edge_px` 可被环境变量 `KIMI_IMAGE_MAX_EDGE_PX` 覆盖，`read_byte_budget` 可被 `KIMI_IMAGE_READ_BYTE_BUDGET` 覆盖，优先级均高于配置文件。

## `database`

`database` 控制会话索引背后的嵌入式存储引擎。会话索引默认开启，使用基于 Node.js 内置 `node:sqlite` 的单一 SQLite 后端（存储于 `database/session-index-v5.sqlite`）。索引不可用时，Kimi Code 会自动回退为直接读取会话文件。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `base` | `boolean` | `true` | 会话索引使用内置 `node:sqlite` 派生读模型；`false` 直接读取会话元数据文件 |

`base` 可被环境变量 `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` 覆盖，优先级高于配置文件。设置 `KIMI_CODE_SESSION_INDEX_WAL=0` 可关闭 SQLite WAL 模式（例如在网络文件系统上），改用回滚日志模式并开启完整同步。

已移除的全局搜索配置键 `global_search`、`search`、`search_sync_session_cap` 和 `search_sync_debounce_ms` 会被忽略并产生警告。环境变量 `KIMI_CODE_GLOBAL_SEARCH`、`KIMI_CODE_SEARCH_WORKER`、`KIMI_CODE_SEARCH_SYNC_SESSION_CAP` 和 `KIMI_CODE_SEARCH_SYNC_DEBOUNCE_MS` 同样如此。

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

## `experimental`

`experimental` 存放 Beta 与实验性功能的持久化开关，按宿主档案拆分为两个互不干扰的子表：

- `[experimental.cli]` — 由 CLI 终端（`kimi`）、`kimi web` 和 `kimi rc` 共享。
- `[experimental.desktop]` — 由 Kimi Code 桌面端及其开启的 Remote Control 网页端共享。

在任一子表中，`beta = true` 会启用该档案下的全部 `Beta` 阶段功能，且不会覆盖子功能的单项配置；`Experimental`（实验性）阶段功能需逐项单独开启。

```toml
[experimental.cli]
beta = true
notify_user = true
tower = true

[experimental.desktop]
beta = false
notify_user = true
```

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
base_url = "https://api.moonshot.cn/v1/search"
api_key = "sk-xxx"

[services.moonshot_fetch]
base_url = "https://api.moonshot.cn/v1/fetch"
api_key = "sk-xxx"
```

## `permission`

`permission` 设置会话启动时自动加载的权限规则，控制 Agent 调用工具时是否需要用户确认。规则用 `[[permission.rules]]` 数组表写出。命中的 `deny` 规则优先于 `ask` 规则，`ask` 规则优先于 `allow` 规则。显式 `allow` 规则以及在审批弹窗中选择 "Approve for this session" 记住的精确调用优先于内置护栏（危险命令、敏感文件、git 控制路径），命中后直接放行；"Never Ask" 模式下你自己的 `ask` 规则会被自动批准覆盖。

用户规则在会话启动时从用户 `config.toml` 加载。为兼容旧配置，用户 `config.toml` 中的 `turn-override` 和 `session-runtime` 规则会静默忽略，不产生警告。

如果用户 `config.toml` 无法读取、TOML 解析失败或配置节校验失败，会话会使用默认值或最后一份有效的校验后配置继续运行，error 和 warning 诊断仍会显示在配置诊断及非交互输出中。文件无法读取或解析期间，配置写回仍会被阻止。

项目规则仅在本地环境且工作区已受信任时从 `.kimi-code/local.toml` 读取，省略 `scope` 时默认为 `project`。远程环境不支持项目规则。项目规则修改后需要新建会话生效，不会热重载。

也可以在 `[permission]` 下设置 `dangerous_command_guard = false` 完全关闭所有内置 guard 确认策略：危险命令、敏感文件（如 `.env`、`id_rsa`）访问、git 控制路径访问在 "Always Ask" 和 "Ask When Needed" 模式下不再触发审批（"Never Ask" 模式本就不启用这些策略），默认 `true`。环境变量 `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false` 会覆盖文件设置。全部内置 guard 关闭后，"Ask When Needed" 模式下只有你自己配置的 `ask` 规则仍会要求确认；"Always Ask" 模式下未被自动放行的工具照旧逐个询问。`Read`/`Write`/`Edit` 对秘密文件的硬阻断保持不变。此开关只适用于已经在 Agent 之外统一命令限权的环境。

如需开启敏感文件确认策略，可以在 `[permission]` 下设置 `sensitive_file_guard = true`（默认 `false`，可被环境变量 `KIMI_CODE_SENSITIVE_FILE_GUARD` 覆盖）。开启后（且 `dangerous_command_guard` 未关闭），直接文件工具以及带字面敏感路径参数或重定向目标的 Bash 命令（如 `cat .env`、`echo TOKEN=x > ~/.ssh/id_rsa`）在 "Always Ask" 和 "Ask When Needed" 模式下都会先询问；显式 `allow` 规则仍优先生效。默认（或设为 `false` 时）不触发这些敏感文件询问，但保留危险命令与 git 控制路径守卫，`Read`/`Write`/`Edit` 对秘密文件的硬阻断也保持不变。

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

### 文件规则

`Read`、`Write`、`Edit` 规则的参数模式是路径。相对路径从工作目录算起，`~` 表示用户主目录。要让 Agent 不碰某个目录，需要对每个可能访问它的工具分别写 `deny` 规则：

```toml
[[permission.rules]]
decision = "deny"
pattern = "Read(secrets/**)"

[[permission.rules]]
decision = "deny"
pattern = "Write(secrets/**)"

[[permission.rules]]
decision = "deny"
pattern = "Edit(secrets/**)"
```

- **隐藏文件**：在 `deny` 和 `ask` 规则里，`*` 和 `**` 也匹配以点开头的名字。`Read(secrets/**)` 包含 `secrets/.token`，`Write(**)` 包含 `.github/workflows/ci.yml`。在 `allow` 规则里不匹配，需要自己写出这个点，例如 `Write(.github/**)`。其他工具的规则也一样：`Bash(rm *)` 作为 `deny` 规则时也包含 `rm .env`。
- **搜索**：被带路径的 `Read` `deny` 规则覆盖的文件，不会出现在 `Grep` 和 `Glob` 的结果里。`Glob` 的 `deny` 规则（如 `Glob(secrets/**)`）只让文件名不出现在 `Glob` 的结果里。`ask` 规则不影响搜索结果。
- **符号链接**：`deny` 和 `ask` 规则同时检查 Agent 使用的路径和它实际指向的文件，`allow` 规则只检查 Agent 使用的路径。如果无法确定路径指向哪里（例如链接的目标不存在），所有带路径的 `deny` 和 `ask` 规则都会对它生效。如果规则里符号链接的前面有通配符，请再加一条写真实路径的规则。
- **硬链接**：用 `ln` 等命令给同一个文件起的另一个名字不会被识别，请为那个名字也加一条规则。

::: warning 注意
文件规则管不到 `Bash`。配置了上面的规则后，`cat secrets/token` 这样的命令或脚本仍然能读到这个目录。MCP 工具、自定义工具和 hook 也不受限制。如果也要拦住命令，请对 `Bash` 设置 `deny` 或 `ask` 规则，或者在访问不到这些文件的环境里运行 Kimi Code。
:::

::: tip
MCP server 的声明配置写在 `~/.kimi-code/mcp.json` 或项目内 `.kimi-code/mcp.json` 中，不在 `config.toml` 里。交互式配置入口是 `/mcp-config`，详见 [Model Context Protocol](../customization/mcp.md)。
:::

## `environments`

`environments` 声明远程环境——SSH 主机、Docker 兼容容器或自定义启动命令——会话绑定后，Agent 的工具即在目标环境中执行。功能介绍、边界与限制见 [远程环境](../guides/remote-environment.md)。

每个条目以环境 id 为键：不超过 64 个字符，首尾不能有空白，`local` 和 `default` 是保留字。同一条目内 `type` 与 `command` 互斥。

远端工作目录必须是 POSIX 绝对路径或 Windows 驱动器路径，相对路径和 `~` 不会展开。Git Bash 和启动器的要求见 [Windows 目标](../guides/remote-environment.md#windows-目标)。

可选的顶层 `default` 指定创建会话时未显式给出绑定时使用的环境。它必须指向一个已配置的条目，且该条目必须设置 `defaultCwd`——绑定由环境和工作目录成对构成，缺了工作目录的默认绑定会悬空。未设置 `default` 时，这些会话从 `local` 开始。TUI 的 `/new` 不用这个 default，而是保留当前环境。详见 [远程环境](../guides/remote-environment.md)。

环境配置节非法时，隐式会话创建不会直接失败：有历史有效声明时沿用历史声明，否则回退到本地环境并给出警告。这可能改变命令的执行位置；依赖配置的远程环境前，请先查看配置诊断。

### SSH 条目

| 字段 | 类型 | 是否必填 | 说明 |
| --- | --- | --- | --- |
| `type` | `string` | 是 | `"ssh"` |
| `host` | `string` | 是 | SSH 主机；经系统 `ssh` 启动，`~/.ssh/config`（用户、端口、密钥、`ProxyJump`、`ControlMaster`）照常生效 |
| `remoteBin` | `string` | 否 | 目标环境上 `kimi` 的路径，支持含空格的绝对路径、目标账户主目录下的 `~/` 路径或目标 `PATH` 中的裸名称（如 `kimi`）。POSIX 未设置时会用一次 SSH 依次探测 `~/.kimi-code/bin/kimi`、`command -v kimi` 及常见安装目录并缓存可用路径。Windows 默认 `~/.kimi-code/bin/kimi.exe` |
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
| `remoteBin` | `string` | 否 | 目标环境上 `kimi` 的路径，追加在 `args` 之后，默认 `~/.kimi-code/bin/kimi`。应为不含空格和 shell 特殊字符的路径。只有经目标上的 shell 执行参数的启动器（如 ssh）会展开 `~`；`kubectl exec`、`docker exec` 这类原样传递参数的启动器需要绝对路径 |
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

## 修改配置后的生效时机

不同配置的生效时机不同。默认开启文件监听（`[watch] enabled = true` 且未设置 `KIMI_CODE_WATCH=false`）时，能自动感知的变更无需手动执行 `/reload`；关闭监听时，外部修改文件后需执行 `/reload` 重读。无论在哪种情况下，当前会话已冻结的顶层工具列表与系统提示词前缀都不会被原地改写，运行期新增的工具与内容变更通过提醒和 `select_tools` 按需披露。

| 生效档位 | 涵盖配置 | 生效方式 |
| --- | --- | --- |
| 保存即生效（Harness 侧即时对账） | `[[hooks]]`、`mcp.json` 与插件 MCP 开关、`AGENTS.md`、Skill 目录、子 Agent `.md` 文件、`[permission]`、`default_permission_mode`、`[tools]`、`[watch]` | 开启监听时保存自动生效；Hook 下次触发即用新索引；MCP Server 自动建连/注销并在下一 Step 公告工具变化；`AGENTS.md`、Skill 与子 Agent 变更在下一 Step 提醒模型（新派生的子 Agent 直接使用最新定义）；KimiCU 等 Capability 安装就绪后自动重连此前失败的对应插件 MCP |
| 下一 Step 或下次对应操作生效 | `[mcp]`（超时与重连参数）、`[loop_control]`、`[autoReview]`、`[token_counting]`、`[task]`、`[read]`、`[image]`、`[skills]`、`[subagent]`、`[swarm]` | 在下一步的压缩检查、下一次建连/重连、评审、文件读取、图片处理或子 Agent 派发时读取最新值 |
| 仅新会话（或显式切换）生效 | `default_model`、`[providers]`、`[models]`、`[secondary_model]`、`[thinking]`、`defaultCwd`、插件 `sessionStart` 钩子，以及生效时机为「新会话」的实验开关 | 新建会话时使用新配置；已有会话保持启动时绑定的模型与目录，模型相关变更可通过 `/model` 显式切换，插件 `sessionStart` 仅在新会话运行 |
| 必须重启进程生效 | `[database]`、`[services]`、`[environments]` 的运行时绑定，以及生效时机为「重启进程」的实验开关 | 进程启动时初始化，修改后需退出并重新启动 Kimi Code CLI |

## `tui.toml`

除了 `config.toml`，CLI 还在同一目录下用一份配套的 `tui.toml` 保存终端界面与客户端偏好（`~/.kimi-code/tui.toml`，或覆盖后的 `$KIMI_CODE_HOME/tui.toml`）。它在首次运行时以默认值创建，交互式命令 `/config`、`/theme`、`/editor` 会自动写入，通常无需手动编辑。文件格式有误时，CLI 会回退到默认值并给出提示，而不是启动失败。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `theme` | `string` | `auto` | 配色主题：`auto`、`dark`、`light` 或[自定义主题](../customization/themes.md)名 |
| `language` | `string` | `en` | 终端界面的语言：`en`（英文）或 `zh`（简体中文） |
| `tui_mode` | `string` | `fullscreen` | 界面布局：`regular` 渲染进终端滚动缓冲区；`fullscreen` 部分组件支持鼠标交互，交互更顺手 |
| `copy_on_select` | `boolean` | `true` | 仅全屏模式：选中文本即复制；也可以按 `Ctrl-C` 复制 |
| `wheel_scroll_lines` | `"auto" \| integer` | `"auto"` | 仅全屏模式：每次鼠标滚轮事件滚动的行数（`"auto"` 或正整数）；`"auto"` 会在快速滚动时自动提速 |
| `render_latex` | `boolean` | `true` | 将 Markdown 中的 LaTeX 公式渲染为 Unicode 文本；`false` 保留原始源码 |
| `disable_paste_burst` | `boolean` | `false` | 禁用非 bracketed paste 的粘贴突发兜底；默认开启，避免快速多行粘贴被逐行提交 |
| `cache_expiry_hint` | `boolean` | `true` | resume 或长时间空闲后发消息时，若上下文缓存可能过期则提醒，可先压缩或新建会话（仅 v2 引擎） |
| `auto_session_title` | `boolean` | `true` | 首个完成的轮次后由 TUI 自动生成会话标题；设为 `false` 只关闭 TUI 的触发，不影响 `config.toml` 中的全局 `auto_session_title` |
| `follow_up_behavior` | `string` | `queue` | Agent 工作期间按 `Enter` 是将消息排队（`queue`）还是注入正在运行的轮次（`steer`） |
| `[editor].command` | `string` | `""` | 编写长输入用的外部编辑器命令；留空则回退到 `$VISUAL` / `$EDITOR` |
| `[notifications].enabled` | `boolean` | `true` | 是否发送桌面通知 |
| `[notifications].notification_condition` | `string` | `unfocused` | 何时通知：`unfocused`（仅终端失去焦点时）或 `always`（总是） |
| `[upgrade].auto_install` | `boolean` | `true` | 是否自动安装新版本 |
| `[transcript].tool_call_density` | `string` | `compact` | `fullscreen` 模式下的工具调用密度：`compact`、`balanced` 或 `detailed` |
| `[transcript].thinking` | `string` | `grouped` | `fullscreen` 模式下的思考折叠：`grouped` 或 `ungrouped` |
| `[status_line].items` | `string[]` | `[]` | 底部状态栏第一行的内置槽位及顺序：`mode`、`goal`、`model`、`tasks`、`cwd`、`git`、`tips`，未知 id 跳过并告警 |
| `[status_line].command` | `string` | `""` | 自定义状态栏命令：stdout 首行替换状态栏，stdin 收 JSON 快照；上限 300ms、每秒一次，失败回退内置布局 |

<details>
<summary>command 的 stdin 输入</summary>

model、cwd、git 分支、permission 模式、plan 模式、上下文用量、session id、版本。

</details>

```toml
# ~/.kimi-code/tui.toml
theme = "auto" # "auto" | "dark" | "light" | 自定义主题名
# language = "en" # "en" | "zh"
# tui_mode = "fullscreen" # "fullscreen" | "regular"
copy_on_select = true # 仅全屏模式：false 表示按 Ctrl-C 才复制
# wheel_scroll_lines = "auto" # 仅全屏模式："auto" 或每次滚轮事件滚动的行数（如 1、2、3、5、10）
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

[transcript] # 仅 fullscreen 模式生效
tool_call_density = "compact" # "compact" | "balanced" | "detailed"
thinking = "grouped" # "grouped" | "ungrouped"

# [status_line]
# items = ["mode", "goal", "model", "tasks", "cwd", "git", "tips"]
# command = "~/.kimi-code/statusline.sh"
```

修改在下次启动时生效，或用 `/reload-tui` 立即生效（只重载 `tui.toml`）。`/reload` 只重载 `config.toml` 和会话，不会应用 `tui.toml`。

## 项目级本地配置

除了 `~/.kimi-code` 下的用户级文件，Kimi Code 还会读取位于 `<项目根目录>/.kimi-code/local.toml` 的项目级本地配置文件。它保存的是与某一个项目检出相关、通常不应与队友共享的设置。

早期版本的 [`/add-dir`](../reference/slash-commands.md) 会把「记住此目录」写入这个文件；现版本改为记入 `~/.kimi-code/projects.json` 中的工作区注册表，`local.toml` 随之成为只读的存量兼容字段，任何组件都不会再写入它。隐式工作区是在终端按目录进入的工作区，其会话仍把 `additional_dir` 并入额外目录；显式创建的 managed 工作区不再读取它。要把旧配置搬进注册表，可在客户端的新建/编辑工作区弹窗中使用导入功能。导入功能由本地服务的 `GET /api/v1/workspaces/project-config-dirs` 提供，导入后即由注册表管理，删除即时生效。

### `[workspace]`

`[workspace]` 表用于存放项目级的工作区设置：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `additional_dir` | `array<string>` | 否 | 额外工作目录列表（绝对路径，存量兼容字段）；由旧版本 `/add-dir` 写入，现版本任何组件均不写入；隐式工作区的会话仍并入生效，显式（managed）工作区不读取 |

```toml
[workspace]
additional_dir = ["/absolute/path/to/shared"]
```

如果某个路径已不存在或不再指向目录，Kimi Code 会跳过该项并显示警告。你仍可打开原会话，使用其他有效目录。路径会保留在 `local.toml` 中，恢复目录后重新加载项目即可。手动导入列表前，请先修正失效的路径。

目录以绝对路径存储，与具体机器相关。因此建议把 `.kimi-code/local.toml` 加入项目的 `.gitignore`，避免被提交。

除了 `local.toml`，项目 `.kimi-code/` 目录还可以放 `mcp.json`（项目级 MCP server），受工作区信任门控：在启动提示中选择信任该工作区后才生效。详见 [Model Context Protocol](../customization/mcp.md)。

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

`mcp.json` 中的 server 作为只读的 `managed` 来源随会话启动，即使工作区未受信任也会生效，用户无法禁用或覆盖。低优先级来源中的同名 server 不会启动；将某个条目设为 `{ "enabled": false }` 可在所有其他来源中禁用该名称的 server。`stdio` server 的相对 `cwd` 按受管根目录解析。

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
