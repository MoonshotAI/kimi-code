# Model Context Protocol

[Model Context Protocol（MCP）](https://modelcontextprotocol.io/) 是一个开放协议，让模型可以安全地调用外部工具，例如读取 GitHub issues、查询数据库或操作本地文件。Kimi Code CLI 作为 MCP client 连接这些 server，把外部工具与内置工具一起交给 Agent 使用。

接入一个 MCP server 只需选择连接方式并写入 `mcp.json`，或在 TUI 中运行 `/mcp-config` 交互式添加。工具默认按需加载以节省上下文；会话启动最多等待首轮工具发现 2 秒，慢启动的 server 会在后台继续连接。

## 接入方式

按 server 的部署形态选择连接方式，新接入优先用 HTTP 或 stdio：

- **stdio**：CLI 以子进程启动 server，通过标准输入输出通信，适合本地命令行工具。默认在本机运行，设置 [`environment_id`](#在远程环境中运行-stdio-server) 可改到 [远程环境](../guides/remote-environment.md) 中启动。
- **HTTP**：CLI 连接已运行的 HTTP 端点，适合远程服务或常驻进程。
- **SSE**：连接旧式 HTTP+SSE 端点。仅当服务仍只提供 SSE 时，才显式设置 `transport: "sse"`。

## 配置

配置分用户级和项目级两层，同名 server 以项目级为准：

- **用户级**：`~/.kimi-code/mcp.json`，跨项目共享；设置 `KIMI_CODE_HOME` 时位于 `$KIMI_CODE_HOME/mcp.json`。
- **项目级**：仓库根目录下的 `.kimi-code/mcp.json`，只对当前仓库生效。在仓库子目录启动时同样读取根目录配置，每个 worktree 读取各自的文件。

在 TUI 中运行 `/mcp-config` 可交互式增删改 server，运行 `/mcp` 查看连接状态。合并与生效规则如下：

- **局部覆盖**：项目级条目若未写 `command`、`url`、`transport` 等连接字段，只能设置 `enabled`、`deferred`、`enabledTools`、`disabledTools`，用于复用用户级同名 server 的连接配置并按项目调整；例如写入 `{ "enabled": false }` 可在当前项目禁用该 server。局部条目一旦带 `env`、`headers` 等凭证字段也会报错。
- **连接共享**：被禁用或被高优先级同名条目覆盖的 server 不会启动进程或连接。同一项目下的多个会话共享底层 MCP 连接，最后一个使用该连接的会话退出时才关闭。
- **运行时增删改**：在 `/mcp-config`、`/plugins` 中操作或安装新 plugin，以及默认开启文件监听时直接编辑 `mcp.json`，都会在当前会话自动生效。新增或启用的 server 立即连接，并通过工具变更提醒披露（支持动态加载的模型可经 `select_tools` 加载调用）；禁用或删除的 server 立即断开并注销其工具，`/mcp` 分别显示 `disabled` 或 `removed`，残留调用在到达 server 前被拦截。当前会话已冻结的顶层工具列表保持不变；不支持动态加载的模型只收到文字提醒，直接调用基线外的新工具仍需新开会话。关闭文件监听（`[watch] enabled = false` 或 `KIMI_CODE_WATCH=false`）时，外部直接改 `mcp.json` 仍需 `/reload`。

`mcp.json` 示例：

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    },
    "linear": {
      "url": "https://mcp.linear.app/mcp"
    },
    "legacy-events": {
      "transport": "sse",
      "url": "https://mcp.example.com/sse"
    }
  }
}
```

含 `command` 的为 stdio server；含 `url` 且未写 `transport` 的为 HTTP server；SSE server 需显式设置 `transport: "sse"`。

可选字段：

| 字段 | 类型 | 适用方式 | 说明 |
| --- | --- | --- | --- |
| `env` | `Record<string, string>` | stdio | 注入子进程的环境变量 |
| `environment_id` | `string` | stdio | 启动该 server 的 [远程环境](../guides/remote-environment.md) id，默认 `local` |
| `cwd` | `string` | stdio | 子进程工作目录 |
| `headers` | `Record<string, string>` | HTTP、SSE | 附加到每次请求的静态请求头 |
| `bearerTokenEnvVar` | `string` | HTTP、SSE | 存放 bearer token 的环境变量名 |
| `enabled` | `boolean` | 全部 | 设为 `false` 禁用该 server |
| `deferred` | `boolean` | 全部 | 设为 `false` 让工具直接进入顶层列表；缺省取全局 `default_deferred`，默认按需加载，见 [按需加载工具](#按需加载工具) |
| `startupTimeoutMs` | `number` | 全部 | 连接超时，范围 `1` 到 `2147483647` 毫秒，默认 `30000` |
| `toolTimeoutMs` | `number` | 全部 | 单次工具调用超时，范围 `1` 到 `2147483647` 毫秒 |
| `trustReadOnlyHint` | `boolean` | 全部 | [工具审批复核](../configuration/config-files.md#auto-review)时信任该 server 的只读声明，默认 `false` |
| `enabledTools` | `string[]` | 全部 | 工具白名单 |
| `disabledTools` | `string[]` | 全部 | 工具黑名单 |

Plugins 也可以在 manifest 中声明 MCP servers，默认启用，详见 [Plugins](./plugins.md#plugin-中的-mcp-servers)。

::: warning 注意
项目级 `.kimi-code/mcp.json` 中的 stdio 条目会在会话启动时执行命令，只在你信任的仓库里启用。
:::

### 信任工具的只读声明

如果你信任某个 server 对工具的分类，可以在 `~/.kimi-code/mcp.json` 的对应条目中设置 `"trustReadOnlyHint": true`。只有当 server 也为工具声明了 `annotations.readOnlyHint: true`，且调用未命中显式权限规则时，Kimi Code 才会跳过模型复核。此设置不改变 "Always Ask" 模式的行为。

只有用户级或组织受管的完整 server 配置可以启用此设置。项目或插件即使使用同一个 server 名称，也不能自行获得信任。启用前请核对工具的所有参数，例如截图工具收到文件名后可能会写入本地文件。

### 认证与 OAuth 授权

静态凭证用 `headers` 或 `bearerTokenEnvVar` 传入；需要 OAuth 时，运行 `/mcp-config login <server-name>` 完成浏览器授权。

Agent 调用 MCP 授权工具并获准执行后，仍需在服务商网页确认授权：桌面端会打开系统浏览器，网页端点击聊天卡片上的「打开授权页」。浏览器未打开或被误关时，再次点击该按钮即可继续，无需重发消息。

## 工作区信任

项目级 `mcp.json` 可以执行本地命令，因此只在受信任的工作区启用：

- **交互式会话**：发现未信任工作区的 MCP server 时，终端会列出传输方式和启动目标。核对命令、参数或远程 URL 后选择 `Trust and continue` 启用；选择 `Exit` 则退出且不启用。
- **无头运行**：CI 中的 `kimi -p` 等场景无法弹窗确认，未信任工作区的项目级 server 默认禁用。可将 [`KIMI_CODE_TRUST_WORKSPACE`](../configuration/env-vars.md#运行时开关) 设为 `1` 信任当前进程，或在 `config.toml` 中设置 [`[workspace] require_trust = false`](../configuration/config-files.md#workspace-trust) 全局关闭检查；后者仅在所有工作区均可信时使用。

## 连接、超时与重连

慢启动和临时断连不会阻塞对话：首轮工具发现有等待上限，断连后自动重试。运行参数可在 `config.toml` 或环境变量中统一调整：

| 行为 | `[mcp]` 字段 / 环境变量 | 默认值 |
| --- | --- | --- |
| 首轮发现等待上限 | `startup_wait_ms` / `KIMI_MCP_STARTUP_WAIT_MS` | `2000` 毫秒，`0` 表示不等待 |
| 连接超时 | `startup_timeout_ms` / `KIMI_MCP_STARTUP_TIMEOUT_MS` | `30000` 毫秒 |
| 单次调用超时 | `tool_timeout_ms` / `KIMI_MCP_TOOL_TIMEOUT_MS` | 按 server 的 `toolTimeoutMs` 设置 |
| stdio 单条消息大小上限 | `max_stdio_message_bytes` / `KIMI_MCP_MAX_STDIO_MESSAGE_BYTES` | `33554432` 字节（32 MiB） |
| 重连首次等待 | `reconnect_initial_delay_ms` / `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` | `5000` 毫秒 |
| 重连等待上限 | `reconnect_max_delay_ms` / `KIMI_MCP_RECONNECT_MAX_DELAY_MS` | `300000` 毫秒 |

超时优先级为 server 字段 > 环境变量 > `config.toml` > 内置默认，详见 [配置文件](../configuration/config-files.md#mcp)。

**stdio 消息大小上限**：stdio server 写入 stdout（向宿主返回响应的通道）的每条按换行分隔的消息默认上限为 32 MiB，防止宿主内存无限增长。超过上限的消息或无换行的持续输出会报错、关闭连接并终止该 server；若在启动阶段超限，server 直接标记为 `failed` 且不重试。若 server 确实需要返回更大的结果，可调大 `max_stdio_message_bytes` 后重连该 server，或让 server 改用资源链接或分页返回。

**启动等待**：到达等待上限后，会话以当时已就绪的工具冻结本会话的工具基线并开始对话；未连上的 server 继续在后台启动，直到各自的 `startupTimeoutMs` 才判定超时。慢 server 连上后会通过提醒告知模型：支持动态加载的模型可在后续步骤按需加载调用；不支持动态加载的模型在当前会话的顶层列表中不会包含这些工具，如需在首个请求就使用，请调大 `[mcp] startup_wait_ms`。

**自动重连**：HTTP/SSE 启动失败或连接意外中断时按指数退避重连，每次尝试后等待时间翻倍，直到达到上限；连接保持 60 秒以上再中断，等待时间才从首次等待重新算起，连上后很快又断开会继续翻倍。在 macOS 和 Linux 上，断开的 stdio server 进程及其同一进程组里的子进程会先被结束，再拉起新进程。stdio 首次启动失败保持 `failed`，因为每次重试都会拉起新子进程，需排除故障后在 `/mcp` 手动重连。命令不存在、配置非法、静态凭据被拒等永久性失败不会自动重试。

如果 MCP server 返回的工具结果未通过格式校验，Kimi Code CLI 会报告调用失败，不会因此自动重试。工具可能已经完成了写入。再次发起同一操作前，请先到目标系统确认结果。

如果调用前连接已断开，Kimi Code CLI 会尝试重连后发送请求。如果调用过程中断连或超时，未收到结果，CLI 不会自动重发。模型会收到提示，得知执行结果未知，工具可能已经运行，再次调用可能导致重复写入。模型仍可决定再次调用工具。

## 在远程环境中运行 stdio server

stdio server 默认在本机运行，即使会话绑定了远程环境也是如此。在 server 条目上设置 `environment_id`，可让该 server 在指定的 [远程环境](../guides/remote-environment.md) 中启动，进程、工作目录和文件访问都发生在目标机器上。

先在 `config.toml` 中声明环境：

```toml
[environments.dev-box]
type = "ssh"
host = "dev-box"
defaultCwd = "/srv/work"
```

再在 `mcp.json` 中引用该环境 id：

```json
{
  "mcpServers": {
    "remote-fs": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/srv/data"],
      "environment_id": "dev-box"
    }
  }
}
```

`environment_id` 默认 `local`，不跟随会话自身的环境绑定，未设置该字段的 server 仍在本机运行。环境尚未连接时，会在 server 启动时按需建立连接。环境声明方式见 [声明 Docker 与自定义命令环境](../guides/remote-environment.md#声明-docker-与自定义命令环境)。

### 远程 stdio server 的环境变量

远程 server 的 `PATH`、`HOME` 等基础变量来自目标环境，本机路径不会泄漏到远程进程。CLI 只把 `env` 中的键值按字面量发送，其余变量由目标环境解析：

```json
{
  "mcpServers": {
    "remote-db": {
      "command": "db-mcp-server",
      "environment_id": "dev-box",
      "env": { "LOG_LEVEL": "debug" }
    }
  }
}
```

## 按需加载工具

为节省上下文，所有 MCP server 的工具默认按需加载：模型先看到工具名称，需要时通过内置的 `select_tools` 加载完整定义。

- **生效条件**：当前模型需声明 `dynamically_loaded_tools` 能力。官方模型自动声明；其他模型需在 `config.toml` 的 `capabilities` 中追加，见 [配置文件](../configuration/config-files.md#models)。
- **工具披露**：支持动态加载的模型先收到初始工具名提醒，会话启动后才连上的 server 以及后续增删的工具通过增量公告下发；同名重复声明优先保留顶层列表。
- **基线冻结**：不支持动态加载的模型在首轮发现结束时冻结顶层工具列表，基线内的 MCP 工具全部按普通声明发送。冻结后新发现的工具，无论是超过 `startup_wait_ms` 才连上的 server 还是已连接 server 发出的 `tools/list_changed` 通知，都仅以提醒告知而不加入顶层列表，以保持提示词缓存前缀稳定。在这类模型上直接调用这些工具，需新开会话或调大 `[mcp] startup_wait_ms`。

### 调整加载方式

需要工具常驻顶层列表时，可按 server 或全局关闭按需加载：

- **单个 server**：在 `mcp.json` 中设 `"deferred": false`。
- **全局默认**：在 `config.toml` 的 `[mcp]` 下设 `default_deferred = false`，见 [配置文件](../configuration/config-files.md#mcp)。

server 字段始终优先于全局默认，OAuth 完成前暴露的认证工具也遵循该字段。配置在 server 连接时固化，修改后需重连该 server 或重启进程才会生效。

```json
{
  "mcpServers": {
    "github": {
      "url": "https://mcp.example.com/mcp",
      "deferred": false
    }
  }
}
```

### 工具 schema 更新

同名按需加载工具的定义更新时，会话会公告移除旧版本并加入新版本。模型必须重新调用 `select_tools` 加载当前定义后才能调用该工具，否则调用会被拒绝并提示重新选择；供应商按“旧声明 → 卸载 → 新声明”的顺序发送请求，避免重复声明报错。常驻顶层的同名工具在当前会话中固定使用原定义，不触发重新加载。

## 工具命名与权限

MCP 工具按 `mcp__<server>__<tool>` 命名，例如 `mcp__github__create_issue`。权限规则按工具名匹配，支持 `*` 和 `**` 通配，例如 `mcp__github__*` 命中该 server 下所有工具；工具参数不参与匹配。

未命中权限规则的调用会弹出审批请求；选择 "Approve for this session" 后，本次会话内的后续同类调用自动放行。也可以在 `config.toml` 的 `[[permission.rules]]` 中预置永久规则：

```toml
[[permission.rules]]
decision = "allow"
pattern = "mcp__github__*"

[[permission.rules]]
decision = "deny"
pattern = "mcp__filesystem__write_file"
```

完整语法见 [配置文件](../configuration/config-files.md#permission)。

## 工具结果与附件

MCP 工具返回的内容按三类规则处理：**文本与结构化数据**直接交给模型，**媒体与文件附件**保存原件供随时读取，**超长输出与异常**通过转存文件和明确报错保证结果不丢失。

### 文本与结构化数据

- **完整交付**：工具结果中的文本 `content` 和结构化数据 `structuredContent` 都会交给 Agent。
- **自动去重**：只有当某个文本块已包含同一份完整 JSON 值时，才省略重复的结构化副本；文本摘要和媒体不会替代结构化记录。

### 媒体与文件附件

- **原件保存**：因格式或大小限制无法直接交付的附件会保存到会话媒体存储。图片、音频和视频即使能原样交付也会保留原件，避免后续供应商协议转换或历史精简将其省略，且不受图片缓存淘汰影响。
- **读取方式**：原件提供绝对路径和稳定的 `kimi-file://` 引用，Agent 把引用作为 `path` 传给 `Read` 即可读取，不依赖工作区文件系统，分页续读和 fork 后的会话同样有效。
- **格式处理**：CSV、HTML、JSON 和普通 SVG 使用可读取的扩展名；`Read` 无法打开的二进制格式会在报错中给出本地路径，供能访问该文件系统的外部转换工具使用。
- **图片复用**：供应商支持图片上传和文件引用时，新返回的 MCP 图片在首次上传后可供后续模型请求复用。

### 超长输出与异常

- **超长清单转存**：附件路径和压缩说明计入工具输出预算。超长清单会保存为文本文件，即使正文被截短，结果中仍保留清单的 `kimi-file://` 指针供 `Read` 分页读取。
- **取消与失败**：取消工具调用会停止后续附件处理并中断正在进行的写入；解码或保存失败时会明确说明原件未能保留，同时保留其余可用输出。
- **资源链接**：非图片的远程资源链接不会被自动下载。远程图片链接会在发送模型请求前下载到本地、校验图片格式并保存到会话媒体存储；如果图片下载失败或当前模型不支持图片输入，Agent 会收到包含原始 URL 的文本引用。

## 安全性

- 只接入可信来源的 server。
- 在审批请求中核查工具名与参数是否合理。
- 对写文件、执行命令等高风险工具维持手动审批，避免用 `mcp__*` 通配放行全部工具。

::: warning 注意
在 [YOLO 模式](../guides/interaction.md#三种权限模式)下，MCP 工具调用会被自动批准。仅在完全信任所接入的 MCP server 时使用此模式。
:::

## 下一步

- [Plugins](./plugins.md) — 在 plugin manifest 中声明 MCP server，一键打包和分发
- [配置文件](../configuration/config-files.md#permission) — 权限规则的完整字段参考
