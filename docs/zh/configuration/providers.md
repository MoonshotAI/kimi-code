# 平台与模型

Kimi Code CLI 支持同时接入多家模型供应商服务，模型在供应商之上声明自己的名称、上下文长度和能力。本页介绍如何在 `config.toml` 里配置各种供应商。

## 支持的供应商类型

`providers` 表里的 `type` 字段决定使用哪种协议实现：

| 类型 | 协议 | 典型用途 |
| --- | --- | --- |
| [`kimi`](#kimi) | OpenAI 兼容 | Kimi Code 托管服务、Kimi Platform API 密钥 |
| [`anthropic`](#anthropic) | Anthropic Messages | Claude 系列模型 |
| [`openai`](#openai) | OpenAI Chat Completions | OpenAI 及兼容服务、DeepSeek、Qwen 等 |
| [`openai_responses`](#openai-responses) | OpenAI Responses API | OpenAI 较新的 Responses 接口 |
| [`bedrock`](#bedrock) | Anthropic Messages / OpenAI 兼容（按模型区分） | Amazon Bedrock |
| [`google-genai`](#google-genai) | Google GenAI | Gemini API |
| [`google-ai-plan`](#google-ai-plan) | Google Interactions（按用户配额） | Google AI Pro/Ultra 会员（实验性） |
| [`vertexai`](#vertexai) | Google GenAI on Vertex | Google Cloud Vertex AI |

所有供应商默认以流式方式与模型交互。thinking、视觉、工具调用等能力按模型名前缀自动匹配，通常不需要手动声明。

`deepseek` 不是独立的 `type`，而是 CLI 已知的一个 provider id，注册在 `openai` 协议之上。详见 [`deepseek`](#deepseek)。

**凭证优先级**：`api_key` 或 `api_key_env`（互斥替代项，只能设置其中一个）> `[providers.<name>.env]` 子表键（两者都不存在时才读）> 全部缺失时启动报错。除显式声明的 `api_key_env` 外，CLI 不会从 shell 环境变量自动取凭证，详见[配置覆盖：供应商凭证](./overrides.md#供应商凭证)。

## `/provider` — 交互式供应商管理

不想手动编辑 TOML？在 TUI 里输入 `/provider` 打开**供应商管理器**，可以以交互方式添加、编辑或删除供应商。

![/provider 供应商管理器](../../media/provider-manager.jpg)

管理器按来源把供应商显示为一行行条目。操作方式：

- ↑/↓ 移动光标，←/→ 翻页
- `E` 键编辑当前供应商，改名也在表单里完成
- `d` 键删除当前供应商（有 `[y/N]` 确认）
- 在 `[ Add New Platform ]` 行按 Enter 添加新供应商

添加时有两条导入路径（第三条是手动填写，见下一节）：

- **Known third-party provider**：从 [models.dev](https://models.dev/) 拉取模型目录，选供应商 → 输入 API 密钥 → 选默认模型。目录未声明协议类型的供应商（如 xai、openrouter 这类厂商专用 SDK）会按 OpenAI 兼容协议导入并显示 "guessed" 提示；目录没有可用端点时会先弹出 base URL 输入框；Amazon Bedrock / Cohere 等专有协议和无法识别的显式协议会被拒绝导入。已下线（deprecated）和 alpha 状态的模型不会出现在导入列表中。如果公共目录不可达，CLI 会回退到内置目录快照，离线或网络受限环境下也能完成导入
- **Custom registry (api.json)**：粘贴自定义 registry 地址，私有 registry 再附上 Bearer token，CLI 自动创建 `providers` / `models` 条目。当 registry 条目声明了 `env` 字段（存放 API 密钥的环境变量名）时，CLI 会把它作为提示打印出来——想用就在 `config.toml` 里自己设置 `api_key_env`。绑定永远不会自动发生：registry 既决定变量名、又决定凭证发往的端点，不能由它来选择读取你的哪份密钥。对私有 registry，Bearer token 本身仍会存为 `source.apiKey`，供刷新时重新拉取。后续启动时，同一个 registry 地址下的供应商会一起刷新，因此上游新增、删除供应商以及模型元数据变化都会同步。

  registry 中的模型还可以声明 `upgrade` 对象。`model` 选择同一供应商下的替代模型，`migration_markdown` 提供迁移说明（其中的 `{model_from}` 和 `{model_to}` 会在导入时替换为模型 ID），`retirement_at` 是可选的 RFC3339 时间戳或 `null`。该字段会保存在对应的模型别名上，并通过 `GET /api/v1/models` 返回，客户端每次重新读取模型目录后都能恢复迁移提示。刷新会同步或移除这些元数据；只要默认模型仍在 registry 中，刷新就不会修改它。registry 删除默认模型时，如果该模型此前声明的 `upgrade` 目标仍然存在，默认模型会切换到该目标并保留 Thinking 设置；否则默认模型与 Thinking 设置一并清空。仍在使用被删除模型的已打开会话也会切换到该目标，目标支持时保留各自的 Thinking 档位。因此下线模型时，应先给它声明 `upgrade` 并保留一段过渡期，让客户端至少刷新一次，再从 registry 中删除。

  启动时，如果当前模型存在有效的升级目标，TUI 会显示迁移提示，包括从会话列表选择并恢复会话之后。迁移说明以 Markdown 渲染。提示会等待输入框为空，且没有正在运行的轮次或打开的对话框；如果被审批或提问打断，会在输入框再次空闲后重新显示。按 `Enter` 确认；空格不会接受迁移。接受后会切换模型，并在原模型支持 Thinking 且目标模型支持当前档位时沿用当前档位，否则使用目标模型的默认档位；选择保留当前模型则会记录该决定，之后不再提示同一次迁移。如果启动刷新发现 registry 已删除默认模型，TUI 会显示警告；当前会话正在使用该模型时，会按同样的档位规则直接切换到替代模型，不再询问。

  registry 中的供应商条目还可以声明可选字符串字段 `search_url` 和 `feedback_url`（导入后存为 `[providers.<id>]` 下的 `search_url` 和 `feedback_url`）。字段非空时，该供应商下模型的 `WebSearch` 与 `/feedback` 会直接携带该供应商的凭证发往对应地址，无需登录托管的 Kimi Code OAuth 账号；省略或在上游移除字段后，下次刷新会自动清除。

  这些字段是 Kimi registry 的扩展，不属于 models.dev 的 schema：

  ```json
  {
    "search_url": "https://registry.example.com/v1/search",
    "feedback_url": "https://registry.example.com/v1/feedback",
    "models": {
      "current-model": {
        "id": "current-model-id",
        "upgrade": {
          "model": "new-model-id",
          "migration_markdown": "建议从 {model_from} 切换到 {model_to}。",
          "retirement_at": "2027-01-01T00:00:00Z"
        }
      }
    }
  }
  ```

::: warning
通过 `/login` 登录的 Kimi Code OAuth 托管账号不会在 `/provider` 里显示，请用 `/login` 和 `/logout` 管理。
:::

非交互环境下也可以用 shell 命令完成同样操作：[`kimi provider`](../reference/kimi-command.md#kimi-provider)。

## 用 `/provider` 手动添加 / 编辑供应商

上面两条导入路径都依赖目录或 registry。第三条路是在表单里直接填字段：内网网关、自建推理服务这类不在 [models.dev](https://models.dev/) 目录里的端点，用这条路径最省事，也不依赖网络。

在 `/provider` 管理器里把光标移到 `[ 添加新平台 ]` 行按 Enter，选「手动填写供应商信息」。表单字段与官方 Web 端一致：

| 字段 | 说明 |
| --- | --- |
| 供应商 ID | 写入 `[providers.<id>]` 的键名。必须以字母或数字开头，只能包含字母、数字、空格、连字符和下划线 |
| API 协议 | 六种类型之一：`kimi`、`openai`、`openai_responses`、`anthropic`、`google-genai`、`vertexai`，取值见[支持的供应商类型](#支持的供应商类型) |
| API 密钥 | 添加时必填，写入 `api_key`。编辑已有供应商时该字段预填已存密钥，清空它表示删除已存凭据（落盘为 `api_key = ""`） |
| 基础 URL | 写入 `base_url`，不能为空；协议切到 `anthropic` 时会自动去掉结尾的 `/v1` |
| 模型 | 至少一行。每行包含模型 ID（即 `[models."<id>/<model>"]` 的别名）、上下文长度（正整数，写入 `max_context_size`）、显示名称（可选，写入 `display_name`），以及九个可选字段：`max_input_tokens`、`max_output_tokens`、`capabilities`、`support_efforts`、`default_effort`、`off_effort`、`adaptive_thinking`、逐模型协议 `protocol` 与逐模型端点 `base_url`（留空表示沿用供应商端点）。可选字段只有你设置时才写入：留空表示省略该键而不是写空值；编辑一行时，表单没有呈现的字段原样保留 |

表单的键位与交互：

- `Tab` / `Shift-Tab` / `↑` / `↓` 在 供应商 ID → API 协议 → API 密钥 → 基础 URL → 模型 → 保存 之间移动焦点，`Enter` 进入下一项（在模型区表示编辑选中的行，在「保存」上表示提交）
- 在「API 协议」上按 `←` / `→` 或空格，在六种类型之间循环
- 在模型区按 `A` 追加一行、`D` 删除选中的行（只剩一行时不可删）、`E` 或 `Enter` 进入行编辑（模型 ID → 上下文长度 → 最大输入 token → 最大输出 token → 显示名称 → 模型能力 → 思考档位 → 默认思考档位 → 表示「关闭」的档位 → 自适应思考，最后一个字段按 `Enter` 写回，按 `Esc` 放弃本行修改）；在「模型能力」上用 `←` / `→` 选择、空格切换，在「自适应思考」上空格直接切换
- API 密钥默认掩码显示，`Ctrl-R` 切换明文
- `Esc` 取消表单，不写盘

校验与 CLI 共用同一套规则：供应商 ID 非法、添加时缺少密钥、基础 URL 为空、没有任何模型行、上下文长度不是正整数、两行模型 ID 重复、能力名不在引擎认识的八个之内、默认思考档位不在该行的 `support_efforts` 里，都会在表单内显示提示、保留已填内容，并且不写入配置文件。八个能力名是 `image_in`、`video_in`、`audio_in`、`pdf_in`、`thinking`、`always_thinking`、`tool_use`、`dynamically_loaded_tools`；声明 `always_thinking` 即隐含 `thinking`。`support_efforts` 用逗号分隔，**顺序有语义**——默认档位取中间那一档、持久化天花板按下标算——所以按你输入的顺序落盘，只去重不排序。`max_input_tokens` 留空表示跟随上下文窗口，而不是「无上限」。

保存后一次写入 `[providers.<id>]` 与该供应商的每个模型别名，随后刷新运行环境，并弹出与目录导入同一个默认模型选择器（按 `Esc` 跳过则供应商已保存、默认模型不变）。新建的模型别名带 `capabilities = [ "tool_use", "thinking" ]`，但**不写** `adaptive_thinking`——省略它让引擎按模型名推断自适应思考（anthropic 配置档本来就这么做），而强行打开对用户手工添加的按量计费网关是错误默认值；显示名称留空时不写 `display_name`。

**编辑与改名**：在管理器列表里把光标移到目标供应商行、按 `E`，表单以上一次保存的配置预填（含 API 密钥）。保存时**先删除旧记录、再写入新记录**——这正是改名与删行不留残渣的原因：旧模型别名、悬空的 `default_model` / `default_provider` 在删除时被级联清理，而指向该供应商的默认指针在写入时迁移到新 id。表单之外的字段（`env`、`custom_headers`、`source`，以及模型行上表单不呈现的 `overrides`、`reasoning_key`、`beta_api` 等）保持原值；改名不会重写 [`[secondary_model]`](./config-files.md#secondary_model) 里的引用。

新的供应商 ID 已被别的供应商占用，或新别名会覆盖别的供应商的模型时，写入会被拒绝并给出提示，配置文件保持不变。表单只认六种协议：存储类型不在这六种之内的供应商会提示协议不受支持，无法在这里编辑。

`oauth` 非空的供应商（Kimi Code 托管账号）表单整体只读，页脚提示「该供应商由 Kimi Code 托管，无法在此编辑」，请改用 `/login` 与 `/logout` 管理。

## 用 `kimi provider create/update` 添加与修改供应商

同一条路径的 shell 版本：`kimi provider create` 手填新增，`kimi provider update` 修改已有供应商。两者与上面的表单共用同一套字段规则、校验和写盘逻辑，因此报错与退出码一致：任何一项校验失败（或 id、别名冲突）都以退出码 1 结束，配置文件不变。

`create` 的全部选项：

| 选项 | 说明 |
| --- | --- |
| `--id <id>` | 供应商 ID，规则与表单相同 |
| `--type <wire>` | API 协议，六种取值之一：`kimi`、`openai`、`openai_responses`、`anthropic`、`google-genai`、`vertexai` |
| `--api-key <key>` | 凭据，写入 `api_key` |
| `--base-url <url>` | 端点地址，写入 `base_url` |
| `--model <model>` | 模型 ID，别名写成 `<id>/<model>` |
| `--max-context-size <tokens>` | 该模型的上下文窗口，正整数，写入 `max_context_size` |
| `--display-name <name>` | 可选，模型的显示名称 |
| `--max-input-size <tokens>` | 可选，写入 `max_input_tokens` 的输入上限；留空表示跟随 `max_context_size` |
| `--max-output-size <tokens>` | 可选，输出上限，写入 `max_output_tokens` |
| `--capabilities <list>` | 可选，逗号分隔的能力，取值为 `image_in`、`video_in`、`audio_in`、`pdf_in`、`thinking`、`always_thinking`、`tool_use`、`dynamically_loaded_tools` |
| `--support-efforts <list>` | 可选，逗号分隔的思考档位，由弱到强（按给定顺序写入） |
| `--default-effort <name>` | 可选，默认档位，必须是 `--support-efforts` 之一 |
| `--off-effort <name>` | 可选，表示线上「关闭思考」的档位值 |
| `--adaptive-thinking` / `--no-adaptive-thinking` | 可选——写 `adaptive_thinking = true`，或省略该键；两个都不给时新行省略 |
| `--clear-adaptive-thinking` | 可选——删除已存储的 `adaptive_thinking` 键；优先级高于上面两个 |
| `--protocol <wire>` | 可选——按模型覆盖 wire 协议：`none` 丢弃已存储的值、回落到供应商的 type，另外两个值写入；不传保持已存储的值 |
| `--beta-api` / `--no-beta-api` | 可选——写 `beta_api = true` 或 `false`；不传保持已存储的值。只有 Anthropic 传输读它，因此共享规则拒绝其它协议下的 `true` |
| `--clear-beta-api` | 可选——删除已存储的 `beta_api` 键；优先级高于上面两个 |
| `--reasoning-key <key>` | 可选——指定承载推理内容的 wire 字段名；显式留空则清除 |
| `--model-base-url <url>` | 可选——覆盖该模型的端点；显式留空则清除 |
| `--clear-overrides` | 可选——丢弃该别名的 `overrides`，引擎会把它应用到上面每一个字段之上 |
| `--api-key-env <name>` | 可选——存储承载凭据的环境变量**名**，而不是内联密钥；显式留空则丢弃。不能与 `--api-key` 共用 |
| `--provider-default-model <modelId>` | 可选——把该供应商自己的默认指向它的某个模型行，写成 `${id}/${model}`，指向不存在的行会被拒绝；显式留空则丢弃。顶层 `default_model` 是 `--default` 的字段 |
| `--custom-header <k=v>` | 可选，可重复——额外请求头，合并到已存储的映射上，因此只写一个会保留本行没提到的每个头；`--clear-custom-headers` 丢弃整个映射 |
| `--env <k=v>` | 可选，可重复——额外环境变量，合并方式相同；`--clear-env` 丢弃整个映射 |
| `--default` | 可选，同时把 `default_model` 设为 `<id>/<model>` |
| `--json` | 可选，以 JSON 输出写入后的 `providers` 与 `models`，其中已去掉 API 密钥明文 |

这里没有「留空就用默认值」的选项：`--api-key`、`--base-url`、`--model`、`--max-context-size` 都必须显式给出，缺任何一项都会报错退出——不会替你猜一个端点或上下文预算。

```sh
kimi provider create \
  --id demo \
  --type openai \
  --api-key YOUR_API_KEY \
  --base-url https://api.example.com/v1 \
  --model gpt-4.1 \
  --max-context-size 128000
```

成功时打印 `已添加供应商"demo"。`，并列出该供应商的模型别名。`create` 默认不设置默认模型，需要时加 `--default`，或之后在 TUI 里用 `/model` 选择。

`update <providerId>` 的选项：

| 选项 | 说明 |
| --- | --- |
| `<providerId>` | 位置参数，要修改的供应商 id |
| `--new-id <id>` | 改名 |
| `--type <wire>` | 换协议；不给时沿用当前值 |
| `--api-key <key>` | 换密钥；不给时沿用已存密钥（没有清空密钥的选项） |
| `--base-url <url>` | 换端点；不给时沿用当前值 |
| `--model <model>` | 新增或覆盖一行模型：同名行沿用未给的上下文长度与显示名称，新模型 ID 则需要 `--max-context-size` |
| `--max-context-size <tokens>` | 配合 `--model` 使用 |
| `--display-name <name>` | 配合 `--model` 使用；不给时沿用该行原值 |
| `--max-input-size <tokens>` | 配合 `--model` 使用；显式留空表示清除 `max_input_tokens` |
| `--max-output-size <tokens>` | 配合 `--model` 使用；显式留空表示清除 `max_output_tokens` |
| `--capabilities <list>` | 配合 `--model` 使用；替换该行的能力 |
| `--support-efforts <list>` | 配合 `--model` 使用；替换该行的档位，顺序按给定写入 |
| `--default-effort <name>` | 配合 `--model` 使用；必须是该行 `--support-efforts` 之一 |
| `--off-effort <name>` | 配合 `--model` 使用 |
| `--adaptive-thinking` / `--no-adaptive-thinking` | 配合 `--model` 使用；`--no-adaptive-thinking` 表示省略该键 |
| `--clear-adaptive-thinking` | 删除已存储的 `adaptive_thinking` 键；优先级高于上面两个 |
| `--protocol <wire>` | 按模型覆盖 wire 协议：`none` 回落到供应商 type，另外两个值写入 |
| `--beta-api` / `--no-beta-api` | 写 `beta_api = true` 或 `false`；只有 Anthropic 传输读它 |
| `--clear-beta-api` | 删除已存储的 `beta_api` 键 |
| `--reasoning-key <key>` | 指定承载推理内容的 wire 字段名；显式留空则清除 |
| `--model-base-url <url>` | 覆盖该模型的端点；显式留空则清除 |
| `--clear-overrides` | 丢弃该别名已存储的 `overrides` |
| `--api-key-env <name>` | 存储承载凭据的环境变量名而不是内联密钥；显式留空则丢弃。不能与 `--api-key` 共用 |
| `--provider-default-model <modelId>` | 把该供应商自己的默认指向它的某个模型行；显式留空则丢弃 |
| `--custom-header <k=v>` | 可重复；合并到已存储的映射上 |
| `--env <k=v>` | 可重复；合并到已存储的映射上 |
| `--clear-custom-headers` | 丢弃已存储的请求头映射 |
| `--clear-env` | 丢弃已存储的环境变量映射 |
| `--default` | 把 `default_model` 指向本次的模型（未给 `--model` 时是第一条） |
| `--json` | 以 JSON 输出写入后的配置，其中已去掉 API 密钥明文 |

**没给的字段保持原值**，只有 `--model` 会改动模型集合。改名与删行走同一条写盘路径：先删除旧 id（级联清掉旧模型别名与悬空的默认指针），再写入新记录；`default_model` / `default_provider` 指向该供应商时迁移到新 id，表单之外的字段（`env`、`custom_headers`、`source`、`max_output_size` 等）原样保留。

```sh
# 改名并换端点，其余字段保持原值
kimi provider update demo --new-id demo2 --base-url https://api2.example.com/v1

# 追加（或更新）一行模型，并设为默认模型
kimi provider update demo2 --model gpt-4.1-mini --max-context-size 128000 --default
```

> `--type` 只接受上面六种取值；不给 `--type` 时，已存储的类型原样保留。

## `kimi`

用于对接 Moonshot AI 的 OpenAI 兼容接口，包括 Kimi Code 托管服务和 Kimi Platform API 密钥。

- 默认 `base_url`：`https://api.moonshot.ai/v1`
- 凭证键名：`KIMI_API_KEY`、`KIMI_BASE_URL`
- 额外能力：支持视频上传

```toml
[providers.kimi]
type = "kimi"
base_url = "https://api.moonshot.ai/v1"
api_key = "sk-xxxxx"
```

> 使用 Kimi Code 托管服务时，`/login` 登录后会自动配置 `base_url` 和凭证，无需手动填写。

## `anthropic`

用于对接 Claude API。标准 Claude 模型自动启用视觉、工具调用及 Thinking（如支持）；自定义或未覆盖的模型需在 `[models.<alias>]` 里显式声明 `capabilities`。

- 默认 `base_url`：跟随 Anthropic SDK 默认值
- 凭证键名：`ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL`
- 默认 `max_tokens`：按模型自动推断。如需覆盖，在模型别名上设 `max_output_size`

```toml
[providers.anthropic]
type = "anthropic"
api_key = "sk-ant-xxxxx"

[models."claude-opus-4-7"]
provider = "anthropic"
model = "claude-opus-4-7"
max_context_size = 200000
# max_output_size = 32000  # 可选，省略时使用模型推断的默认值
```

## `openai`

用于对接 OpenAI Chat Completions 协议，也可连接任何兼容该协议的第三方服务（覆盖 `base_url` 即可）。

第三方推理模型（DeepSeek、Qwen、One API 等）开箱即用：CLI 自动处理原生推理字段和 `reasoning_effort` 注入。如果兼容网关用非标准字段名返回推理内容，在模型别名上设 `reasoning_key` 覆盖。如果供应商在普通正文中用 `<think>` 或 `<thinking>` 标签包裹推理内容，CLI 会将该段与答案分开，按会话的思考显示设置折叠；JSON 或代码块中的字面标签仍按文本显示。

- 默认 `base_url`：`https://api.openai.com/v1`
- 凭证键名：`OPENAI_API_KEY`、`OPENAI_BASE_URL`

```toml
[providers.openai]
type = "openai"
base_url = "https://api.openai.com/v1"
api_key = "sk-xxxxx"
```

## `deepseek`

DeepSeek 自有端点的一等 provider。它走 OpenAI Chat Completions 协议（所以 `type` 仍是 `openai`），但以自己的 id 注册后，CLI 才能把它认作 DeepSeek 模型家族：家族输出上限、推理回放规则、被忽略的采样参数，以及家族提示词。不写这一节时这些行为仍按模型名生效，只是端点没有声明默认值，`base_url` 必须自己填。

- 默认 `base_url`：`https://api.deepseek.com`
- 凭证键名：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`
- 定义选取：由 provider 的 **id** `deepseek` 选中这一节，`type` 仍写 `openai`。不写 `base_url` 时依次回落到 env 子表里的 `DEEPSEEK_BASE_URL` 与上面声明的默认值。
- 家族识别：模型 id 中任一段以 `deepseek` 开头（最长前缀优先），也包括 `deepseek/deepseek-v4` 和 `vendor/deepseek-proxy/foo` 这类带供应商前缀与网关形态的写法

```toml
[providers.deepseek]
type = "openai"
base_url = "https://api.deepseek.com"
api_key = "sk-xxxxx"

[models.deepseek-v4.1-flash]
provider = "deepseek"
model = "deepseek-v4.1-flash"
```

该家族的请求在你未显式指定时也会带上输出上限（非思考 8192、思考 65536、`max` 档 131072），这样端点自己的默认值偏低时不会静默截断回答。要覆盖就在模型别名上设 `max_output_size`。

## `openai_responses`

对应 OpenAI 较新的 Responses API，始终以流式方式工作。配置方式与 `openai` 相同。

- 默认 `base_url`：`https://api.openai.com/v1`
- 凭证键名：`OPENAI_API_KEY`、`OPENAI_BASE_URL`

```toml
[providers.openai-responses]
type = "openai_responses"
base_url = "https://api.openai.com/v1"
api_key = "sk-xxxxx"
```

## `google-genai`

用于直连 Google Gemini API。thinking、视觉及多模态能力按模型名自动识别。

- 凭证键名：`GOOGLE_API_KEY`

```toml
[providers.gemini]
type = "google-genai"
api_key = "xxxxx"
```

如需经由兼容 Gemini 协议的代理/网关访问，可设置 `base_url`（或 `GOOGLE_GEMINI_BASE_URL` 环境变量）；不填时使用 SDK 默认地址 `https://generativelanguage.googleapis.com`。

结尾的 `/v1beta` 会在请求前去掉。SDK 随后自行追加 API 版本与路径（如 `/v1beta/models/<model>:generateContent`）。

```toml
[providers.gemini]
type = "google-genai"
api_key = "xxxxx"
base_url = "https://your-gateway.example"
```

## `google-ai-plan`

实验性功能。使用具备 Google AI Pro/Ultra 资格的 Google 账号登录，走 Google 的按用户配额 Interactions 接口，而不是 Gemini API 密钥。

在 TUI 里运行 `/login` 并选择 Google AI Pro/Ultra；在 CLI 里运行：

```sh
kimi login --provider google-ai-plan
```

该命令会写入 `google-ai-plan` provider，以及 `gemini-4-hydrogen`（默认）、`gemini-4-neon`、`gemini-4-carbon` 三个模型，并把 Hydrogen 设为默认模型。thinking 档位：Hydrogen 和 Neon 支持 `low`、`medium`、`high`、`xhigh`；Carbon 最高 `high`；thinking 不能关闭。Google 的计划资格和每日配额错误会作为普通 provider 失败返回，因此不合格的账号会在第一次请求时失败，而不是在登录时失败。

该 provider 仍是实验性功能，需要能访问 `generativelanguage.googleapis.com`。

## `bedrock`

用于接入 Amazon Bedrock。一个 `bedrock` 供应商可以承载 Anthropic Messages API 或 OpenAI 兼容 API 的模型——CLI 会按 Bedrock 模型 ID 逐个推断线路协议，因此 Claude、GPT 和 Kimi 模型可以共用同一个供应商条目。

### 认证

`type = "bedrock"` 的供应商可以使用标准 [AWS CLI 凭证链](https://docs.aws.amazon.com/zh_cn/cli/latest/userguide/cli-chap-configure.html)，基于你的 AWS 环境凭证（来自 SSO、实例角色、环境变量、共享配置等）生成短期持有者令牌（bearer token）。只需指定 AWS 区域，可选地再指定一个命名 [profile](https://docs.aws.amazon.com/zh_cn/cli/latest/userguide/cli-configure-files.html#cli-configure-files-using-profiles)：

```toml
[providers.bedrock]
type = "bedrock"

[providers.bedrock.env]
AWS_REGION = "us-east-1"
# AWS_PROFILE = "my-profile"   # 可选的 AWS CLI 命名 profile
```

另外，也可以改用 [Amazon Bedrock API 密钥](https://docs.aws.amazon.com/zh_cn/bedrock/latest/userguide/api-keys.html)，通过 `api_key`、`api_key_env` 或 `[providers.bedrock.env]` 子表中的 `AWS_BEARER_TOKEN_BEDROCK` 键来配置。不过出于安全考虑，AWS 一般不建议使用长期 API 密钥。已配置的密钥始终优先于环境凭证链。

区域必须能从 `AWS_REGION` 或 `AWS_DEFAULT_REGION`（写在子表里或在 shell 中导出）解析出来；目前不支持从 `~/.aws/config` 推断默认区域。

### 端点 URL

base URL 默认取区域化的 `bedrock-runtime.<region>.amazonaws.com` 端点——只有当你需要自定义端点（如 `bedrock-mantle`、代理或 FIPS/双栈主机名）时才设置 `base_url`（或 `AWS_BEDROCK_BASE_URL` 环境键）。自定义 `base_url` 是完整 URL：必须包含模型所用协议的线路路径（`/anthropic` 或 `/openai/v1`），CLI 会原样使用它，不会追加协议后缀。

### 模型与线路协议

Bedrock 模型 ID 形如 `<vendor>.<model>`，并可带有跨区域推理 profile 前缀（`global.`、`us.`、`eu.` 等）。CLI 会在去掉该前缀后按模型 ID 推断线路协议，选择各模型系列在 `bedrock-runtime` 上实际提供的 API：

- `anthropic.*` → Anthropic Messages API
- `openai.gpt-oss*` → OpenAI Chat Completions API（这些开放权重模型在 `bedrock-runtime` 上仅提供此 API）
- 其他 `openai.*` → OpenAI Responses API（GPT-6 / GPT-5.6 系列仅提供此 API，也是 OpenAI 推荐的方向）
- `moonshotai.*` / `moonshot.*` → OpenAI Chat Completions API（Kimi 模型卡片推荐）

其他前缀默认使用 OpenAI Chat Completions API。要为同时提供多种 API 的模型另行选择时，请在模型别名上显式设置 `protocol`：

```toml
[models."sonnet"]
provider = "bedrock"
model = "global.anthropic.claude-sonnet-4-6"
max_context_size = 200000

[models."gpt-6"]
provider = "bedrock"
model = "global.openai.gpt-6-astra"   # 推断为 OpenAI Responses API
max_context_size = 1050000

[models."gpt-oss"]
provider = "bedrock"
model = "openai.gpt-oss-120b-1:0"     # 推断为 OpenAI Chat Completions API
max_context_size = 128000

[models."kimi-k3-responses"]
provider = "bedrock"
model = "global.moonshotai.kimi-k3"
protocol = "openai_responses"         # 显式覆盖：Kimi K3 同时提供 Responses API
max_context_size = 1000000
```

当前大多数 Bedrock 模型要求使用推理 profile ID（即 `global.` / `us.` 等前缀），而不是基础模型 ID；请查阅目标模型的[模型卡片](https://docs.aws.amazon.com/zh_cn/bedrock/latest/userguide/model-cards.html)，了解所支持的 API 与推理 profile 的完整信息。

## `vertexai`

与 `google-genai` 共用实现，`type = "vertexai"` 时切换到 Vertex AI 访问路径。

认证走 Google Cloud 标准 ADC 流程（`gcloud auth application-default login` 或 `GOOGLE_APPLICATION_CREDENTIALS` 服务账号 JSON），这部分与 Kimi Code 无关。**项目 ID 和区域必须写在 `[providers.vertexai.env]` 子表里**。直接在 shell 里 `export GOOGLE_CLOUD_PROJECT` 不会被 CLI 读取。

```toml
[providers.vertexai]
type = "vertexai"

[providers.vertexai.env]
GOOGLE_CLOUD_PROJECT = "my-gcp-project"
GOOGLE_CLOUD_LOCATION = "us-central1"
```

```sh
gcloud auth application-default login   # 一次性完成认证
kimi
```

如需让 Vertex 请求走自定义（如代理）端点，可设置 `base_url`（或 `GOOGLE_VERTEX_BASE_URL` 环境变量）；不填时使用 SDK 默认的区域化 `*-aiplatform.googleapis.com` 地址。结尾的 `/v1beta1` 会在请求前去掉。SDK 随后自行追加 `/v1beta1/publishers/google/models/…`。


## OAuth 与凭证注入

Kimi Code 托管服务使用 OAuth 而非静态 API 密钥。运行 `/login` 后，内置的认证工具链会自动写入并刷新凭证，因此无需在 `config.toml` 中手动配置。

## 下一步

- [配置文件](./config-files.md) — `providers` 和 `models` 表的完整字段参考
- [配置覆盖](./overrides.md) — 供应商凭证的解析优先级规则
- [环境变量](./env-vars.md) — 各供应商对应的凭证键名列表
