# kimi 命令

`kimi` 是 Kimi Code CLI 的主命令，用于在终端中启动一次交互式会话。不带任何参数运行时，它会在当前工作目录下开启一个新会话；配合不同的 flag，可以续上历史会话、跳过审批、从 Plan 模式开始，或者指定自定义的 Skills 目录。

```sh
kimi [options]
kimi <subcommand> [options]
```

## 主命令选项

所有 flag 都是可选的，直接运行 `kimi` 即可进入交互式会话：

| 选项 | 简写 | 说明 |
| --- | --- | --- |
| `--version` | `-V` | 打印版本号并退出 |
| `--help` | `-h` | 显示帮助信息并退出 |
| `--session [id]` | `-S` | 恢复一个会话。带 ID 时直接打开指定会话；不带 ID 时进入交互式选择器 |
| `--continue` | `-c` | 继续当前工作目录下最近一次的会话，无需手动指定 ID |
| `--model <model>` | `-m` | 为本次启动指定模型别名。省略时新会话使用配置文件中的 `default_model` |
| `--prompt <prompt>` | `-p` | 非交互执行单次 prompt，并把 Assistant 输出流式写到 stdout。该模式不会打开 TUI |
| `--output-format <format>` | | 设置非交互输出格式，支持 `text` 与 `stream-json`。仅可与 `--prompt` 一起使用，默认 `text`；设置了 `KIMI_MODEL_OUTPUT_FORMAT` 环境变量时以该变量为默认值（命令行参数优先） |
| `--yolo` | `-y` | 以 "Ask When Needed" 模式启动：常规修改和命令自动完成；高危操作、提问和计划仍会问你 |
| `--auto` | | 以 "Never Ask" 模式启动：所有操作和判断自动完成，只有 Plan 模式下的计划会等你审阅 |
| `--plan` | | 以 Plan 模式启动新会话，AI 会优先使用只读工具进行探索和规划 |
| `--skills-dir <dir>` | | 从指定目录加载 Skills，替换自动发现的用户和项目目录。可重复传入 |
| `--agent <name>` | | 以指定 Agent 作为 main agent 启动新会话。不能与 `--session`/`--continue` 同时使用 |
| `--agent-file <path>` | | 从 Markdown 文件加载自定义 Agent 并为新会话选中它。不可重复传入，也不能与 `--agent`、`--session` 或 `--continue` 同时使用 |
| `--add-dir <dir>` | | 为本次会话添加额外的工作目录。相对路径按当前工作目录解析。可重复传入 |
| `--environment <id>` | | 把新会话绑定到已配置的远程环境。不在帮助信息中显示；见 [远程环境](../guides/remote-environment.md#临时指定环境) |
| `--environment-cwd <path>` | | 设置 `--environment` 所选环境上的工作目录。仅在创建会话时有效，不能与 `--session`/`--continue` 共用 |

`-r` / `--resume` 是 `--session` 的隐藏别名；`-C` 是 `--continue` 的隐藏别名；`--yes` 和 `--auto-approve` 是 `--yolo` 的隐藏别名；`--environment` 与 `--environment-cwd` 是只在创建会话时有效的隐藏选项，均不在帮助信息中显示。

::: warning 注意
`--yolo` 会跳过普通工具调用的人工确认，包括文件写入和 Shell 命令执行，请只在受信任的工作目录下使用。Plan 模式的退出审批不会被 `--yolo` 跳过；Plan 模式下的 `Bash` 按普通放行规则处理。
:::

### flag 冲突规则

以下组合会在启动时被拒绝：

- `--continue` 与 `--session` 互斥——两者都表示 "恢复历史会话"
- `--yolo` 和 `--auto` 互斥——两种权限模式互斥
- `--prompt` 不能与 `--yolo`、`--auto` 或 `--plan` 同时使用——非交互模式固定使用 `auto` 权限
- `--output-format` 只能与 `--prompt` 一起使用

非交互模式下没人能审阅计划，所以新会话不应用 `default_plan_mode`。恢复已经处于 Plan 模式的会话时照常运行，会话仍在 Plan 模式中，但计划无法在非交互模式下批准，会等你下次用 `kimi -r` 打开会话时审阅。

恢复会话时，可以通过 `--auto`、`--yolo` 或 `--plan` 覆盖原会话保存的权限或计划模式。例如，`kimi --continue --auto` 会恢复最近会话并切换到 "Never Ask" 模式。

## 典型用法

直接运行开启新会话：

```sh
kimi
```

从上次中断的地方继续（自动找到当前目录最近的会话）：

```sh
kimi --continue
```

从历史会话列表中挑选，或直接指定已知 ID：

```sh
kimi --session
kimi --session 01HZ...XYZ
```

跳过审批确认，适合已知安全的批处理任务：

```sh
kimi --yolo
```

让 Agent 自行处理一切，不再向用户提问：

```sh
kimi --auto
```

先阅读代码、产出实现计划，而不是立刻动手修改文件：

```sh
kimi --plan
```

### 自定义 Skills 目录

有两种方式指定 Skills 目录，语义不同：

- **`--skills-dir <dir>`**（CLI flag）：**替换**自动发现的用户和项目目录，仅对本次启动生效。可重复传入以叠加多个目录：

  ```sh
  kimi --skills-dir /path/to/team-skills --skills-dir ./local-skills
  ```

- **`extra_skill_dirs`**（`config.toml`）：**叠加**到自动发现的目录之上，长期生效，适合配置团队共享 Skills。详见 [Agent Skills](../customization/skills.md)。

### 自定义 Agent

`--agent` 和 `--agent-file` 用于选择驱动新会话的 Agent，在 print 模式（`kimi -p`）和交互式 TUI 中均可使用：

```sh
kimi --agent reviewer
kimi -p --agent reviewer "审查这个分支上的改动"
```

`--agent-file` 以最高优先级注册单个 Agent 文件（仅本次启动）并选中它；该 flag 不可重复传入，`--agent` 与 `--agent-file` 互斥。两个 flag 都仅在新建会话时有效——都不能与 `--session`/`--continue` 组合，因为 Agent 在会话创建时绑定，恢复会话时会自动还原已绑定的 Agent。选择在会话首次绑定后即固定，之后不可切换；在 TUI 中，这些 flag 只绑定启动时的会话，之后在同一进程内新建的会话（例如通过 `/new`）使用默认 Agent。Agent 文件格式与发现目录详见 [Agent 与 subagent](../customization/agents.md#自定义-agent)。

## print 模式

使用 `-p` 或 `--prompt` 可以不进入终端交互界面，直接执行单次任务、输出结果并自动退出，适合 Shell 脚本、Git Hooks 和 CI 流水线。

### 基本用法

传入任务描述即可执行，需要时可通过 `-m` 临时指定模型。

```sh
# 执行单次任务
kimi -p "总结当前仓库的改动"

# 临时指定本次使用的模型
kimi -m kimi-code/kimi-for-coding -p "解释最近一次提交的 diff"
```

默认以纯文本输出，且输出与进度自动分离。最终回复正文写入 `stdout`，每段以 `• ` 开头，可直接重定向到文件或传给下游管道；思考过程、工具执行进度和结尾的会话恢复提示写入 `stderr`，不会混入结果文件。

::: warning 无人值守自动放行
`-p` 模式不弹出交互式审批确认，常规文件读写与命令执行默认自动放行；配置文件中的 `deny` 规则仍会照常拦截。
:::

### 结构化输出

需要在脚本或 CI 中按字段解析结果时，加上 `--output-format stream-json`。此时 `stdout` 每行输出一个 JSON 对象，按发生顺序记录模型回复、工具调用、工具返回结果和结尾的会话提示；思考过程和工具进度仍只输出到 `stderr`。

```sh
# 输出完整 JSON 事件流
kimi -p "列出本次修改的文件" --output-format stream-json

# 配合 jq 提取最终回复正文
kimi -p "生成本次变更的 commit message" --output-format stream-json   | jq -r 'select(.role == "assistant" and .content != null and (.tool_calls | not)) | .content'   | tail -n 1
```

### 接续会话

每次 `-p` 执行都会自动保存会话，并在结束时输出 `session_id`。纯文本模式下它打印在 `stderr` 末尾，`stream-json` 模式下则作为 `stdout` 中的 `session.resume_hint` 行输出。

需要分步追问时，可以按场景选择续接方式。在当前目录快速延续最近一次会话时用 `-c`，在脚本或 CI 中精确指定会话时先提取 `session_id` 再传给 `-S`。

```sh
# 同一目录下续接最近一次会话
kimi -p "给 src/retry.ts 补齐参数校验"
kimi -c -p "运行单测，如果有失败请一并修掉"

# 在脚本中提取 session_id 并精确续接
RUN=$(kimi -p "给 src/retry.ts 补齐参数校验" --output-format stream-json)
SID=$(printf '%s
' "$RUN" | jq -r 'select(.type == "session.resume_hint") | .session_id')
kimi -S "$SID" -p "运行单测，如果有失败请一并修掉"
```

### 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 任务正常完成 |
| `1` | 命令行参数错误、模型鉴权未就绪或执行出错 |
| `4` | `-S` / `-c` 指定的会话正被另一个进程占用 |

## 子命令

`kimi` 提供以下子命令：`login`（非交互式登录）、`acp`（ACP IDE 模式）、`web`（前台运行本地 REST/WebSocket/web 服务并打开 web UI）、`superagent`（不打开 TUI 运行并查看 SuperAgent 宿主）、`doctor`（校验配置文件）、`export`（导出会话）、`fork`（fork 会话）、`session`（非交互式列出会话）、`migrate`（迁移旧版数据）、`upgrade`（检查更新）、`provider`（管理供应商）、`vis`（打开会话可视化工具）、`install-desktop`（打开桌面端页面）。

### `kimi login`

通过 RFC 8628 device-code 流程登录 Kimi Code OAuth，无需进入 TUI。命令会发起一次 device authorization 请求，将验证地址和用户码打印到 stderr，然后轮询直到浏览器侧完成授权。生成的 token 写入与 TUI `/login` 相同的本地位置，下次启动 `kimi` 时会自动加载。

```sh
kimi login
```

| 选项 | 说明 |
| --- | --- |
| `--region <region>` | 登录区域：`mainland-cn`（kimi.com）或 `global`（kimi.ai） |
| `--provider <provider>` | 登录供应商：`kimi`（默认），或 `google` / `gemini` |

在轮询期间随时按 `Ctrl-C` 可取消登录；取消或失败时退出码为 `1`，成功为 `0`。

### `kimi acp`

把 Kimi Code CLI 切换到 ACP（Agent Client Protocol）模式，在标准输入/输出上以 JSON-RPC 形式与 IDE 对话，让编辑器直接驱动 kimi 的会话和工具调用。通常不需要手动运行——IDE 会把它作为子进程入口启动。配置方式见[在 IDE 中使用](../guides/ides.md)，技术细节见 [kimi acp 参考](./kimi-acp.md)。

```sh
kimi acp
```

| 选项 | 说明 |
| --- | --- |
| `--login` | 运行设备码登录流程后退出（ACP 终端认证的入口点） |
| `--region <region>` | 与 `--login` 搭配使用的登录区域：`mainland-cn`（kimi.com）或 `global`（kimi.ai） |

### `kimi web`

在当前终端前台运行本地 Kimi 服务 —— 同一个进程同时挂载 REST + WebSocket API 与 web UI —— 并在服务就绪后用默认浏览器打开 web UI。命令收到 `SIGINT` 或 `SIGTERM`（例如按 `Ctrl-C`）时开始关闭。成功关闭时退出码为 `0`。清理失败时，即使关闭了服务日志，命令也会将错误写入 `stderr` 并以退出码 `1` 退出。

服务运行时，`GET /openapi.json` 会返回 REST OpenAPI 文档，`GET /asyncapi.json` 会返回本地 WebSocket 协议的 AsyncAPI 文档。用 API 驱动会话的完整流程见[服务 API：用 API 驱动一个会话](./server-api.md#用-api-驱动一个会话)，协议细节见[服务 API](./server-api.md)。

```sh
kimi web                 # 前台运行服务并打开浏览器
kimi web --no-open       # 不打开浏览器
kimi web --port 58628    # 指定绑定端口
```

同一 home 目录下可以同时运行多个实例：每个实例注册到 `~/.kimi-code/server/instances/`，端口被占用时自动 +1 重试（58628、58629……）。

| 选项 | 说明 |
| --- | --- |
| `--port <port>` | 绑定端口；默认 `58627`；被占用时自动 +1 重试 |
| `--host [host]` | 绑定地址；缺省 `127.0.0.1`（仅本机），裸 `--host` 绑 `0.0.0.0`（所有网卡） |
| `--allowed-host <host...>` | DNS 重绑定检查额外允许的 Host 头，可重复或逗号分隔 |
| `--insecure-no-tls` | 允许非回环绑定不使用 TLS 反向代理；默认为 `true`，仅对非回环绑定有效 |
| `--allow-remote-shutdown` | 在非回环绑定上保持 `POST /api/v1/shutdown` 启用（默认：该路由被禁用并返回 404） |
| `--log-level <level>` | 按所选级别开启服务日志；默认不输出 |
| `--debug-endpoints` | 挂载 `/api/v1/debug/*` 调试路由（默认关闭） |
| `--dangerous-bypass-auth` | 关闭所有 REST 与 WebSocket 路由的 bearer token 鉴权，使 web UI 无需 token 即可连接；仅用于可信网络或自有鉴权代理之后 |
| `--web-title <title>` | 自定义 web UI 的浏览器标签页标题；无默认值。该值会透传给服务端，并在 `GET /api/v1/meta` 中以 `web_title` 返回；它不会设置浏览器标签页标题，标签页标题始终是 `Kimi Code Web` |
| `--rc, --remote-control` | 通过 Kimi Remote Control 暴露 web UI |
| `--no-open` | 就绪后不自动打开浏览器 |

`kimi web` 默认只绑定本机 loopback 地址，并在启动横幅中打印 bearer token；web UI 通过 URL 的 `#token=` 片段自动完成鉴权。`kimi server` 接受相同的选项，但默认不打开浏览器（传 `--open` 可打开）。

::: danger 警告
`--dangerous-bypass-auth` 会彻底关闭鉴权。任何能访问该端口的人都能完全控制你的会话、文件系统和 shell。请仅在可信网络或自有鉴权反向代理之后使用，用完后按 `Ctrl+C` 停止服务。
:::

#### `kimi web rc`

运行本地 Kimi 服务并通过 Kimi Remote Control 打开 web UI —— 与 `kimi web` 是同一个服务，但会向中转服务注册，使会话可以从其他设备访问。`kimi rc` 是它的别名。参见[远程控制](../guides/remote-control.md)。

#### `kimi server kill`

已废弃——仅用于停止 0.28.0 之前的 Kimi Code 版本启动的服务。那些版本可能在后台遗留服务进程，记录在 legacy 单实例锁文件 `~/.kimi-code/server/lock` 中；该命令先请求 `POST /api/v1/shutdown` 优雅退出，再对锁中记录的 pid 发 SIGTERM、必要时升级为 SIGKILL，并在确认进程退出后删除锁文件。`kimi web` 启动的服务在前台运行，直接用 `Ctrl+C` 停止即可。

#### `kimi web rotate-token`

生成新的持久化 bearer token（写入 `~/.kimi-code/server.token`），旧 token 立即失效。token 是整个 home 目录共享的，所有运行中的实例会在下一次鉴权校验时自动换用新 token，无需重启。

### `kimi superagent`

在不打开 TUI 的情况下运行并查看 SuperAgent 宿主（见 [SuperAgent 模式](../guides/superagent.md)）。它驱动的是与 `kimi web` 相同的本地服务：没有第二个服务进程；所有操作都通过 `~/.kimi-code/server/instances/` 中注册的存活实例访问 `/api/v1/superagent`，并使用 `~/.kimi-code/server.token` 鉴权。

```sh
kimi superagent start              # 开启实验特性并在前台运行服务
kimi superagent start --daemon     # 以分离进程运行同一服务，并等到就绪
kimi superagent start --daemon --port 59000
kimi superagent status             # 运行时状态、工作区、工单计数、健康状况
kimi superagent stop               # 暂停 dispatch 与新研判
kimi superagent stop --server      # 先暂停，再停止本命令启动的守护进程
kimi superagent logs               # 查看守护进程日志末尾
```

如果已有存活的 `kimi web` 服务，`start` 和 `status` 会直接报告它的状态，而不会再启动一个服务。`start` 会为它启动的服务开启实验特性（`KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`），无需修改 `config.toml`。

| 命令或选项 | 说明 |
| --- | --- |
| `kimi superagent start` | 在当前目录前台运行 `kimi web` |
| `--daemon` | 把同一前台命令以分离进程运行；服务日志写入 `<KIMI_CODE_HOME>/superagent/daemon.log` |
| `--port <port>` | 首选端口；默认 `58627`，被占用时自动 +1 重试 |
| `kimi superagent status` | 打印 `GET /api/v1/superagent/status` 的字段；没有服务时退出码为 `1` |
| `kimi superagent stop` | 暂停 dispatch 与新研判（`POST /api/v1/superagent/pause`） |
| `--server` | 同时停止分离的服务，但仅当它由本命令启动（pid 文件与存活实例一致） |
| `kimi superagent logs` | 打印守护进程日志的最后 50 行 |
| `--lines <n>` | 修改 `logs` 打印的末尾行数 |

`start --daemon` 会把服务 pid 记录到 `<KIMI_CODE_HOME>/superagent/daemon.pid`，并在 `/api/v1/superagent/status` 报告 `started` 后返回；若等待超时，它会打印守护进程日志末尾并以非零码退出。`stop` 不会停止你自己用 `kimi web` 启动的服务；只有 `stop --server` 且 pid 与记录的守护进程一致时才会停止该服务。

### `kimi app`

打开 Kimi Code 桌面端，在当前目录或指定目录中开始新会话：

```sh
kimi app
kimi app ~/project
```

需要先安装支持从 CLI 打开工作区的桌面端版本。相对路径以当前目录为基准解析。目标工作区已存在时，会打开新草稿，不恢复之前的会话。

如果系统报告无法打开应用，命令会提示运行 `kimi install-desktop` 打开下载页面，不会自动下载或安装桌面端。

### `kimi install-desktop`

打印 Kimi Code 桌面端页面地址并在默认浏览器中打开，无需离开终端即可下载并安装桌面端应用。页面地址随当前区域而定：国内区域为 `https://www.kimi.com/code`，全球区域为 `https://www.kimi.ai/code`。

```sh
kimi install-desktop
```

该子命令没有任何选项。旧名称 `kimi install-app` 仍可作为隐藏别名使用。在 TUI 中，直接运行 `/desktop`（别名 `/install-desktop`）会通过 `kimi-code://sessions/<id>` 链接把当前会话交给桌面端并退出 TUI；没有活动会话时会改为打开本页，无法打开桌面端时会打印本页地址。加上 `install` 参数（即 `/desktop install`）可直接打开本页；别名同样接受该参数。

### `kimi doctor`

校验 `config.toml` 和 `tui.toml`，不会启动 TUI，也不会修改任一文件。默认检查 `KIMI_CODE_HOME` 下的文件；未设置该环境变量时检查 `~/.kimi-code`。默认路径缺失时会显示为跳过，因为内置默认值仍可生效。

```sh
kimi doctor
```

| 命令 | 说明 |
| --- | --- |
| `kimi doctor` | 校验默认 `config.toml` 和 `tui.toml` |
| `kimi doctor config [path]` | 只校验 `config.toml`；传入 `path` 时使用该文件而不是默认文件 |
| `kimi doctor tui [path]` | 只校验 `tui.toml`；传入 `path` 时使用该文件而不是默认文件 |

显式传入路径时，文件必须存在。所有被检查的文件都有效或被跳过时，退出码为 `0`；任何指定文件缺失或配置无效时，退出码为 `1`。

```sh
# 检查默认配置文件
kimi doctor

# 只检查默认运行时配置
kimi doctor config

# 替换正式 TUI 配置前，先检查候选文件
kimi doctor tui ./tui.toml
```

### `kimi shells`

管理内置的 Windows shell 载荷：钉版的 bash（Git for Windows）与 PowerShell 7。下载走 HTTPS，安装前按钉版 SHA-256 校验。载荷存放在 `KIMI_CODE_HOME`/`shells` 下，不改动系统 `PATH`，也不替换宿主 shell。

```sh
# 查看每个载荷的状态与 Agent 实际使用的 shell
kimi shells status

# 重新计算已安装载荷可执行文件的哈希
kimi shells status --verify

# 安装两个载荷（加 --bash 或 --pwsh 只装一个）
kimi shells provision --all

# 下载并校验归档，用于镜像分发或离线安装
kimi shells download --all --dir ./kimi-shell-payloads

# 通过 GitHub Release 镜像前缀下载
kimi shells provision --all --mirror https://mirror.example.com
```

未安装 Git Bash / MSYS2 时，`Bash` 工具会自动使用 bash 载荷；pwsh 载荷用于扩展 `PowerShell` 工具的解析优先级。下载优先走镜像前缀，失败自动回退官方 GitHub Release 地址；环境变量 `KIMI_DOWNLOAD_MIRROR` 与 `--mirror` 等效。

### `kimi export`

把一个会话打包成 ZIP 文件，便于分享、归档或提交问题反馈。

```sh
kimi export [sessionId] [options]
```

| 参数 / 选项 | 简写 | 说明 |
| --- | --- | --- |
| `sessionId` | | 要导出的会话 ID。省略时自动选择当前工作目录下最近一次的会话，并要求确认 |
| `--output <path>` | `-o` | 输出 ZIP 文件路径。省略时写入当前目录下的默认文件名 |
| `--yes` | `-y` | 跳过默认会话的确认提示，直接导出 |
| `--no-include-global-log` | | 不打包全局诊断日志。默认包含 |

导出包含目标会话目录内的所有文件。全局诊断日志（`~/.kimi-code/logs/kimi-code.log`）默认包含，因为它可能含有其他会话或项目的事件；不想分享时加 `--no-include-global-log`。

```sh
# 导出当前工作目录最近一次会话，跳过确认
kimi export -y

# 导出指定会话到自定义路径
kimi export 01HZ...XYZ -o ./bug-report.zip

# 排除全局诊断日志
kimi export 01HZ...XYZ -o ./bug-report.zip --no-include-global-log
```

### `kimi fork`

把一个会话复刻为新会话，原会话保持不变。

```sh
kimi fork [sessionId] [options]
```

| 参数 / 选项 | 简写 | 说明 |
| --- | --- | --- |
| `sessionId` | | 要复刻的会话 ID。省略时使用当前工作目录下最近一次的会话 |
| `--cwd <path>` | | 用于查找最近一次会话的工作目录。默认为当前目录 |
| `--yes` | `-y` | 跳过对上一次会话的确认 |

```sh
# 复刻当前工作目录最近一次会话，跳过确认
kimi fork -y

# 复刻指定会话
kimi fork 01HZ...XYZ
```

### `kimi session`

不进入 TUI 管理会话。目前只提供 `kimi session list`。

```sh
kimi session list [options]
```

| 选项 | 说明 |
| --- | --- |
| `--cwd <path>` | 列出该工作目录下的会话。默认为当前目录 |
| `--all` | 列出所有工作区的会话 |
| `--archived` | 包含已归档的会话 |
| `--limit <n>` | 最多打印 n 条会话 |
| `--json` | 以 JSON 输出会话摘要 |

```sh
# 列出当前目录下的会话
kimi session list

# 以 JSON 列出所有工作区的会话
kimi session list --all --json
```

### `kimi snapshot`

查看并恢复 `Write`、`Edit` 覆盖过的文件版本。每次破坏性写入之前，工具会把即将被替换的内容按 SHA-256 存到 `~/.kimi-code/store/snapshots/`，每条记录带会话、agent、工具与时间。存储不在仓库内，也不会进入会话导出。

```sh
kimi snapshot list <path> [--limit <n>]
kimi snapshot restore <path> (--previous | --hash <hash|id>)
kimi snapshot agents <session-id>
kimi snapshot prune [--max-per-path <n>] [--max-age-days <n>]
```

| 选项 | 说明 |
| --- | --- |
| `--limit <n>` | `list` 最多打印的行数，默认 20 |
| `--previous` | 恢复最近一次写入所替换的版本 |
| `--hash <hash\|id>` | 恢复指定版本；哈希或记录 id 的唯一前缀即可 |
| `--max-per-path <n>` | `prune` 每个文件保留的版本数，默认 100 |
| `--max-age-days <n>` | `prune` 版本保留天数，默认 30 |

`list` 每次覆盖打印一行，按时间倒序。`destroyed-by` 是覆盖该文件的 agent；`content-from` 是写下这一行可恢复内容的那次写入的 agent。每条记录同时保存该次写入落盘后的内容哈希，这个归属只按精确证据解析：写入它的那次操作不在日志里时显示 `unknown`，而不是猜一个。文件若被工具之外的手段改动（手动编辑或 `Bash`），不会留下对应的记录，内容仍可按哈希取回。

记录按工具写入时的路径拼写建索引，因此通过符号链接访问同一个文件会另起一条历史；内容仍可从任一条链按哈希取回。

```sh
# 这个文件被谁覆盖过
kimi snapshot list src/agent/loop.ts

# 把最近一次写入替换掉的版本放回去
kimi snapshot restore src/agent/loop.ts --previous

# 按 list 打印出的哈希前缀恢复指定版本
kimi snapshot restore src/agent/loop.ts --hash 76c16383

# 这个会话里跑过哪些 swarm 子 agent
kimi snapshot agents ses_01HZ

# 立即回收磁盘，不必等每小时一次的清扫
kimi snapshot prune --max-per-path 20
```

保留策略为每个路径保留最近 100 个版本、超过 30 天的丢弃，但每个路径的最新一条始终保留。`prune` 随后回收无人引用的对象，并跳过最近一分钟内写入的对象，避免并发写入刚存下的内容被清扫掉。超过 4 MiB 的文件只记录一条 skipped 记录、不存内容；`append` 不记录，因为它不销毁任何东西。

恢复本身也是一次破坏性写入：它在写盘之前先把即将被替换的内容记下来，所以恢复错了版本还能用同样的方式退回。存储以仅属主可访问的权限创建（目录 0700、文件 0600），因为它保存的是可能包含密钥的文件内容；它位于仓库之外，因此这些副本不受仓库忽略规则的保护。

### `kimi migrate`

将旧版 kimi-cli 的本地数据迁移到 kimi-code，包括历史会话和配置文件。不带参数时打开迁移界面，迁移完成后退出。

```sh
kimi migrate
```

`--run` 不打开界面，直接执行迁移并逐步骤输出日志；与 `--config-only` 同用时可只迁移配置、MCP 服务器、REPL 历史和技能，跳过聊天会话。完整说明见[从 kimi-cli 迁移](../guides/migration.md)。

### `kimi import-sessions`

将最近的 Claude Code 与 Codex 会话导入 Kimi Code。会在精简终端界面中打开导入页，完成后退出；需要交互式终端。

```sh
kimi import-sessions
```

### `kimi upgrade`

立即检查最新版本并展示更新提示，选择操作后退出。也可以使用别名 `kimi update`。

```sh
kimi upgrade [-y]
```

对全局 npm、yarn、bun 安装，`kimi upgrade` 会展示更新选项；选择 `Install update now` 后运行对应的前台安装命令。对 native 安装（含 Windows），会在前台下载并校验新二进制，并在下次启动时替换生效。当前安装方式无法自动升级时（例如全局 pnpm 安装），改为打印手动更新命令。传入 `-y, --yes` 可跳过确认提示，直接安装更新。

### `kimi vis`

在浏览器中启动会话可视化工具，直观查看一次会话的全过程。命令会启动一个指向本地会话的进程内服务器，打印访问地址并打开浏览器，持续运行直到你按下 `Ctrl-C`。

```sh
kimi vis [sessionId] [options]
```

| 参数 / 选项 | 说明 |
| --- | --- |
| `sessionId` | 直接打开指定会话的可视化页面。省略时打开列出所有会话的首页 |
| `--port <number>` | 绑定的端口。默认自动挑选一个空闲端口 |
| `--host <host>` | 绑定的主机。默认 `127.0.0.1` |
| `--no-open` | 不自动打开浏览器，仅打印访问地址 |

```sh
# 启动可视化工具并在浏览器中打开首页
kimi vis

# 直接打开指定会话
kimi vis 01HZ...XYZ

# 绑定固定主机和端口且不打开浏览器（例如在远程主机上）
kimi vis --host 0.0.0.0 --port 8123 --no-open
```

### `kimi provider`

在 shell 中管理供应商，相当于 TUI 中 `/provider` 的非交互版本。适合脚本化部署、CI 初始化，以及在新机器上一行完成配置。

```sh
kimi provider <action> [options]
```

包含七个动作：

#### `kimi provider add <url>`

从自定义 registry（`api.json`）批量导入所有供应商。命令会拉取 registry，为每个条目创建 `[providers.<id>]` 和 `[models.<alias>]`，并写入 `source` 元数据，使 TUI 下次启动时自动刷新同一 registry 地址下的供应商和模型。当 registry 条目声明了 `env` 字段时，命令会打印一条提示，指明声明的变量名——想用就在 `config.toml` 里设置 `api_key_env`，详见[平台与模型](../configuration/providers.md)。

| 参数 / 选项 | 说明 |
| --- | --- |
| `<url>` | Registry 地址 |
| `--api-key <key>` | 访问 registry 时携带的 Bearer token。未传时回退到环境变量 `KIMI_REGISTRY_API_KEY`；可选，两者都不传即可导入公开 registry |

```sh
kimi provider add https://registry.example.com/v1/models/api.json --api-key YOUR_KEY

# 或通过环境变量（适合 CI / .envrc）
KIMI_REGISTRY_API_KEY=YOUR_KEY kimi provider add https://registry.example.com/v1/models/api.json

# 公开 registry：无需密钥
kimi provider add https://registry.example.com/v1/models/api.json
```

如果某个 provider id 已存在，会先删除再重新写入。不会自动设置默认模型，后续可用 `-m` 或 TUI 内的 `/model` 选择。

#### `kimi provider remove <providerId>`

删除指定供应商及其所有模型 alias。如果被删除的供应商正好是 `default_model` 所属，则同时清空 `default_model`。

`/login` 与 `/logout` 持有的那个供应商会被拒绝删除——删掉它会让已存储的账号失去归属；确实要删时传 `--force`。

```sh
kimi provider remove kohub
```

#### `kimi provider list`

按行打印每个已配置的供应商，含类型、模型数量、来源。加 `--json` 可输出原始的 `providers` 和 `models` 表，便于程序化处理。

```sh
kimi provider list
kimi provider list --json | jq '.providers | keys'
```

#### `kimi provider create`

手工新增一个供应商及其一个模型——相当于 TUI 里「`/provider` → 添加 → 手动填写」。所有字段都来自选项，缺任何一个必填项都会以错误结束，不会替你猜值，也不写配置文件。TUI 里对应的字段说明见[平台与模型](../configuration/providers.md)。

| 参数 / 选项 | 说明 |
| --- | --- |
| `--id <id>` | 供应商 ID：必须以字母或数字开头，只能包含字母、数字、空格、连字符和下划线。必填 |
| `--type <wire>` | API 协议，六种取值之一：`kimi`、`openai`、`openai_responses`、`anthropic`、`google-genai`、`vertexai`。必填 |
| `--api-key <key>` | 供应商 API key，写入 `api_key`。必填 |
| `--base-url <url>` | 供应商端点，写入 `base_url`。必填 |
| `--model <model>` | 模型 ID，别名写成 `<id>/<model>`。必填 |
| `--max-context-size <tokens>` | 该模型的上下文窗口，正整数。必填 |
| `--display-name <name>` | 模型的显示名称，可选 |
| `--default` | 可选，同时把 `default_model` 设为 `<id>/<model>` |
| `--json` | 可选，以 JSON 输出写入后的 `providers` 与 `models`，已去掉 API 密钥明文 |

```sh
kimi provider create \
  --id demo \
  --type openai \
  --api-key YOUR_API_KEY \
  --base-url https://api.example.com/v1 \
  --model gpt-4.1 \
  --max-context-size 128000
```

#### `kimi provider update <providerId>`

修改已有供应商。未给的字段保持原值；`--model` 新增或覆盖一行模型，同名行沿用未给的上下文长度与显示名称。改名会先删除旧供应商、再写入新记录，因此旧的模型别名与悬空的默认指针随之消失，而指向该供应商的 `default_model` / `default_provider` 迁移到新 id。

| 参数 / 选项 | 说明 |
| --- | --- |
| `<providerId>` | 要修改的供应商 id |
| `--new-id <id>` | 改名为该 id |
| `--type <wire>` | 新的 API 协议；不给时沿用已存储的类型，包括六种取值之外的 SDK 类型 |
| `--api-key <key>` | 新 API key；不给时沿用已存密钥，没有清空密钥的选项 |
| `--base-url <url>` | 新端点；不给时沿用已存储的值 |
| `--model <model>` | 新增或覆盖一行模型；新模型 ID 需要 `--max-context-size` |
| `--max-context-size <tokens>` | 上下文窗口，配合 `--model` 使用 |
| `--display-name <name>` | 显示名称，配合 `--model` 使用 |
| `--default` | 把 `default_model` 设为本次的模型（未给 `--model` 时是第一条） |
| `--json` | 以 JSON 输出写入后的配置，已去掉 API 密钥明文 |

```sh
kimi provider update demo --new-id demo2 --base-url https://api2.example.com/v1
kimi provider update demo2 --model gpt-4.1-mini --max-context-size 128000 --default
```

两个命令在校验失败、新 id 已被占用、或新别名会覆盖别的供应商的模型时，都以退出码 1 结束并打印原因，配置文件保持不变。

#### `kimi provider catalog list [providerId]`

在不修改任何配置的情况下浏览公开的 [models.dev](https://models.dev/) 模型目录。不传参数时列出所有供应商及协议类型和模型数量；传 `providerId` 时列出该供应商下所有模型的上下文窗口和能力。目录地址不可达时会使用内置目录快照。

| 参数 / 选项 | 说明 |
| --- | --- |
| `[providerId]` | 可选，要查看的供应商 id |
| `--filter <substring>` | 按 id 或 name 大小写不敏感子串过滤 |
| `--url <url>` | 覆盖 catalog 地址，默认 `https://models.dev/api.json` |
| `--json` | 以 JSON 形式输出匹配片段 |

```sh
kimi provider catalog list
kimi provider catalog list --filter anthropic
kimi provider catalog list anthropic
```

#### `kimi provider catalog add <providerId>`

按 id 从 catalog 直接导入一个已知供应商，协议类型、base URL、模型信息均由 catalog 提供，只需提供 API key。catalog 未声明协议的供应商（如 xai、openrouter 这类厂商专用 SDK）按 OpenAI 兼容协议导入，并在输出中标注 "guessed"；catalog 未提供可用端点时需用 `--base-url` 显式指定。专有协议（如 Amazon Bedrock）无法导入。公共目录不可达时会回退到内置目录快照，离线或网络受限环境下也能导入。

| 参数 / 选项 | 说明 |
| --- | --- |
| `<providerId>` | catalog 中的供应商 id，如 `anthropic`、`openai` |
| `--api-key <key>` | 供应商 API key。未传时回退到 `KIMI_REGISTRY_API_KEY`，必填 |
| `--default-model <modelId>` | 可选，导入后把 `default_model` 设为 `<providerId>/<modelId>` |
| `--base-url <url>` | 覆盖 catalog 声明的端点；catalog 未提供端点（或仅有环境变量占位符）时必填 |
| `--url <url>` | 覆盖 catalog 地址，默认 `https://models.dev/api.json` |

```sh
kimi provider catalog list anthropic          # 先看可选的模型
kimi provider catalog add anthropic --api-key sk-ant-... --default-model claude-opus-4-7
```

## 下一步

- [斜杠命令](./slash-commands.md) — 交互式 TUI 内的控制命令速查
- [配置文件](../configuration/config-files.md) — `default_model`、权限模式等启动参数的持久化配置
- [Agent Skills](../customization/skills.md) — `--skills-dir` 加载的 Skill 文件格式
- [Agent 与 subagent](../customization/agents.md) — 内置 subagent、自定义 Agent 文件与通过 `--agent` 选择 main agent
