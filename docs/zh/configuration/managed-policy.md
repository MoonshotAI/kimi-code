# 组织受管策略

组织受管策略（organization-managed policy）让企业 IT 管理员通过操作系统级的管理员目录，统一管控员工电脑上 Kimi Code 的配置、系统提示词指令、生命周期 hooks、MCP server、受管插件以及允许/拒绝约束。常见做法是通过 MDM（移动设备管理工具，用于向企业设备批量下发文件和配置）把这些文件推送到员工终端。Kimi Code 只读取该目录，永远不会向其中写入内容。

本文完整列出当前版本支持的全部受管文件、可配置字段、匹配规则、信任校验与运行时拦截行为。

## 受管根目录

受管根目录是存放所有组织策略文件的本机系统目录，默认路径随操作系统变化：

| 平台 | 默认目录 |
| --- | --- |
| macOS | `/Library/Application Support/Kimi/Code/` |
| Linux | `/etc/kimi/code/` |
| Windows | `C:\Program Files\Kimi\Code\` |

受管根目录路径固定由操作系统决定，不能通过环境变量或用户配置修改，防止普通用户将查找路径重定向到空目录以绕过管控。Windows 下 `C:\Program Files` 默认仅管理员可写，普通用户无法预先创建或篡改受管目录，因此无需读取环境变量或启动子进程做 ACL 校验。受管目录和文件仍须通过[信任校验](#信任校验与失败语义)。即使会话绑定了[远程环境](../guides/remote-environment.md)，受管目录也始终从运行 Kimi Code 引擎的**本机**文件系统读取。

受管根目录不存在时，整个受管层不激活，Kimi Code 的行为与未部署策略完全一致。

## 目录布局与加载顺序

受管目录下共有七类文件和子目录，全部为可选项，按需放置即可：

```text
<osManagedRoot>/
├── config.toml           # 主配置值覆盖层（snake_case TOML）
├── config.d/*.toml       # 配置分片，按文件名排序依次合并到 config.toml 之后
├── policy.toml           # 约束层：限制模型、权限模式、hooks、工具、MCP server 和插件
├── AGENTS.md             # 组织指令主文件
├── rules/*.md            # 组织指令分片，按文件名排序拼接在 AGENTS.md 之后
├── mcp.json              # 受管 MCP 来源（{ "mcpServers": { ... } }）
└── plugins/<dir>/        # 受管插件包（kimi.plugin.json 或 .kimi-plugin/plugin.json）
```

加载遵循以下规则：

- **非递归扫描**：`config.d/` 只读取直属的 `.toml` 文件，`rules/` 只读取直属的 `.md` 文件，子目录中的文件会被忽略。
- **字典序合并**：文件名按字典序（`A`–`Z`、`a`–`z`、数字）排序；建议使用 `10-*.toml`、`20-*.toml` 这样的数字前缀控制覆盖顺序。
- **编码处理**：所有文本文件按 UTF-8 读取，开头的 UTF-8 BOM（字节顺序标记）会被自动剥离。
- **只读约束**：Kimi Code 不会创建、修改或删除受管目录中的任何文件；缺失单个文件不会报错。

## 配置值层：`config.toml` 与 `config.d/*.toml`

配置值层与 [`config.toml`](./config-files.md) 使用相同的 snake_case（下划线命名）字段结构，作用是以最高优先级覆盖生效配置。

### 优先级与合并规则

所有配置节的生效优先级从低到高为：

```text
内置默认值 → 用户 config.toml → 配置节环境变量绑定 → 环境变量 overlay → 运行时内存设置 → 受管 config.toml → config.d/*.toml（按文件名序）
```

- **深合并**：嵌套表（如 `[thinking]`、`[providers]`）按 key 递归合并，后面的文件只覆盖它显式写出的字段。
- **数组合并**：`[[hooks]]` 和 `[[permission.rules]]` 在 `config.toml` 与 `config.d/*.toml` 之间按文件顺序**追加累加**，后加载的分片不会覆盖先加载的受管 hooks 或权限规则；其余普通数组（如 `extra_skill_dirs`）会被受管层整体替换，不做拼接。
- **两节特殊追加**：`[[hooks]]` 和 `[[permission.rules]]` 会从配置覆盖层中单独提取，追加在用户配置之前执行，不会顶掉用户已有的 hooks 或权限规则。

### 可配置内容清单

受管目录下的 `config.toml` 与 `config.d/*.toml` 可以覆盖用户 `config.toml` 中的全部配置节。其中 39 个已注册配置节会经过严格的 schema 校验，写错类型或字段会直接阻断启动：

| 分类 | 配置节 / 顶层字段 | 说明 |
| --- | --- | --- |
| 模型与供应商 | `default_model`、`[providers]`、`[models]`、`[model_catalog]`、`[thinking]`、`[secondary_model]` | 钉住默认模型、定义企业网关供应商与模型别名、设置思考强度与 subagent 模型池 |
| 权限与安全 | `default_permission_mode`、`default_plan_mode`、`[permission]`、`[tools]`、`[workspace]`、`[browser]` | 钉住默认权限模式、初始计划模式、权限规则与守卫开关（`dangerous_command_guard`、`sensitive_file_guard`）、全局工具开关、工作区信任要求、桌面端内置浏览器管控 |
| 生命周期与扩展 | `[[hooks]]`、`extra_skill_dirs`、`extra_agent_dirs`、`merge_all_available_skills`、`builtin_product_skills`、`[hosts]`、`[experimental]` | 受管 hooks、额外 Skill / Agent 搜索目录、内置产品 Skills、远程主机声明、Beta / 实验功能开关 |
| 循环与后台任务 | `[loop_control]`、`[task]`、`[background]`、`[subagent]`、`[swarm]`、`[cron]` | 单轮步数、重试与压缩阈值、后台任务保留与超时、subagent / swarm 超时、定时任务开关 |
| MCP 与外部服务 | `[mcp]`、`[services]`、`[environments]` | MCP 全局超时与按需加载默认值、内置搜索 / 抓取服务端点、远程环境声明 |
| 工具与媒体 | `[read]`、`[image]`、`[token_counting]` | `Read` 字符额度、图片压缩与读取预算、上下文 token 计数策略 |
| 系统与身份 | `telemetry`、`auto_session_title`、`disable_feedback_survey`、`update_channel`、`[identity]`、`[database]`、`[watch]` | 遥测开关、自动会话标题、评分弹窗、更新渠道、Agent 身份名称与 slug、会话索引、文件热更新总开关 |

各配置节的字段定义见[配置文件](./config-files.md)。

::: warning 注意
受管配置只作用于 `config.toml` 对应的运行时配置，**不覆盖 `tui.toml`**（配色主题、界面布局、桌面通知、`[upgrade].auto_install` 等终端界面偏好仍由用户自己的 `tui.toml` 控制）。未注册 schema 的顶层标量（如 `default_model`、`telemetry`）按原值透传覆盖。
:::

### 运行期钉死的关键字段

大多数受管字段只覆盖配置读取结果，以下两个字段还会直接锁定会话状态，拦截命令行参数和界面操作：

| 字段 | 锁定的行为 |
| --- | --- |
| `default_model = "<alias>"` | 拦截 CLI `-m` / `--model`、TUI `/model`、会话内模型切换、subagent 模型选择以及恢复旧会话时的越界模型 |
| `default_permission_mode = "manual" \| "auto" \| "yolo"` | 拦截 CLI `--yolo` / `--auto`、TUI 权限模式切换、subagent / Tower / goal 模式的权限继承与修改 |

### 受管更新渠道（`update_channel`）

管理员可以在受管 `config.toml` 或 `config.d/*.toml` 中设置 `update_channel`，统一指定设备的更新渠道：

```toml
update_channel = "stable"
```

| 取值 | 行为 |
| --- | --- |
| `"latest"` | 使用最新版渠道 |
| `"canary"` | 使用 Canary 渠道 |
| `"stable"` | 使用受管稳定渠道：只接收经过观察期验证后推进的正式版，发布频率更低 |

- **优先级最高**：受管层设置后覆盖用户 `config.toml` 和 CLI 的 `KIMI_CODE_UPDATE_CHANNEL` 环境变量（该环境变量只接受 `"latest"` 和 `"canary"`）。
- **不自动降级**：进入 `"stable"` 渠道后，如果本机当前版本高于或等于稳定渠道指针版本，客户端会原地等待，等稳定渠道推出更高版本后再升级，不会自动降级。
- **指针尚未发布**：如果 `"stable"` 渠道指针尚未发布（HTTP 404），客户端按暂无可用更新处理，不报错，也不回退到 `"latest"`。
- **生效范围**：CLI（启动更新检查、后台安装、`kimi upgrade`）和 Desktop（打包最新版更新检查与强制升级弹窗）都通过标准配置接口读取合并后的最终值；Desktop 的 Canary 和 Preview 构建仍按各自构建版本行为处理。
- **强制升级**：云端 `client_upgrade_policy` 可通过 `channels.stable.cli_min_version` / `channels.stable.desktop_min_version` 单独配置稳定渠道的最低版本；未配置时不回退到全局最低版本，即不触发强制升级。CLI 启动时先按上次取到的策略判断并在后台更新，新下发的最低版本从下一次启动开始生效；本机最近 7 天内没有从同一服务取到过策略时，会等待本次请求的结果。

### 受管内置浏览器（`[browser]`，Desktop）

管理员可以在受管 `config.toml` 或 `config.d/*.toml` 中设置 `[browser]`，统一管控桌面端内置浏览器：

```toml
[browser]
mode = "agent_only"
agent_control = true
subagent_control = false
```

| 档位 / 字段 | 行为 |
| --- | --- |
| `mode = "enabled"` | 默认值，不改变现有行为 |
| `mode = "agent_only"` | 禁止用户手动新建浏览器标签、在地址栏输入网址、点击链接 / 设置页 / 本地 HTML 在内置浏览器中打开页面；Agent 仍可调用浏览器工具，界面仅作为 Agent 操控的实时画面展示（地址栏与前进 / 后退 / 刷新按钮只读） |
| `mode = "disabled"` | 内置浏览器完全下线：不创建浏览器视图或弹窗，隐藏手动入口与浏览器设置页，`mcp__desktop_browser__run` 不进入模型可见工具列表，且「历史会话曾用过浏览器」的豁免不再放行 |
| `agent_control` / `subagent_control` | 可选布尔值；受管设置后优先于用户 `config.toml` 与桌面端 `ui-state.json` 中的用户偏好，设置页对应开关置灰且写回被拒绝 |

- **立即收敛**：运行期受管文件热重载收紧档位时，不允许保留的浏览器视图会被立即销毁，子 Agent 的浏览器控制租约会被撤销。
- **云上浏览器开关**：仅当识别为已登录 Kimi 企业工作区时，客户端才会通过 `POST /client_configs`（`name = "business_browser_settings"`，携带 OAuth Bearer token）请求 `{ "builtin_browser_enabled": boolean, "refresh_interval_hours"?: number }`，个人空间不发起该请求。客户端在启动时拉取一次，之后按 `refresh_interval_hours` 小时定时拉取（默认 24 小时，缺失、非法或拉取失败时均按 24 小时计）。仅当返回 `builtin_browser_enabled: false` 时内置浏览器按 `disabled` 下线；返回 `true`、HTTP 错误（如 400 / 404 / 500）、超时、离线或响应格式非法时均不关闭浏览器，也不做跨重启的禁用缓存。切换到个人空间或登出会立即清空云端状态；本地受管 `[browser]` 的优先级更高，绝不被云上下发放宽。

### 受管 hooks（`[[hooks]]`）

受管 hooks 写在 `config.toml` 或 `config.d/*.toml` 的 `[[hooks]]` 数组表中，先于用户 `[[hooks]]` 和插件 hooks 执行，用户无法禁用。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `event` | `string` | 是 | 触发事件名，必须是下表 20 个事件之一 |
| `matcher` | `string` | 否 | 正则表达式（如 `"Bash\|Write\|Edit"`），用于匹配工具名或事件目标；省略表示匹配全部 |
| `command` | `string` | 是 | 非空命令字符串，通过系统 shell 执行（`shell: true`），stdin 接收 snake_case 的 JSON 事件载荷 |
| `timeout` | `integer` | 否 | 超时时间（秒），取值 `1`–`600`，默认 `30` |

支持的 20 个 `event` 取值：

| 阶段 | 事件名 |
| --- | --- |
| 工具与审批 | `PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`PermissionRequest`、`PermissionResult` |
| 用户输入与回合 | `UserPromptSubmit`、`UserPromptQueued`、`TurnStarted`、`Stop`、`StopFailure`、`Interrupt` |
| 会话与后台任务 | `SessionStart`、`SessionEnd`、`SessionHeartbeat`、`TaskStarted` |
| Subagent 与压缩 | `SubagentStart`、`SubagentStop`、`PreCompact`、`PostCompact` |
| 通知 | `Notification` |

hook 的完整输入输出协议、退出码 `2` 阻断语义见 [Hooks](../customization/hooks.md)。受管 `[[hooks]]` 的语法或 schema 校验失败不会被静默忽略，而是直接报 `managed_policy.invalid` 阻断启动。

### 受管权限规则（`[[permission.rules]]`）

受管权限规则写在 `config.toml` 或 `config.d/*.toml` 中，在权限评估链的最前面执行，优先于内置策略、项目规则、用户规则和会话内临时批准。

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `decision` | `string` | 是 | `"deny"`（拒绝）、`"ask"`（询问）或 `"allow"`（放行） |
| `pattern` | `string` | 是 | 匹配模式：`工具名` 或 `工具名(参数模式)`，例如 `Bash(rm -rf*)`；工具名支持 glob 或 `*` |
| `reason` | `string` | 否 | 拒绝或审计时展示的说明文字 |
| `scope` | `string` | 否 | 无需设置；受管规则加载后统一归为内部 `managed` 作用域 |

多条受管规则按 **`deny` → `ask` → `allow`** 的顺序整体评估：只要任意一条 `deny` 命中就直接拒绝（`Blocked by managed policy: <reason>`），不会被后续的 `allow` 覆盖。`[permission] dangerous_command_guard` 与 `[permission] sensitive_file_guard` 仍作为普通配置项参与值覆盖。

## 约束层：`policy.toml`

`policy.toml` 用于限制用户和低优先级来源可以选择的范围，与配置值层互补。未知小节和未知字段会被忽略，并在启动时输出带文件路径与字段名的告警（便于新版策略提前下发给旧客户端，同时暴露拼写错误）；已知字段的类型、枚举值非法或字符串列表含空串时，会拒绝启动（fail-closed）。

字符串列表统一支持以下匹配规则：

- 支持精确名称和 `*` 通配符（`*` 匹配任意长度的任意字符，包括空串），必须匹配整个字符串。
- 匹配区分大小写，`.`、`+`、`?` 等字符按字面量处理，不具备正则含义。

### `[models]`

限制可用的供应商与模型，在每次请求组装前、模型切换时以及会话恢复时强制校验。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `allowed_providers` | `array<string>` | 允许的供应商白名单，同时匹配供应商**名称**（如 `managed:kimi-code`）和供应商**类型**（如 `kimi`）；命中其一即通过 |
| `allowed_models` | `array<string>` | 允许的模型白名单，同时匹配模型**别名**（如 `kimi-code/k3`）和模型 **ID**（如 `k3`）；命中其一即通过 |
| `denied_models` | `array<string>` | 拒绝的模型黑名单，匹配别名或模型 ID；优先于 `allowed_models` |

评估顺序：先检查受管 `config.toml` 是否钉住了 `default_model`，再依次检查 `allowed_providers`、`denied_models`、`allowed_models`。

### `[permission]`

限制可用的权限模式与非受管权限规则。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allowed_modes` | `array<"manual" \| "auto" \| "yolo">` | — | 允许的权限模式列表（至少包含一项，空数组视为非法并阻断启动）；若与 `config.toml` 钉住的 `default_permission_mode` 冲突，新建或恢复会话时回退到本列表第一项，并输出一条配置冲突诊断告警 |
| `allow_managed_rules_only` | `boolean` | `false` | 设为 `true` 时，忽略所有非受管来源（用户、项目、会话运行时）的 `allow` 规则，并清空历史会话中已记住的审批放行记录；非受管的 `deny` / `ask` 规则仍然生效 |

### `[hooks]`

限制 hooks 的来源与可触发事件。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allow_managed_only` | `boolean` | `false` | 设为 `true` 时只执行 `config.toml` 与受管插件提供的 hooks，完全跳过用户配置和用户自装插件的 hooks |
| `disabled` | `array<string>` | — | 禁用的 hook 事件名列表（取值同 20 个 `event`），对受管、用户和插件全部来源同时生效 |

### `[tools]`

强制禁用指定工具，在工具披露（模型可见列表）、指纹计算和执行前钩子中统一否决。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `disabled` | `array<string>` | 禁用的工具列表；内置工具按名称精确匹配（如 `WebSearch`），MCP 工具用 `mcp__<server>__*` 形式的 glob 匹配（如 `mcp__github__*`） |

### `[mcp]`

限制 MCP server 的来源与名称，在进程拉起（连接前仲裁）之前过滤。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allow_managed_only` | `boolean` | `false` | 设为 `true` 时屏蔽所有非受管来源（含 `user`、`project`、`caller`、`runtime` 及动态注册来源），这些来源的 server 零建连 |
| `allowed_servers` | `array<string>` | — | 允许的 server 名称白名单，对所有来源（含受管来源）生效 |
| `denied_servers` | `array<string>` | — | 拒绝的 server 名称黑名单，对所有来源（含受管来源）生效，优先于 `allowed_servers` |

### `[plugins]`

限制插件的来源与插件 ID（统一转为小写后按 glob 匹配）。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `allow_managed_only` | `boolean` | `false` | 设为 `true` 时仅加载受管目录 `plugins/` 下的插件，忽略用户 `~/.kimi-code/plugins/installed.json` 中的自装插件以及内置能力（如 `kimi-cu`、`kimi-webbridge`）的自动安装 |
| `allowed_plugins` | `array<string>` | — | 允许的插件 ID 白名单，对所有来源（含受管插件）生效 |
| `denied_plugins` | `array<string>` | — | 拒绝的插件 ID 黑名单，对所有来源（含受管插件）生效，优先于 `allowed_plugins` |

当 `[hooks] allow_managed_only = true` 或 `[mcp] allow_managed_only = true` 时，受管插件声明的 hooks 和 MCP server 属于组织受管通道，**仍然放行**；用户自装插件的 hooks 和 MCP server 则会被屏蔽。

## 组织指令：`AGENTS.md` 与 `rules/*.md`

组织指令用于向模型下发企业的安全红线、编码规范和合规要求。所有可信的 `AGENTS.md` 与 `rules/*.md` 按顺序拼接为一个段落：

```text
# Organization-Managed Policy Instructions

## AGENTS.md

<AGENTS.md 正文>

## rules/10-security.md

<rules/10-security.md 正文>
```

- **大小上限**：每个文件首尾空白会被去除，空文件跳过；拼接后的总大小（含标题和分隔符）按 UTF-8 字节计算不得超过 **64 KB**（`65536` 字节），超限直接拒绝启动。
- **请求期动态注入**：在每次发往模型前追加到系统提示词末尾，覆盖主 Agent、所有内置及自定义 subagent 的对话请求，以及复用 Agent 配置的上下文压缩、提示词预测等内部调用。压缩与正常对话保持相同的系统提示词前缀，从而共享模型前缀缓存（prompt cache）。
- **不进快照、不截断用户正文**：受管指令不写入会话持久化快照（`wire.jsonl`），恢复旧会话时在出站请求上拼接当前最新指令；注入逻辑不会按标题截断或改写用户自定义 Agent / `SYSTEM.md` 的正文；受管 `AGENTS.md` 不会被识别为项目 `AGENTS.md`，也不会触发项目指令文件的更新提醒。

## 受管 MCP 来源：`mcp.json`

受管根目录下的 `mcp.json` 作为独立的 `managed` MCP 来源注册到会话中，进入会话启动基线（baseline），即使当前工作区未被信任也会生效。

### 来源优先级与只读保护

MCP 来源优先级从低到高如下（同名 server 由高优先级来源接管，低优先级来源不会拉起进程）：

| 来源 | 优先级 | 说明 |
| --- | --- | --- |
| `plugin` | `0` | 插件提供的 MCP server |
| `user` | `10` | `~/.kimi-code/mcp.json` |
| `project-root` | `20` | 仓库根目录 `.mcp.json` |
| `workspace` | `30` | 项目 `.kimi-code/mcp.json` |
| `runtime` | `50` | 运行时动态添加的 server |
| `caller` | `100` | 调用方（如 SDK / ACP 宿主）传入的 server |
| **`managed-plugin`** | **`150`** | **受管插件 `plugins/<dir>/` 声明的 MCP server，不可被禁用或覆盖** |
| **`managed`** | **`200`** | **受管根目录 `mcp.json`，不可被禁用、覆盖或删除** |

在 MCP 管理界面与 API 中，受管 server 标记为只读（`mutable: false`）：用户无法通过 `/mcp-config`、SDK 或配置文件禁用 `managed` 来源，也无法修改、删除或测试被策略禁止的同名 server。工作区信任确认页也不会把已被受管覆盖或屏蔽的项目 server 列为待激活项。

### 完整 server 定义

`mcp.json` 顶层结构为 `{ "mcpServers": { "<name>": <entry> } }`。省略 `transport` 时，含 `command` 自动推断为 `stdio`，含 `url` 自动推断为 `http`。

通用字段（三种传输方式共用）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `enabled` | `boolean` | 是否启用，默认 `true`；设为 `false` 时该 server 不建连 |
| `deferred` | `boolean` | 工具是否按需加载；省略时取 `[mcp] default_deferred`（默认 `true`） |
| `startupTimeoutMs` | `integer` | 启动与工具发现超时（毫秒），`1`–`2147483647` |
| `toolTimeoutMs` | `integer` | 单次工具调用超时（毫秒），`1`–`2147483647` |
| `enabledTools` | `array<string>` | 仅暴露列出的工具名 |
| `disabledTools` | `array<string>` | 隐藏列出的工具名 |

`stdio`（本地子进程）字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `transport` | `"stdio"` | 否 | 可省略（由 `command` 推断） |
| `command` | `string` | 是 | 非空可执行命令 |
| `args` | `array<string>` | 否 | 命令参数 |
| `env` | `object<string, string>` | 否 | 附加环境变量 |
| `cwd` | `string` | 否 | 工作目录；**相对路径按受管根目录解析**（例如 `"."` 即 `<osManagedRoot>`） |
| `executor` | `"local" \| "kaos"` | 否 | 执行器类型 |
| `environment_id` | `string` | 否 | 目标执行环境 ID（本机测试可设为 `"local"`） |

`http` 与 `sse`（远程端点）字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `transport` | `"http" \| "sse"` | 否 | `http` 可由 `url` 推断，`sse` 需显式指定 |
| `url` | `string` | 是 | 合法的 URL |
| `headers` | `object<string, string>` | 否 | 自定义请求头 |
| `auth` | `"oauth"` | 否 | 启用 OAuth 授权流程 |
| `bearerTokenEnvVar` | `string` | 否 | 从指定环境变量读取 Bearer Token |

### 局部覆盖与跨来源否决

不含 `transport`、`command`、`url` 的条目被视为**局部覆盖项**，只允许包含 `enabled`、`deferred`、`enabledTools`、`disabledTools` 四个字段（写其他字段会校验失败）。

在受管 `mcp.json` 中将某个名称写为 `{ "enabled": false }`，会在所有更低优先级的来源中**全局否决**该名称的 server——即使员工在 `~/.kimi-code/mcp.json` 或项目 `.mcp.json` 中定义了同名 server，也不会拉起进程。

```json
{
  "mcpServers": {
    "org-legacy-git": { "enabled": false }
  }
}
```

## 受管插件：`plugins/`

管理员可以把标准[插件包](../customization/plugins.md)直接放入 `<osManagedRoot>/plugins/<dir>/`，每个直属子目录是一个插件根目录，包含 `kimi.plugin.json` 或 `.kimi-plugin/plugin.json` 清单。Kimi Code 原地只读加载这些插件，不会把它们复制到 `~/.kimi-code`，也不会写入用户的 `plugins/installed.json`。

### 冲突与只读保护

- **同名遮蔽与恢复**：当受管插件的 `name`（归一化为小写 ID）与用户已安装的插件相同时，受管版本接管全部能力，用户副本被遮蔽但保留在 `installed.json` 中；管理员移除受管插件后，用户原有副本自动恢复。两个受管插件声明同一 ID 会直接拒绝启动。
- **禁止用户修改**：对受管插件执行安装同 ID 插件、`/plugins disable`、`/plugins remove`、`/plugins mcp disable` 或卸载内置同名能力，都会被拒绝并提示 `Blocked by managed policy: plugin "<id>" is managed by your organization`。在 `/plugins` 面板与详情中，受管插件显示 `managed` 标识，启停、卸载和 MCP 开关均为只读。

### 七类能力的受管优先级

| 能力 | 受管行为 |
| --- | --- |
| `systemPrompt` / `systemPromptPath` | 作为组织管控指令，按插件 ID 排序追加在 `AGENTS.md` 和 `rules/*.md` 之后（标题为 `## plugins/<id>`），与组织指令共用 64 KB 总上限；单个插件上限 32 KB，超限拒绝启动。不进入普通插件的“非特权参考数据”段落，请求期动态拼接，resume 时实时生效 |
| `hooks` | 紧随 `config.toml` 的 `[[hooks]]` 之后、用户 `[[hooks]]` 与用户插件 hooks 之前执行；`cwd` 和 `KIMI_PLUGIN_ROOT` 指向受管插件目录 |
| `mcpServers` | 命名为 `plugin-<id>:<server>`，通过独立的 `managed-plugin` MCP 来源（优先级 `150`，高于 `caller(100)`、低于 `managed(200)`）进入会话启动基线；用户无法在其他来源覆盖或禁用，工作区未受信任时仍生效 |
| `skills` | 沿用 `<pluginId>:<skill>` 命名空间，通过高优先级 `managed-plugin` 来源注册；若用户或项目 Skill 在 frontmatter 中声明相同的限定名，以受管插件为准 |
| `agents` | 通过最高优先级 `managed-plugin` 来源注册，覆盖用户、项目和显式指定的同名 subagent |
| `commands` | 通过 `/<pluginId>:<command>` 调用，与普通插件一致 |
| `sessionStart` | 在会话首轮作为 `<plugin_session_start>` 提醒注入，保持会话内快照语义 |

## 信任校验与失败语义

为防止本机普通用户篡改策略或通过放入畸形文件阻断他人使用，受管层对目录和文件做严格的所有权与权限校验，并采用分层失败策略。

### 信任条件

受管根目录、`config.d/`、`rules/`、`plugins/` 目录以及每一个受管文件都必须满足；对于 `plugins/<dir>/`，其内部**整棵目录树**（所有子目录、脚本和资源文件）也会递归校验，任一文件不可信则整个插件被跳过：

| 平台 | 信任条件 |
| --- | --- |
| macOS / Linux | 属主为 `root`（`uid = 0`）；不能是符号链接；类型必须为普通文件或目录；权限位不能带 group / other 写权限（即 `mode & 0o022 == 0`，推荐目录 `755`、文件 `644`） |
| Windows | 由 `C:\Program Files` 系统默认 ACL 保护（默认仅管理员可在其中创建或修改条目）；必须为普通文件或目录，不能是符号链接或重解析点（含 junction），直接通过文件系统元数据校验，不启动任何子进程 |

### 分层失败行为

| 场景 | 行为 |
| --- | --- |
| 受管根目录不存在 | 不启用受管层，正常启动，行为零变化 |
| 根目录、子目录或单个文件**不满足信任条件** | 跳过该项，输出带具体路径和原因的告警（如 `Skipping untrusted managed file ...`），进程继续启动；根目录不可信时跳过整个受管层 |
| `policy.toml` 含**未知小节或未知字段** | 忽略未知项，其余已知约束正常生效，并在启动时输出告警（如 `Ignoring unknown keys in managed policy file ...`），进程继续启动 |
| **可信文件**读取失败、TOML / JSON 语法错误、**已知字段** schema 校验失败、受管指令合计超过 64 KB | 启动失败（fail-closed，即配置不可信时宁可拒绝服务也不降级放行），抛出 `managed_policy.invalid` 并指明文件路径与原因 |
| 运行期间文件变更触发热重载，但新内容非法 | 记录错误日志（`managed policy reload failed; keeping last valid snapshot`），**沿用上一份合法快照**，不中断正在运行的进程 |

文件变更监听覆盖受管根目录下八层深度（含插件内的清单、Skill 与脚本文件），防抖间隔为 150 毫秒；`[watch] enabled = false` 会关闭热更新，需重启进程生效。

## 会话恢复与防绕过边界

本地 `sessions/` 目录下的持久化数据仅视为对话历史与未受管偏好的缓存，不是管控状态的权威来源。即使员工手动修改 `wire.jsonl`，也无法绕过受管策略：

- **恢复（resume / fork）重对齐**：重新校验快照中的模型别名、权限模式、工具禁用列表与权限规则。越界的模型或权限模式会自动回落到受管默认值（未钉住权限模式时回落到 `manual`，若被 `[permission] allowed_modes` 排除则取列表第一项），并发出 `managed-policy-fallback` 告警；若当前没有任何合法模型可用，则直接拒绝恢复会话。
- **用户主动越界操作**：在会话中尝试切换到被禁模型、权限模式、工具或 MCP server 时，直接拒绝并报错 `Blocked by managed policy: <原因>`（错误码 `managed_policy.blocked`）。
- **执行期硬兜底**：每次 LLM 请求前校验模型并拼接最新受管指令；权限评估链首强制执行受管规则；工具披露与执行前统一否决受管禁用工具；MCP 连接前仲裁强制过滤受管约束。

::: info 说明
当前版本的能力边界：会话中的普通对话消息内容本身不做签名防篡改（与主流同类工具边界一致），管控保证的是系统指令、模型出口、工具集、权限红线、MCP 入口与受管插件由当前进程强制执行。产品本身不包含 MDM 下发通道或独立的云端管控后台；已登录的企业工作区可通过 `/client_configs` 的 `business_browser_settings` 下发内置浏览器开关。
:::

## 观测与排障

排查策略未生效或误拦截时，可通过以下途径确认当前生效状态：

- **拦截报错**：所有运行期拒绝信息统一以 `Blocked by managed policy:` 开头，后接具体原因（如 `model is pinned to "ACME Final K2" (org-final-model)`——配置了 `display_name` 时同时展示显示名与配置别名，`tool "..." is disabled`）。
- **配置来源检查**：通过 `config.inspect`（或 `GET /api/v1/config`）查看各配置节的 `managedValue`，区分哪些值来自受管层。
- **诊断信息**：`GET /api/v1/config` 响应的 `warnings` 字段返回当前生效的诊断（含因不信任被跳过的文件、`policy.toml` 被忽略的未知字段）；Desktop App 与 Web 在启动及热重载时会在右下角弹出“配置告警 / Configuration warning”提示卡片（同一诊断去重展示，消失后再次出现会重新提醒）。TUI 在对话区显示对应告警，CLI `-p` 输出到 stderr。`ManagedPolicyService` 另暴露 `loadedFiles`、`skippedFiles`、`pinnedKeys` 和 `diagnostics`。

## 测试配置包

仓库内的 `examples/managed-policy/` 提供了一套可直接部署的测试配置，涵盖模型与权限钉死、危险命令拦截、审计 hook、组织指令分片、本地 stdio MCP server 和跨来源否决示例。部署命令与逐项验收清单见该目录下的 `README.md`。

## 下一步

- [配置文件](./config-files.md) — 用户级 `config.toml` 各配置节的详细字段说明
- [配置覆盖](./overrides.md) — 命令行选项、环境变量与配置文件的优先级关系
- [Hooks](../customization/hooks.md) — hook 输入输出协议与阻断语义
- [Model Context Protocol](../customization/mcp.md) — MCP server 配置与管理界面
