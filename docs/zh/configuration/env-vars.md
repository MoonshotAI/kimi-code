# 环境变量

Kimi Code CLI 通过环境变量控制少数运行时行为：迁移数据目录、关闭遥测、不改配置文件临时切换模型。

::: warning 重要：API 密钥不在这里配置
`KIMI_API_KEY`、`ANTHROPIC_API_KEY`、`OPENAI_API_KEY` 等密钥变量**不会**从 shell 环境变量自动读取。在终端里 `export KIMI_API_KEY=xxx` 不会让任何供应商获得密钥。密钥必须写在 `config.toml` 的 `[providers.<name>]` 段或 `[providers.<name>.env]` 子表里。

例外包括：`KIMI_MODEL_*` 系列、供应商的 `api_key_env` 字段，以及少数由厂商 SDK 直接从 shell 读取的凭证（`GOOGLE_APPLICATION_CREDENTIALS`，以及 Amazon Bedrock 的 AWS 凭证链）。详见[用环境变量定义模型](#用环境变量定义模型kimi_model_)和[供应商凭证键](#供应商凭证键写在-configtoml-里)。

背景说明见[配置覆盖：供应商凭证](./overrides.md#供应商凭证)。
:::

## 核心路径

### `KIMI_CODE_HOME`

覆盖数据根目录，默认 `~/.kimi-code`。设置后，配置文件、会话、日志、OAuth 凭据等全部数据都落到新路径下：

```sh
export KIMI_CODE_HOME="/path/to/custom/kimi-code"
```

> 确保目录可写。多个 `kimi` 实例共用同一个 `KIMI_CODE_HOME` 会共享配置和凭证。

数据目录的完整结构见[数据路径](./data-locations.md)。

### `KIMI_DISABLE_TELEMETRY`

设为 `1` 关闭匿名遥测上报（也接受 `true`/`yes`/`y`，不区分大小写）：

```sh
export KIMI_DISABLE_TELEMETRY=1
```

### `KIMI_MODEL_*` 系列

不修改 `config.toml` 临时切换模型：设置 `KIMI_MODEL_NAME` 后，CLI 在内存里合成一个临时供应商，重启后失效。详见[用环境变量定义模型](#用环境变量定义模型kimi_model_)。

### `KIMI_CODE_CUSTOM_HEADERS`

::: info 新增
新增于 0.20.2。
:::

为所有出站的模型请求附加自定义 HTTP 请求头：LLM 聊天请求（所有供应商协议）和 `/models` 模型列表请求都会携带。适合网关按请求头路由的场景，例如指定集群：

```sh
export KIMI_CODE_CUSTOM_HEADERS=$'X-Gateway-Cluster: my-cluster\nX-Custom-Tag: debug'
```

格式与 `ANTHROPIC_CUSTOM_HEADERS` 一致：由换行分隔的 `Name: Value` 行，键名和值两端的空白会被去除，不含冒号的行会被忽略。

> 优先级：Kimi 身份头（`User-Agent`、`X-Msh-*`）和 `config.toml` 里供应商的 `custom_headers`（见 [配置文件](./config-files.md#providers)）会覆盖这里的同名条目。认证头的行为因协议而异：在 `kimi`、`openai`、`openai_responses` 协议上，`Authorization` 条目会替换生成的 bearer token；`/models` 列表请求始终使用自己的认证头。`authorization` 这类大小写变体不会被当作同名头。它会与真正的头合并，可能导致请求失败。不要用它设置认证等保留头。需要按供应商区分请求头时，请改用 `custom_headers`。

### `KIMI_CODE_OPENAI_PROMPT_CACHE_KEY`

当没有供应商 trait 显式编码缓存键时，控制是否向非官方 OpenAI 端点发送 `prompt_cache_key`。对于没有专属 trait 覆盖的 `openai` 与 `openai_responses` 供应商，默认仅向官方 OpenAI 端点（`api.openai.com`）发送 prompt cache key，以避免与拒绝未知字段的第三方网关或代理产生兼容性问题（专用的 `kimi` 供应商则始终通过其 provider trait 附加 `prompt_cache_key`，不受端点限制）。

设置为 `1` 或 `true`（不区分大小写）可为兼容的第三方 OpenAI 网关强制启用缓存键透传：

```sh
export KIMI_CODE_OPENAI_PROMPT_CACHE_KEY=1
```

## 供应商凭证键（写在 config.toml 里）

下面这些键名写在 `config.toml` 的 `[providers.<name>.env]` 子表里，作为 `api_key` / `base_url` 的备用来源。除非某一行另有说明，CLI 只从配置文件读取这些键名，不从 `process.env` 读取。

上面的惯用键名是按供应商类型固定的。如果更希望把密钥放在 shell 环境里并使用自定义变量名，可以在供应商上设置 [`api_key_env`](./config-files.md#providers)：CLI 会在每次请求时从该变量读取密钥。

这样设计是为了让你保留熟悉的键名写法，同时把密钥放在配置文件里统一管理：

```toml
[providers.kimi.env]
KIMI_API_KEY = "sk-xxx"
KIMI_BASE_URL = "https://api.moonshot.ai/v1"
```

各供应商对应的键名：

| 键名 | 适用供应商 | 默认值 |
| --- | --- | --- |
| `KIMI_API_KEY` | Kimi / Moonshot | 无 |
| `KIMI_BASE_URL` | Kimi / Moonshot | `https://api.moonshot.ai/v1` |
| `ANTHROPIC_API_KEY` | Anthropic | 无 |
| `ANTHROPIC_BASE_URL` | Anthropic | Anthropic SDK 默认值 |
| `OPENAI_API_KEY` | OpenAI（`openai` 和 `openai_responses`） | 无 |
| `OPENAI_BASE_URL` | OpenAI（`openai` 和 `openai_responses`） | `https://api.openai.com/v1` |
| `AWS_BEARER_TOKEN_BEDROCK` | Amazon Bedrock | 无 |
| `AWS_DEFAULT_REGION` | Amazon Bedrock | shell 中的值（如有） |
| `AWS_REGION` | Amazon Bedrock | 已配置的 `AWS_DEFAULT_REGION` 或 shell 中的值 |
| `AWS_BEDROCK_BASE_URL` | Amazon Bedrock | 按区域推导为 `bedrock-runtime.<region>.amazonaws.com` |
| `AWS_PROFILE` | Amazon Bedrock | 回退到 shell 中的值 |
| `GOOGLE_API_KEY` | Google GenAI、Vertex AI | 无 |
| `VERTEXAI_API_KEY` | Vertex AI | 无 |
| `GOOGLE_CLOUD_PROJECT` | Vertex AI | 无 |
| `GOOGLE_CLOUD_LOCATION` | Vertex AI | 无 |

::: warning
有两类凭证机制绕过配置表，直接从系统环境读取：

- `GOOGLE_APPLICATION_CREDENTIALS`（服务账号 JSON 路径）由 Google SDK 通过 ADC 流程读取，CLI 不参与。
- 对于 Amazon Bedrock，AWS 秘密凭证（`AWS_ACCESS_KEY_ID`、`AWS_SECRET_ACCESS_KEY`、`AWS_SESSION_TOKEN`、SSO 或 `~/.aws/credentials`）由 AWS SDK 的标准凭证链从 shell 读取。把它们写进 `[providers.<name>.env]` 不受支持、也不生效——CLI 只把区域和 profile 传给令牌生成器，由令牌生成器自行解析凭证。

其他所有键名都必须写在 `[providers.<name>.env]` 子表里。
:::

供应商类型与字段的完整说明见[平台与模型](./providers.md)。

## OAuth 与托管端点

这组变量用于将 OAuth 认证和托管服务端点指向自建或测试环境，日常使用不需要设置。

| 环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `KIMI_CODE_OAUTH_HOST` | OAuth 认证 host，优先级最高 | 未设时回退到 `KIMI_OAUTH_HOST` |
| `KIMI_OAUTH_HOST` | OAuth 认证 host，作为上一个的 fallback | 未设时使用 `https://auth.kimi.com` |
| `KIMI_CODE_BASE_URL` | OAuth 登录后的托管 API base URL | `https://api.kimi.com/coding/v1` |
| `KIMI_CODE_REGION_MARKER` | 安装渠道标记和未登录时的本地区域推断 | 默认启用；设为 `off` 同时禁用并使用 `mainland-cn` 默认值 |

::: warning
`KIMI_CODE_BASE_URL`（OAuth 托管服务，指向 `kimi.com`）和 `KIMI_BASE_URL`（API 密钥直连，指向 `moonshot.ai`）是两个不同的变量，请按场景区分。
:::

## 用环境变量定义模型（`KIMI_MODEL_*`）

测试时想换个模型但不想动 `config.toml`？设置 `KIMI_MODEL_NAME` 后，CLI 会从 `KIMI_MODEL_*` 系列变量在内存里合成出一个临时供应商和模型别名，不写回配置文件。优先级高于 `config.toml` 的 `default_model`，但低于启动时 `-m <alias>` 选项。

```sh
export KIMI_MODEL_NAME="kimi-for-coding"
export KIMI_MODEL_API_KEY="YOUR_API_KEY"
export KIMI_MODEL_BASE_URL="https://api.example.com/v1"
export KIMI_MODEL_MAX_CONTEXT_SIZE="262144"
export KIMI_MODEL_CAPABILITIES="image_in,thinking"
kimi
```

完整变量列表：

| 环境变量 | 必填 | 用途 | 默认值 |
| --- | --- | --- | --- |
| `KIMI_MODEL_NAME` | 是（同时是启用开关） | 发送给 API 的模型 ID | — |
| `KIMI_MODEL_API_KEY` | 是 | API 密钥 | — |
| `KIMI_MODEL_PROVIDER_TYPE` | 否 | 供应商类型：`kimi`、`anthropic`、`openai` | `kimi` |
| `KIMI_MODEL_BASE_URL` | 否 | API 基础 URL | 各类型有各自默认值 |
| `KIMI_MODEL_MAX_CONTEXT_SIZE` | 否 | 最大上下文长度（token 数） | `262144`（256K） |
| `KIMI_MODEL_CAPABILITIES` | 否 | 逗号分隔的能力标签，与自动探测的能力取并集 | `image_in,thinking` |
| `KIMI_MODEL_DISPLAY_NAME` | 否 | 在 `/model` 中显示的名称 | 回退到 `KIMI_MODEL_NAME` |
| `KIMI_MODEL_MAX_OUTPUT_SIZE` | 否 | 单次输出上限（仅 `anthropic`）；设置后会覆盖内置的 Claude 上限 | 模型默认值 |
| `KIMI_MODEL_REASONING_KEY` | 否 | 推理字段名覆盖（仅 `openai`） | 自动探测 |
| `KIMI_MODEL_THINKING_EFFORT` | 否 | Thinking 强度：`low`/`medium`/`high`/`xhigh`/`max` | — |
| `KIMI_MODEL_ADAPTIVE_THINKING` | 否 | 强制开启或关闭 adaptive thinking（仅 `anthropic`） | 按模型名推断 |

设置了 `KIMI_MODEL_NAME` 但缺少必填变量时，启动会立即失败并给出明确提示。

## 运行时开关

控制遥测、后台任务、plugin marketplace 等子系统行为的开关变量：

| 环境变量 | 用途 | 合法值 |
| --- | --- | --- |
| `KIMI_DISABLE_TELEMETRY` | 关闭匿名遥测上报 | `1`、`true`、`yes`、`y`（不区分大小写） |
| `KIMI_CODE_PASSWORD` | 为 `kimi web` 本地服务设置并列鉴权密码；绑到非本机地址时建议设置，见 [安全注意](../guides/web.md#安全注意) | 任意非空字符串；未设置时仅 token 有效 |
| `KIMI_CODE_SESSION_IDLE_RECLAIM_MS` | `kimi web` 会话空闲多久（毫秒）后从内存卸载；之后访问会自动恢复（默认 `1800000`；`0` 表示不卸载） | 非负整数；非法值会立即失败 |
| `KIMI_CODE_BACKGROUND_KEEP_ALIVE_ON_EXIT` | 会话关闭时是否保留后台任务，优先级高于 `config.toml`。默认会在退出时停止后台任务 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_BACKGROUND_BASH_TASK_TIMEOUT_S` | 后台 `Bash` 任务的默认超时（秒），也用于前台命令转入后台后的重新计时，优先级高于 `[task] bash_task_timeout_s`；`0` 或未设置表示无超时 | 非负整数；非法值被忽略 |
| `KIMI_CODE_BACKGROUND_PRINT_BACKGROUND_MODE` | `kimi -p` 主轮次结束后仍有后台任务待处理时的行为，优先级高于 `[task] print_background_mode` | `exit`、`drain` 或 `steer`；非法值被忽略 |
| `KIMI_CODE_BACKGROUND_PRINT_WAIT_CEILING_S` | print 模式 drain/steer 等待的时长上限（秒），优先级高于 `[task] print_wait_ceiling_s` | 正整数；非法值被忽略 |
| `KIMI_CODE_BACKGROUND_PRINT_MAX_TURNS` | print 模式下由后台任务完成触发的新轮次上限，优先级高于 `[task] print_max_turns` | 正整数；非法值被忽略 |
| `KIMI_IMAGE_MAX_EDGE_PX` | 图片压缩的最长边上限（像素），优先级高于 `config.toml` 的 `[image] max_edge_px`（默认 `2000`） | 正整数；非法值被忽略 |
| `KIMI_IMAGE_READ_BYTE_BUDGET` | 图片以内嵌方式发送时的单图字节预算，优先级高于 `config.toml` 的 `[image] read_byte_budget`（默认 `512000`） | 正整数；非法值被忽略 |
| `KIMI_CODE_PLUGIN_MARKETPLACE_URL` | 覆盖 `/plugins` 加载的 marketplace JSON；默认根据 managed provider 配置或 `KIMI_CODE_BASE_URL` 派生 `${baseURL}/plugins/marketplace` | 也接受 `http://`、`file://` URL 和本地路径 |
| `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` | 限制 AgentSwarm 可同时运行的 subagent 数量；不设置表示不限制 | 正整数；非法值会立即失败 |
| `KIMI_CODE_SUBAGENT_SCOPE_CACHE_SIZE` | 保留在内存中的已完成 subagent scope 数量，超出后最旧的会被驱逐，恢复时从持久化状态按需重建（默认 `32`；`0` 或负数 = 不驱逐） | 整数；非法值会立即失败 |
| `KIMI_CODE_SUBAGENT_SCOPE_EVICT_TIMEOUT_MS` | 单个 subagent scope 驱逐允许的最长时间（毫秒），超时后驱逐队列跳过它继续后续驱逐（默认 `15000`） | 正整数；非法值会立即失败 |
| `KIMI_SUBAGENT_TIMEOUT_MS` | 单个 `Agent` subagent 可运行的最长时间（毫秒），优先级高于 `config.toml` 的 `[subagent] timeout_ms` | 正整数；非法值回退到配置或默认值 |
| `KIMI_CODE_SWARM` | 新建会话默认进入 swarm mode（含 `kimi -p`）；仍可在会话内通过 `/swarm off` 关闭 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off`；未设置或其他值保持关闭 |
| `KIMI_CODE_SWARM_TIMEOUT_MS` | `AgentSwarm` subagent 可运行的最长时间（毫秒），优先级高于 `config.toml` 的 `[swarm] timeout_ms` | 正整数；非法值回退到配置或默认值 |
| `KIMI_CODE_IDENTITY_NAME` | Agent 在系统提示词中的自称，优先级高于 `config.toml` 的 `[identity] name`，不写回配置文件 | 任意非空字符串；空值视为未设置 |
| `KIMI_CODE_IDENTITY_SLUG` | 协议标识（`User-Agent` 产品名、MCP 客户端名），优先级高于 `[identity] slug`；未设置时由名称派生 | 任意非空字符串；会转小写并将连续非字母数字字符折叠为 `-` |
| `KIMI_CODE_BUILTIN_PRODUCT_SKILLS` | 是否向模型提供介绍 Kimi Code 自身的内置 Skills，优先级高于 `config.toml` 的 `builtin_product_skills` | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_REPEAT_BREAKER` | 同一工具调用连续重复多次时，是否注入提醒并最终强制停止该轮。未设置时保持开启 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off`；其他值忽略 |
| `KIMI_CODE_SESSION_LOCK` | 本进程是否使用跨进程会话锁，防止两个 Kimi Code 进程同时写同一会话。未设置时保持开启；锁记录的 hostname 与当前环境不一致时会自动回收该锁。跨机器或容器共享同一会话目录时，应保证只有一个实例写入，或关闭此开关；关闭后回到加锁前的行为，多个进程同时写入时会话历史可能交错 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off`；其他值忽略 |
| `KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW` | 在 "Ask When Needed" 和 "Never Ask" 模式下启用实验性工具审批复核，审查 "Always Ask" 模式下会请你审批的 `Bash` 和 MCP 工具调用（持久配置等价于在 `config.toml` 的 `[experimental.cli]` 或 `[experimental.desktop]` 下设置 `auto_review = true`），详见 [`auto_review` 配置](./config-files.md#auto-review) | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_CONTEXT_INSPECTOR` | 在桌面端和 Web UI 中启用 Beta 阶段的上下文用量圆环与组成查看（持久配置等价于在 `config.toml` 的 `[experimental.desktop]` 或 `[experimental.cli]` 下设置 `context_inspector = true`；桌面端不会读取登录 Shell 启动脚本中导出的 `KIMI_CODE_EXPERIMENTAL_*`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER` | 在 TUI `Updates` 面板、桌面端和 Web UI 中启用实验性的 `NotifyUser` 进展更新（持久配置等价于在 `config.toml` 的 `[experimental.cli]`（`kimi` / `kimi web`）或 `[experimental.desktop]`（桌面端）下设置 `notify_user = true`，对新建会话生效） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION` | 在 TUI、桌面端和 Web UI 中启用 Beta 阶段的下一条提示词预测，在轮次正常完成后显示建议（持久配置等价于在 `config.toml` 的 `[experimental.cli]` 或 `[experimental.desktop]` 下设置 `prompt_prediction = true`），详见[提示词预测](../guides/interaction.md#提示词预测（beta）) | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_READ_MEDIA_MERGED` | 在 TUI、桌面端和 Web UI 中启用实验性的用 [`Read`](../reference/tools.md#文件类) 读取图片和视频功能，不再单独提供 `ReadMediaFile` 工具（持久配置等价于在 `config.toml` 的 `[experimental.cli]` 或 `[experimental.desktop]` 下设置 `read_media_merged = true`，对新建会话生效） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_SESSION_MENTIONS` | 在桌面端和 Web UI 中启用实验性的 `@` 引用会话功能（持久配置等价于在 `config.toml` 的 `[experimental.desktop]` 或 `[experimental.cli]` 下设置 `session_mentions = true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_SIDEBAR_MULTI_TAB` | 在桌面端和 Web UI 中启用实验性的多标签页会话列表（`进行中` / `已完成` / `项目`；持久配置等价于在 `config.toml` 的 `[experimental.desktop]` 或 `[experimental.cli]` 下设置 `sidebar_multi_tab = true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_TOWER` | 启用实验性 [Tower 多 Agent 协作](../guides/tower.md) 和 `/tower` 命令，需在启动前设置。持久配置等价于在 `config.toml` 的 `[experimental.cli]` 或 `[experimental.desktop]` 下设置 `tower = true`；在运行中的进程里修改该配置后，需要重启 Kimi Code | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_TUI_DOM` | 启用 Beta 阶段的新全屏渲染器，用新的渲染引擎绘制 TUI 全屏模式，需在启动前设置。持久配置等价于在 `config.toml` 的 `[experimental.cli]` 下设置 `tui_dom = true`；在运行中的进程里修改该配置后，需要重启 Kimi Code | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_EXPERIMENTAL_WAIT_FOR` | 在 TUI、桌面端和 Web UI 中启用实验性的 [`WaitFor`](../reference/tools.md#后台任务) 工具，让 Agent 可以在当前轮次内等待后台任务完成（持久配置等价于在 `config.toml` 的 `[experimental.cli]` 或 `[experimental.desktop]` 下设置 `wait_for = true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_WATCH` | 是否挂文件系统 watch 以热更新配置和工作区文件，优先级高于 `[watch] enabled`（默认 `true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` | 会话索引使用内置 `node:sqlite` 单后端读模型，优先级高于 `[database] base`（默认 `true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_SESSION_INDEX_WAL` | 是否为会话索引启用 SQLite WAL 模式；网络文件系统会自动关闭 WAL（默认 `true`） | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_MCP_STARTUP_TIMEOUT_MS` | MCP server 全局默认连接超时（毫秒）；优先级高于配置文件，低于 `mcp.json` 的 `startupTimeoutMs` | `1` 到 `2147483647` 的整数；非法值被忽略 |
| `KIMI_MCP_STARTUP_WAIT_MS` | 会话初始化时等待首轮 MCP 工具发现的时间上限（毫秒），超时放行但不终止仍在连接的 server；优先级高于 `[mcp] startup_wait_ms`（默认 `2000`，`0` 表示不等待） | `0` 到 `2147483647` 的整数；非法值被忽略 |
| `KIMI_MCP_TOOL_TIMEOUT_MS` | MCP server 全局默认单次工具调用超时（毫秒）；优先级高于配置文件，低于 `mcp.json` 的 `toolTimeoutMs` | `1` 到 `2147483647` 的整数；非法值被忽略 |
| `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` | stdio MCP server 单条消息的最大字节数；优先级高于 `[mcp] max_stdio_message_bytes`（默认 `33554432`，即 32 MiB） | `1` 到 `536870888` 的整数；非法值被忽略 |
| `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` | workspace 级 MCP server 首次连接失败或意外断连后，首次自动重连前的等待时间（毫秒）；优先级高于配置文件 | `1` 到 `2147483647` 的整数；非法值被忽略 |
| `KIMI_MCP_RECONNECT_MAX_DELAY_MS` | workspace 级 MCP server 自动重连退避等待的上限（毫秒）；优先级高于配置文件 | `1` 到 `2147483647` 的整数；非法值被忽略 |
| `KIMI_CODE_TRUST_WORKSPACE` | 将当前项目标记为受信任，等效于在交互式信任提示中选择 "Trust and continue"；按进程生效，不写入持久化的信任记录。该变量与 [`[workspace] require_trust`](./config-files.md#workspace-trust) 相互独立；后者为 `false` 时，假值不会重新启用信任机制 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_LOOP_MAX_STEPS_PER_TURN` | Agent 单轮最大步数，优先级高于 `config.toml` 的 `[loop_control] max_steps_per_turn`；`0` 表示无上限 | 非负整数；非法值被忽略 |
| `KIMI_LOOP_MAX_ATTEMPTS_PER_STEP` | 单步失败后的最大总尝试次数（含首次尝试），优先级高于 `config.toml` 的 `[loop_control] max_attempts_per_step` | 非负整数；非法值被忽略 |
| `KIMI_LOOP_COMPACTION_TRIGGER_RATIO` | 触发上下文自动压缩的用量比例，优先级高于 `config.toml` 的 `[loop_control] compaction_trigger_ratio` | `0.5` 到 `0.99`（含边界）的数字；非法值被忽略 |
| `KIMI_CODE_INFINITE_RETRY` | 让所有失败的 LLM 请求无限重试而不是终止任务；指数退避（32 秒封顶）并尊重 `Retry-After`，等待期间中断仍生效 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off` |
| `KIMI_CODE_TOOLS_DISABLED` | 逗号分隔的工具禁用名单，对所有 Agent 生效，匹配规则同 `[tools] disabled`（内置工具精确名、MCP 工具 `mcp__server__*` glob）；设置时整体替换 `config.toml` 的 `[tools] disabled`，不写回配置文件 | 工具名/glob 列表，如 `Agent,AgentSwarm,mcp__github__*` |
| `KIMI_TOKEN_COUNTING_STRATEGY` | 对外上报的上下文 token 计数，优先级高于 `config.toml` 的 `[token_counting] strategy` | `measured+estimated`、`measured`、`estimated`（不区分大小写）；非法值被忽略 |
| `KIMI_WEB_SEARCH_BASE_URL` | 网页搜索（`WebSearch`）服务的 API URL，优先级高于配置文件；凭据与自定义 header 不发往该端点 | 非空字符串；空白值被忽略 |
| `KIMI_WEB_SEARCH_API_KEY` | 网页搜索（`WebSearch`）服务的 API 密钥；设置后同时替换配置中的 API 密钥和 OAuth 凭据 | 非空字符串；空白值被忽略 |
| `KIMI_WEB_FETCH_BASE_URL` | 网页抓取（`FetchURL`）服务的 API URL，优先级高于配置文件；未指定端点时已登录用户走 Kimi OAuth 托管抓取，再回退本地直连；凭据不发往该端点 | 非空字符串；空白值被忽略 |
| `KIMI_WEB_FETCH_API_KEY` | 网页抓取（`FetchURL`）服务的 API 密钥；设置后同时替换配置中的 API 密钥和 OAuth 凭据 | 非空字符串；空白值被忽略 |
| `KIMI_CODE_EXPERIMENTAL_FLAG` | 在当前进程启用所有 Beta 功能（持久配置等价于 `config.toml` 中 `[experimental.cli]` 或 `[experimental.desktop]` 下的 `beta = true`；单项 `KIMI_CODE_EXPERIMENTAL_<NAME>` 优先级更高，不开启 `Experimental` 阶段功能，且桌面端忽略登录 Shell 配置中的 `KIMI_CODE_EXPERIMENTAL_*`） | `1`、`true`、`yes`、`on` |
| `KIMI_SHELL_PATH` | 指定 Windows 上使用的 Bash。未设置时，CLI 和桌面端会查找 Git Bash。如果 Git Bash 缺失、启动检查失败，或 Windows 使用自定义临时目录，桌面端会使用内置 Bash。 | `bash.exe` 的绝对路径 |
| `KIMI_MODEL_MAX_COMPLETION_TOKENS` | 单步 LLM 请求的 `max_completion_tokens` 硬上限，仅对 `kimi` 供应商生效 | 正整数；`0` 或负数禁用 clamp |
| `KIMI_MODEL_TEMPERATURE` | 每次请求的采样温度，仅对 `kimi` 供应商生效（全局生效，不依赖 `KIMI_MODEL_NAME`） | 数字，如 `0.3` |
| `KIMI_MODEL_TOP_P` | 每次请求的核采样 `top_p`，仅对 `kimi` 供应商生效（全局生效） | 数字，如 `0.95` |
| `KIMI_MODEL_THINKING_EFFORT` | 在线上强制使用指定的思考强度，绕过模型声明的 `support_efforts`；仅 `kimi` 供应商生效 | 思考强度值，如 `max` |
| `KIMI_MODEL_THINKING_KEEP` | 保留思考透传；`kimi` 以 `thinking.keep` 发送，`anthropic` 以 `clear_thinking_20251015` 编辑发送；覆盖 `[thinking] keep` | API 接受的值，如 `all`；传入关值（`false`/`0`/`no`/`off`/`none`/`null`）可禁用 |
| `KIMI_CODE_MODEL_STREAM` | 当前活跃模型的 LLM 请求是否使用流式；设为假值时改用非流式（每次请求一次性返回完整回复），全局生效（不依赖 `KIMI_MODEL_NAME`），按字段优先于 `config.toml` 的 `[model_overrides] stream`，不写回配置文件 | 真值：`1`/`true`/`yes`/`on`；假值：`0`/`false`/`no`/`off`；空白视为未设置，非法值报错 |
| `KIMI_CODE_LLM_HEADERS_TIMEOUT_MS` | `openai` / `openai-responses` / `anthropic` 协议的 LLM 请求等待响应头（首字节）的最长时间（毫秒），替代 HTTP 客户端默认的 300 秒响应头超时——长时间非流式 thinking 可调大；未设置保持默认；SDK 自身的总请求超时（默认 10 分钟）仍对单次尝试生效；`google-genai` 不支持（其 SDK 没有 dispatcher 配置项）；SOCKS 代理下不生效（请求仍走代理） | 正整数，不超过 2147483647；非法值会使请求失败 |
| `KIMI_CODE_NO_AUTO_UPDATE` | 完全禁用更新预检：不检查、不后台安装、不提示。同时兼容旧名 `KIMI_CLI_NO_AUTO_UPDATE` | 真值：`1`/`true`/`yes`/`on` |
| `KIMI_CODE_CLIPBOARD_OSC52` | 复制时同时交给终端（OSC 52），远程连接下复制不生效时可以试试。tmux 中还需设置 `set -g set-clipboard on` | `1` 表示启用 |
| `KIMI_CODE_TUI_ANIMATION_FPS` | 终端界面中进行中标题扫光的帧率 | `1` 到 `60` 的整数；非法值被忽略，并在启动时提示 |
| `KIMI_CODE_TUI_FULL_SCREEN` | 在当前进程中覆盖 `tui.toml` 的 `tui_mode` | 真值（`1`/`true`/`yes`/`on`）为 `fullscreen`，假值（`0`/`false`/`no`/`off`）为 `regular` |
| `KIMI_DISABLE_CRON` | 禁用定时任务工具（`CronCreate` 拒绝新计划，已有任务不触发） | `1` 表示禁用 |

`KIMI_CODE_INFINITE_RETRY`、`KIMI_CODE_IDENTITY_*` 和 `KIMI_CODE_BUILTIN_PRODUCT_SKILLS` 这几个变量由 `agent-core-v2` 引擎读取。

## 诊断日志

这组变量控制日志级别和文件滚动，进程启动时读取一次：

| 环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `KIMI_LOG_LEVEL` | 日志级别：`off`、`error`、`warn`、`info`、`debug` | `info` |
| `KIMI_LOG_GLOBAL_MAX_BYTES` | 全局日志文件单个最大字节数 | `6291456`（6 MB） |
| `KIMI_LOG_GLOBAL_FILES` | 全局日志文件保留份数 | `5` |
| `KIMI_LOG_SESSION_MAX_BYTES` | 会话级日志文件单个最大字节数 | `5242880`（5 MB） |
| `KIMI_LOG_SESSION_FILES` | 会话级日志文件保留份数 | `3` |

## 系统环境变量

CLI 还会读取一些标准系统变量来检测运行环境，不会修改它们：

- `HOME`：解析默认数据路径
- `VISUAL`、`EDITOR`：外部编辑器命令（`VISUAL` 优先）
- `PATH`：定位 `rg`、`fd`、`fdfind`、`git` 等依赖；在 Windows 上，Git Bash 探测会检查 `PATH` 中找到的每个 `git.exe`，包括 Scoop 等包管理器提供的 shim
- `NO_COLOR`、`FORCE_COLOR`：控制颜色输出（遵循 [no-color.org](https://no-color.org) 约定）
- `CI`：非空且非 `"0"` 时关闭主题检测，回退深色主题
- `TERM_PROGRAM`、`TERM`、`TMUX`：检测终端特性和通知支持
- `DISPLAY`、`WAYLAND_DISPLAY`、`XDG_SESSION_TYPE`：检测 Linux 图形会话（用于剪贴板和图片功能）
- `WSL_DISTRO_NAME`、`WSLENV`：检测 WSL，用于剪贴板 PowerShell 桥接
- `LOCALAPPDATA`：Windows 上探测 Git Bash 安装路径时作为 fallback 使用

## HTTP 代理

Kimi Code 会遵循标准代理环境变量，让所有出网流量（模型 API 调用、MCP 服务、网络工具、遥测、登录、更新检查）都走代理：

- `HTTP_PROXY` / `http_proxy`：用于 `http://` 请求的代理
- `HTTPS_PROXY` / `https_proxy`：用于 `https://` 请求的代理
- `ALL_PROXY` / `all_proxy`：当对应 scheme 的变量未设置时使用的兜底代理
- `NO_PROXY` / `no_proxy`：以逗号分隔的、绕过代理的主机列表

### 代理类型与优先级

同时支持 HTTP(S) 代理和 SOCKS 代理。SOCKS 代理通过 scheme 识别：`socks5://`、`socks5h://`、`socks4://` 或 `socks://`（`socks5://` 的别名），通常设在 `ALL_PROXY`。对 HTTP/HTTPS 流量，HTTP(S) 代理优先于 `ALL_PROXY`。

### 启用条件与回环地址

仅当设置了其中任一变量时才启用代理，否则直连。回环地址（`localhost`、`127.0.0.1`、`::1`）始终绕过代理，因此配置了代理后，本地服务（例如 localhost 上的 MCP 服务）仍能正常工作。你也可以把自己的内网主机加入 `NO_PROXY` 一并放行。

### MCP 子进程

以 Node 子进程运行的 stdio MCP 服务，在其 Node 版本支持 `NODE_USE_ENV_PROXY` 时（Node ≥ 22.21 或 ≥ 24.5）会自动遵循 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`；SOCKS 代理仅作用于 Kimi Code 自身的流量。

## 下一步

- [配置覆盖](./overrides.md) — 环境变量、CLI 选项、配置文件的优先级关系
- [数据路径](./data-locations.md) — `KIMI_CODE_HOME` 影响的完整目录结构
- [平台与模型](./providers.md) — 各供应商类型的完整接入示例
