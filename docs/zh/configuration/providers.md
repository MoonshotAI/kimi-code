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
| [`vertexai`](#vertexai) | Google GenAI on Vertex | Google Cloud Vertex AI |

所有供应商默认以流式方式与模型交互。思考、视觉、工具调用等能力按模型名前缀自动匹配，通常不需要手动声明。

**凭证优先级**：`api_key`、`api_key_env` 或 `api_key_command`（互斥替代项，只能设置其中一个）> `[providers.<name>.env]` 子表键（三者都不存在时才读）> 全部缺失时启动报错。除显式声明的 `api_key_env` 和 `api_key_command` 外，CLI 不会从 shell 环境变量自动取凭证，详见[从命令读取 API 密钥](#从命令读取-api-密钥)和[配置覆盖：供应商凭证](./overrides.md#供应商凭证)。

## `/provider` — 交互式供应商管理

不想手动编辑 TOML？在 TUI 里输入 `/provider` 打开**供应商管理器**，可以以交互方式添加或删除供应商。

![/provider 供应商管理器](../../media/provider-manager.jpg)

管理器按来源把供应商显示为一行行条目。操作方式：

- ↑/↓ 移动光标，←/→ 翻页
- `d` 键删除当前供应商（有 `[y/N]` 确认）
- 在 `[ Add New Platform ]` 行按 Enter 添加新供应商

添加时有两条路径：

- **Known third-party provider**：从 [models.dev](https://models.dev/) 拉取模型目录，选供应商 → 输入 API 密钥 → 选默认模型。目录未声明协议类型的供应商（如 xai、openrouter 这类厂商专用 SDK）会按 OpenAI 兼容协议导入并显示“guessed”提示；目录没有可用端点时会先弹出 base URL 输入框；Amazon Bedrock / Cohere 等专有协议和无法识别的显式协议会被拒绝导入。已下线（deprecated）和 alpha 状态的模型不会出现在导入列表中。如果公共目录不可达，CLI 会回退到内置目录快照，离线或网络受限环境下也能完成导入
- **Custom registry (api.json)**：粘贴自定义 registry 地址，私有 registry 再附上 Bearer token，CLI 自动创建 `providers` / `models` 条目。registry 的地址和 token 存在 [`[provider_registries.<id>]`](./config-files.md#provider-registries) 里，导入的每个供应商用 `registry = "<id>"` 指向它，并带一份供旧版本读取的密钥副本。这个 token 既用来拉取 registry，也用于它下面所有供应商的请求，所以在桌面端设置里改其中任意一个供应商的密钥，整个 registry 都会换用新密钥，之后的刷新也不会改回去。当 registry 条目声明了 `env` 字段（存放 API 密钥的环境变量名）时，CLI 会把它作为提示打印出来——想用就在 `config.toml` 里给这个 registry 条目自己设置 `api_key_env`。绑定永远不会自动发生：registry 既决定变量名、又决定凭证发往的端点，不能由它来选择读取你的哪份密钥。后续启动时，同一个 registry 下的供应商会一起刷新，因此上游新增、删除供应商以及模型元数据变化都会同步。如果 registry 之后列出了一个和你手动配置的供应商同名的条目，你的供应商保持不变。导入的供应商的 `type`、`base_url` 和模型列表来自 registry，不能在桌面端设置里修改。在那里删除某个导入的供应商后，之后的刷新不会再把它加回来；在同一个 registry 的其他供应商里点 **全部恢复**（或者用同一个地址重新导入）可以恢复，**移除 api.json 源** 会把 registry 连同它下面的供应商一起删掉。

  registry 中的模型还可以声明 `upgrade` 对象。`model` 选择同一供应商下的替代模型，`migration_markdown` 提供迁移说明（其中的 `{model_from}` 和 `{model_to}` 会在导入时替换为模型 ID），`retirement_at` 是可选的 RFC3339 时间戳或 `null`。该字段会保存在对应的模型别名上，并通过 `GET /api/v1/models` 返回，客户端每次重新读取模型目录后都能恢复迁移提示。刷新会同步或移除这些元数据；只要默认模型仍在 registry 中，刷新就不会修改它。registry 删除默认模型时，如果该模型此前声明的 `upgrade` 目标仍然存在，默认模型会切换到该目标并保留思考设置；否则默认模型与思考设置一并清空。仍在使用被删除模型的已打开会话也会切换到该目标，目标支持时保留各自的思考强度。因此下线模型时，应先给它声明 `upgrade` 并保留一段过渡期，让客户端至少刷新一次，再从 registry 中删除。

  启动时，如果当前模型存在有效的升级目标，TUI 会显示迁移提示，包括从会话列表选择并恢复会话之后。迁移说明以 Markdown 渲染。提示会等待输入框为空，且没有正在运行的回合或打开的对话框；如果被审批或提问打断，会在输入框再次空闲后重新显示。按 `Enter` 确认；空格不会接受迁移。接受后会切换模型，并在原模型支持思考且目标模型支持当前档位时沿用当前档位，否则使用目标模型的默认档位；选择保留当前模型则会记录该决定，之后不再提示同一次迁移。如果启动刷新发现 registry 已删除默认模型，TUI 会显示警告；当前会话正在使用该模型时，会按同样的档位规则直接切换到替代模型，不再询问。

  除了启动时自动刷新，你也可以在运行时手动触发同样的刷新：`/provider refresh` 重新拉取所有供应商的模型列表，`/provider refresh <providerId>` 只刷新指定供应商。命令会按供应商汇报新增和下架的模型；被下架的 alias 对绑定它的 agent 从下一轮起不再可解析，因此下架项会在输出中高亮标出。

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

::: warning 注意
通过 `/login` 登录的 Kimi Code OAuth 托管账号不会在 `/provider` 里显示，请用 `/login` 和 `/logout` 管理。
:::

非交互环境下也可以用 shell 命令完成同样操作：[`kimi provider`](../reference/kimi-command.md#kimi-provider)。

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

如果把 `base_url` 指向自建网关或第三方兼容服务，Kimi Code 向该地址发送模型请求时不再自动附带设备 ID、主机名等设备信息。你在 `custom_headers` 中指定的请求头仍会发送。

## `anthropic`

用于对接 Claude API。标准 Claude 模型自动启用视觉、工具调用及思考（如支持）；自定义或未覆盖的模型需在 `[models.<alias>]` 里显式声明 `capabilities`。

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

第三方推理模型（DeepSeek、Qwen、One API 等）开箱即用：CLI 自动处理 `reasoning_content` 字段和 `reasoning_effort` 注入。如果你的网关用非标准字段名返回推理内容，在模型别名上设 `reasoning_key` 覆盖。

- 默认 `base_url`：`https://api.openai.com/v1`
- 凭证键名：`OPENAI_API_KEY`、`OPENAI_BASE_URL`

```toml
[providers.openai]
type = "openai"
base_url = "https://api.openai.com/v1"
api_key = "sk-xxxxx"
```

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

用于直连 Google Gemini API。思考、视觉及多模态能力按模型名自动识别。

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

## 从命令读取 API 密钥

设置 `api_key_command` 后，Kimi Code 会在本机运行该命令，并从标准输出读取 API 密钥。密钥只保存在钥匙串或密码管理器里，不写入 `config.toml`，轮换时通过同一条命令生效。写成字符串时经 shell 执行（支持管道与参数），写成字符串数组时直接执行程序，不经过 shell：

```toml
api_key_command = ["example-key-helper", "--profile", "dev"]
```

在供应商里使用命令提供的密钥：

```toml
[providers.example-api]
type = "openai"
base_url = "https://api.example.com/v1"
api_key_command = "pass show example-api"

[models."example-api/model-a"]
provider = "example-api"
model = "model-a"
max_context_size = 131072
```

常见钥匙串写法：

```toml
# macOS 钥匙串
api_key_command = "security find-generic-password -s example-api -w"

# 1Password CLI
api_key_command = "op read op://Private/example-api/credential"
```

输出格式与运行规则：

- **输出**：单行 API 密钥，或 JSON 对象 `{"api_key": "...", "expires_at": "2026-12-31T12:00:00Z"}`（`expires_at` 可为 ISO 8601 时间戳或 Unix 时间戳，选填）。
- **缓存**：首次使用（含 `/models` 模型发现与刷新）时按需运行。未设 `expires_at` 时在进程内缓存，设置后在临近过期时刷新。密钥不会写入磁盘或日志。
- **401 重试**：收到 HTTP 401 时重新运行一次命令并重试一次请求，不会继续重试。
- **超时与报错**：每次运行限 15 秒，超时即终止。非零退出、超时或空输出会使请求失败，报错给出供应商与退出码，不回显标准错误内容以防泄露凭证。
- **互斥**：同一供应商最多设置 `api_key`、`api_key_env`、`api_key_command`、`oauth` 之一。从 api.json registry 导入的供应商不能设置 `api_key_command`，registry 下发的命令字段会被忽略。

::: warning 注意
Kimi Code 会在本机用你的权限运行该命令（字符串形式经 shell 执行），请只在 `config.toml` 中填写你自己信任的命令。远端 registry 无法把命令注入你的配置。
:::

## OAuth 与凭证管理

Kimi Code 托管服务使用 OAuth。运行 `/login` 后，客户端会自动保存和刷新凭证，无需在 `config.toml` 中手动填写 API 密钥。

## 下一步

- [配置文件](./config-files.md) — `providers` 和 `models` 表的完整字段参考
- [配置覆盖](./overrides.md) — 供应商凭证的解析优先级规则
- [环境变量](./env-vars.md) — 各供应商对应的凭证键名列表
