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
| `--prompt [prompt]` | `-p` | 非交互执行单次 prompt，并把 Assistant 输出流式写到 stdout。可直接传入文本，或配合 `--stdin`、`--file` 读取。该模式不会打开 TUI |
| `--stdin` | | 从 `stdin`（标准输入，程序读取管道或键盘输入的通道）读取 prompt 直到输入结束。仅可与 `--prompt` 一起使用 |
| `--file <file-path>` | | 从 UTF-8 文本文件读取 prompt。相对路径按当前工作目录解析。仅可与 `--prompt` 一起使用 |
| `--output-format <format>` | | 设置非交互输出格式，支持 `text` 与 `stream-json`。仅可与 `--prompt` 一起使用，默认 `text` |
| `--yolo` | `-y` | 以 "Ask When Needed" 模式启动：常规修改和命令自动完成；高危操作、提问和计划仍会问你 |
| `--auto` | | 以 "Never Ask" 模式启动：所有操作和判断自动完成，只有 Plan 模式下的计划会等你审阅 |
| `--plan` | | 以 Plan 模式启动新会话，AI 会优先使用只读工具进行探索和规划 |
| `--skills-dir <dir>` | | 从指定目录加载 Skills，替换自动发现的用户和项目目录。可重复传入 |
| `--agent <name>` | | 以指定 Agent 作为 main agent 启动新会话。不能与 `--session`/`--continue` 同时使用 |
| `--agent-file <path>` | | 从 Markdown 文件加载自定义 Agent 并为新会话选中它。不可重复传入，也不能与 `--agent`、`--session` 或 `--continue` 同时使用 |
| `--add-dir <dir>` | | 仅为本次会话添加额外的工作目录。目录随会话保存，恢复会话时自动加载；恢复时传入则在已保存的目录之外追加。相对路径按当前工作目录解析。可重复传入 |
| `--worktree [name]` | `-w` | 在新建的 [Git worktree](../guides/worktrees.md) 中启动会话。省略名称时自动生成 |
| `--worktree-base <ref>` | | 指定新工作树的起始提交、分支或标签。须与 `--worktree` 一起使用 |

`-r` / `--resume` 是 `--session` 的隐藏别名；`--yes` 和 `--auto-approve` 是 `--yolo` 的隐藏别名，在帮助信息中不显示。隐藏标志 `--environment <id>` 让新会话绑定到已配置的远程环境，`--environment-cwd <path>` 覆盖该环境的工作目录（详见 [远程环境](../guides/remote-environment.md#kimi-environment-与-environment-cwd)）。

::: warning 注意
`--yolo` 会跳过普通工具调用的人工确认，包括文件写入和 Shell 命令执行，请只在受信任的工作目录下使用。Plan 模式的退出审批不会被 `--yolo` 跳过；Plan 模式下的 `Bash` 按普通放行规则处理。
:::

### flag 冲突规则

以下组合会在启动时被拒绝：

- `--continue` 与 `--session` 互斥——两者都表示 "恢复历史会话"
- `--yolo` 和 `--auto` 互斥——两种权限模式互斥
- `--prompt` 不能与 `--yolo`、`--auto` 或 `--plan` 同时使用——非交互模式固定使用 `auto` 权限
- `--output-format` 只能与 `--prompt` 一起使用
- `--stdin` 和 `--file` 只能与 `--prompt` 一起使用
- 行内 prompt 文本、`--stdin`、`--file` 三者互斥——每次只能指定一种 prompt 来源
- `--environment` 不能与 `--session`/`--continue` 组合——环境在会话创建时绑定，恢复会话时会自动还原已绑定的环境
- `--environment-cwd` 必须与 `--environment` 一起使用；两者都只在创建会话时生效，不能与 `--session`/`--continue` 组合
- `--worktree` 不能与 `--session`、`--continue` 或 `--environment` 组合
- `--worktree-base` 必须与 `--worktree` 一起使用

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

### 从标准输入或文件读取 prompt

prompt 较长或由其他命令生成时，可以只传 `-p` 而不写行内文本，改用 `--stdin` 或 `--file` 读取。Kimi 会把读取到的内容（包括换行）原样传给模型。

```sh
# 把其他命令的输出通过管道作为 prompt
git diff --staged | kimi -p --stdin

# 从文件读取 prompt
kimi -p --file ./prompts/review.md
```

行内文本、`--stdin` 和 `--file` 每次只能选一种。如果内容为空或只有空白字符，或者文件读取失败，Kimi 会向 `stderr` 输出错误并以非零退出码（程序结束时返回的状态码，`0` 表示成功）退出，不会向模型发起请求。

### 结构化输出

需要在脚本或 CI 中按字段解析结果时，加上 `--output-format stream-json`。此时 `stdout` 每行输出一个 JSON 对象，按发生顺序记录模型回复、工具调用、工具返回结果和结尾的会话提示；思考过程和工具进度仍只输出到 `stderr`。

```sh
# 输出完整 JSON 事件流
kimi -p "列出本次修改的文件" --output-format stream-json

# 配合 jq 提取最终回复正文
kimi -p "生成本次变更的 commit message" --output-format stream-json \
  | jq -r 'select(.role == "assistant" and .content != null and (.tool_calls | not)) | .content' \
  | tail -n 1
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
SID=$(printf '%s\n' "$RUN" | jq -r 'select(.type == "session.resume_hint") | .session_id')
kimi -S "$SID" -p "运行单测，如果有失败请一并修掉"
```

### 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 任务正常完成 |
| `1` | 命令行参数错误、模型鉴权未就绪或执行出错 |
| `3` | `kimi -p "/goal …"`：目标被阻塞 |
| `4` | `-S` / `-c` 指定的会话正被另一个进程占用 |
| `6` | `kimi -p "/goal …"`：目标暂停，或运行结束时仍未完成 |

## 子命令

`kimi` 提供以下子命令：`login`（非交互式登录）、`acp`（ACP IDE 模式）、`web`（前台运行本地 REST/WebSocket/web 服务并打开 web UI）、`doctor`（校验配置文件）、`config`（在密钥对模型脱敏的前提下查看或编辑配置）、`export`（导出会话）、`migrate`（迁移旧版数据）、`import-sessions`（导入 Claude Code 和 Codex 会话）、`upgrade`（检查更新）、`provider`（管理供应商）。

### `kimi login`

通过 RFC 8628 device-code 流程登录 Kimi Code OAuth，无需进入 TUI。命令会发起一次 device authorization 请求，将验证地址和用户码打印到 stderr，然后轮询直到浏览器侧完成授权。生成的 token 写入与 TUI `/login` 相同的本地位置，下次启动 `kimi` 时会自动加载。

```sh
kimi login
```

该子命令没有任何 flag。在轮询期间随时按 `Ctrl-C` 可取消登录；取消或失败时退出码为 `1`，成功为 `0`。

### `kimi acp`

把 Kimi Code CLI 切换到 ACP（Agent Client Protocol）模式，在标准输入/输出上以 JSON-RPC 形式与 IDE 对话，让编辑器直接驱动 kimi 的会话和工具调用。通常不需要手动运行——IDE 会把它作为子进程入口启动。配置方式见[在 IDE 中使用](../customization/ides.md)，技术细节见 [kimi acp 参考](./kimi-acp.md)。

```sh
kimi acp
```

### `kimi web`

在当前终端前台运行本地 Kimi 服务 —— 同一个进程同时挂载 REST + WebSocket API 与 web UI —— 并在服务就绪后用默认浏览器打开 web UI。命令收到 `SIGINT`、`SIGTERM` 或 `SIGHUP`（例如按 `Ctrl-C` 或关闭终端）时开始关闭。成功关闭时退出码为 `0`。清理失败时，即使关闭了服务日志，命令也会将错误写入 `stderr` 并以退出码 `1` 退出。关闭过程中再收到信号会立即退出，退出码为 `128` 加信号编号，例如再按一次 `Ctrl-C` 时为 `130`；两种情况下服务拉起的后台进程都会被结束。

服务运行时，`GET /api/v1/kap.md` 会返回当前版本的 KAP 接口说明，`GET /openapi.json` 会返回 REST OpenAPI 文档，`GET /asyncapi.json` 会返回本地 WebSocket 协议的 AsyncAPI 文档。在其他 Agent 中交互与交接会话见[与其他 Agent 协作](../customization/other-agents.md)。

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
| `--log-level <level>` | 按所选级别开启服务日志；默认不输出 |
| `--dangerous-bypass-auth` | 关闭所有 REST 与 WebSocket 路由的 bearer token 鉴权，使 web UI 无需 token 即可连接；仅用于可信网络或自有鉴权代理之后 |
| `--web-title <title>` | 自定义 web UI 的浏览器标签页标题；默认为工作区目录名 |
| `--no-open` | 就绪后不自动打开浏览器 |
| `--json` | 以机器可读模式启动：不自动打开浏览器，为当前进程生成一次性内存 token，就绪后向 `stdout` 输出单行 JSON，其中包含 `origin`、`ws_url`、`token`、`kimi_agent_protocol_version`；日志输出到 `stderr` |

`kimi web` 默认只绑定本机 loopback 地址，并在启动横幅中打印 bearer token；web UI 通过 URL 的 `#token=` 片段自动完成鉴权。

::: danger 警告
`--dangerous-bypass-auth` 会彻底关闭鉴权。任何能访问该端口的人都能完全控制你的会话、文件系统和 shell。请仅在可信网络或自有鉴权反向代理之后使用，用完后按 `Ctrl+C` 停止服务。
:::

#### `kimi server kill`

已废弃——仅用于停止 0.28.0 之前的 Kimi Code 版本启动的服务。那些版本可能在后台遗留服务进程，记录在 legacy 单实例锁文件 `~/.kimi-code/server/lock` 中；该命令先请求 `POST /api/v1/shutdown` 优雅退出，再对锁中记录的 pid 发 SIGTERM、必要时升级为 SIGKILL，并在确认进程退出后删除锁文件。`kimi web` 启动的服务在前台运行，直接用 `Ctrl+C` 停止即可。

#### `kimi web rotate-token`

生成新的持久化 bearer token（写入 `~/.kimi-code/server.token`），旧 token 立即失效。token 是整个 home 目录共享的，所有运行中的实例会在下一次鉴权校验时自动换用新 token，无需重启。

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

该子命令没有任何选项。旧名称 `kimi install-app` 仍可作为隐藏别名使用。在 TUI 中也可以通过斜杠命令 `/desktop`（别名 `/install-desktop`）打开同一页面。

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

在 [macOS 和 Linux 的 npm 全局安装](../guides/getting-started.md#检查-npm-安装的命令)中，`kimi doctor path` 按顺序查找 `PATH` 中的可执行文件，默认只读。第一个 `kimi` 指向这份安装时返回 `0`，否则返回 `1`。

使用入门指南中的恢复命令时，`doctor path --fix` 会核对 Bash 或 Zsh 中的 `kimi` 和 `kimi-legacy`。仅当终端与 PATH 一致、旧命令是标准的用户级 Python 启动器、下一条命令指向这份全局安装且备份名空闲时，才将旧入口保留为 `kimi-legacy`。切换后会再次核对两个命令。冲突时保留原文件。

`kimi upgrade` 和后台 npm 更新会在安装前检查写入位置，安装后核对版本和命令。在 macOS 和 Linux 上，它们不会移动 Python 启动器。

### `kimi config`

在文本交给模型之前，把 `config.toml` 和 `tui.toml` 中的密钥值脱敏。这是 `/update-config` 斜杠命令底层调用的 CLI 工具组，运行时不会启动 TUI。默认路径遵循非空的 `KIMI_CODE_HOME`（否则为 `~/.kimi-code`），与 `kimi doctor` 对两个文件的处理一致。

`draft` 会把密钥值替换为带编号的占位符 token（如 `"__KIMI_SECRET_a1b2c3_1__"`），覆盖范围包括：`api_key` 值、敏感请求头（`Authorization`、`X-Api-Key`，以及请求头表内键名含 `*Auth*` / `*Key*` 的值）、`env` 中的敏感值（键名含 `password`/`passwd`/`pwd`/`pass`、`secret`、`token`、`apikey` 等）、URL 密码和敏感查询或片段参数，以及常见的 token、私钥和 `Bearer` 格式。已在其它字段识别出的密钥值若在其他字符串或注释中重复出现，也会被一并替换。非密钥设置、`api_key_env`（环境变量名）、`oauth` 引用和非敏感请求头保持可见。该识别基于规则：不匹配上述键名或值特征的其他自定义字符串，不保证一定能识别出来。

| 命令 | 说明 |
| --- | --- |
| `kimi config draft [target]` | 在源文件旁写入脱敏候选 TOML 文件（权限 `0600`）和不含密钥值的本地元数据，不改动源文件 |
| `kimi config draft [target] --print` | 向标准输出（stdout）打印合法的脱敏 TOML，顶部带 `#` 注释形式的预览提示，不写任何文件 |
| `kimi config apply [target]` | 在本地内存中回填占位符、校验、备份并原子替换源文件 |

`[target]` 为 `config`（默认）或 `tui`。`config` 对应模型、供应商、权限、hooks 与运行时设置；`tui` 对应主题、语言、编辑器、通知与自动更新。

| 选项 | 所属子命令 | 说明 |
| --- | --- | --- |
| `--path <path>` | `draft`、`apply` | 与目标用户级 schema（`config.toml` 或 `tui.toml`）相同的其它源文件路径；支持相对路径和 `~/` 展开，默认路径解析为绝对路径 |
| `--candidate <path>` | `draft`、`apply` | 候选文件路径，默认为源文件旁的 `<name>-new.toml` |
| `--print` | `draft` | 输出带预览注释的只读视图，不写文件 |

`--path` 使用的校验与 `kimi doctor config [path]` 或 `kimi doctor tui [path]` 相同。它不能用于项目级 `.kimi-code/local.toml`（schema 不同，见[配置文件](../configuration/config-files.md)）、`mcp.json`（请用 `/mcp-config`）或管理策略文件（`policy.toml`、`config.d/*.toml`，属于只读管理策略）。企业下发管理策略时，即使文件写入成功，运行时生效值仍以管理策略为准。

手动在终端中操作时按以下步骤进行：

1. 运行 `kimi config draft config`（或 `kimi config draft tui`）。`draft` 会打印 `Masked draft:` 和 `Source:` 的绝对路径、用于辨认密钥的非密钥预览（如 `sk-...wxyz`，短密钥为 `********`），以及可直接复制的 `Validate:` 和 `Apply:` 完整命令行（已带上当前可执行文件前缀和加引号的绝对路径）。
2. 只编辑候选文件，然后运行打印出来的 `Validate:` 行（即对候选文件执行 `doctor`）。想保留的现有密钥对应的 `__KIMI_SECRET_...__` token 保持不动；在本次草稿内复用 token 可让多处共用同一把密钥；把 token 换成新值则是轮换密钥。切勿把预览文本（`sk-...wxyz`）写进文件、编造 token 编号，或混入旧草稿的 token。
3. 运行打印出来的 `Apply:` 行。`apply` 会打印只含键路径的变更摘要（`+`、`-`、`~`，不含值）、备份路径、用于本地恢复的 `Restore from backup:` `cp` 命令，以及重载命令（`config` 用 `/reload`，`tui` 用 `/reload-tui`）。

安全行为：

- 源文件 TOML 解析失败时，`draft` 拒绝执行且不修改任何文件。如果候选路径已存在、但不是 `draft` 为同一目标和源文件生成的有效草稿（缺少有效元数据或元数据不匹配），`draft` 也会拒绝覆盖。候选路径是符号链接、或与源文件/当前 `config.toml`/`tui.toml` 相同（含软链接或目录别名指向同一文件）时同样拒绝。遇到拒绝时请换一个新的 `--candidate` 路径，不要直接删除用户的文件。
- `apply` 要求存在 `draft` 写入的 `.mask.json` 元数据，并在改动源文件前拒绝未知 token、旧草稿 token、留在注释里的 token、非法 TOML 或不符合 schema 的还原结果。错误信息会对已知密钥值做脱敏。
- `apply` 开始时会检查源文件哈希，在替换文件前还会再次重读并核对源文件哈希。若源文件中途被外部修改，退出码为 `1`，不会覆盖外部修改，并保留候选文件供参考（重新运行 `draft` 会基于当前源文件和全新 token 集合生成候选，应把旧的非密钥修改在新候选上重做，不要复用旧占位符）。
- 备份使用排他创建（`config.toml.YYYYMMDD-HHMMSS.bak`，重名追加 `.bak.1` 等），从不覆盖旧备份。原文件权限保持不变（新文件为 `0600`）。若源路径是符号链接，`apply` 原子更新其指向的目标文件并保留链接本身。
- 成功后的候选文件与 `.mask.json` 清理按尽力而为处理：删除失败时，`apply` 会在输出中给出 `Cleanup warning` 并在标准错误里列出残留路径，不会静默吞掉。如果应用后发现误删（例如摘要里出现了意料之外的 `-`），可在本地运行打印出的 `Restore from backup:` `cp` 命令恢复——它只复制文件字节，不会把密钥打印到对话里。

CLI 工具可达性与 `/update-config`：`/update-config` 需要会话的 shell 环境能调用带 `kimi config` 子命令的 `kimi` CLI（在 `PATH` 上，或位于 `$HOME/.kimi-code/bin/kimi`）。部分内嵌宿主环境（例如 `PATH` 上没有 `kimi` 的 VS Code 或 ACP shell）或远端 shell 可能没有它。此时 `/update-config` 会停下且不会读取原始 `config.toml`，改为建议交互式命令或手动修改方式，不会退回去读取明文密钥。在远程环境中，shell 命令在远端主机执行，`/update-config` 会先与你确认要改哪台主机的配置。

```sh
# 只读查看：脱敏 TOML 加 # 预览注释，不写文件
kimi config draft --print

# 在会话里运行 /update-config 走引导流程：自动定位 CLI 工具并在全流程保持密钥脱敏，完成后按提示执行 /reload
```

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

### `kimi migrate`

将旧版 kimi-cli 的本地数据迁移到 kimi-code，包括历史会话和配置文件。默认会提示你选择迁移内容。如果要再次导入会话，请先查看[如何保护导入后新增的消息](../guides/migration.md#如何迁移)。

```sh
kimi migrate
```

### `kimi import-sessions`

把最近的 Claude Code 和 Codex 会话导入为普通的 Kimi Code 会话。命令会打开一个交互式页面：选择最近 15 天（默认）或最近 30 天，然后查看进度和汇总。在 TUI 中用 `/import-sessions` 打开的是同一个页面。

```sh
kimi import-sessions
```

- 每次最多导入最新的 100 个会话；已导入过的会话会被跳过。
- 没有提问的会话、子代理会话，以及 `codex exec` 等非交互运行不会列出。原项目目录已不存在的会话、仍在写入的会话，以及经过 fork 或从之前消息重新开始的 Codex 会话会被跳过，并在汇总中说明。
- 默认从 `~/.claude` 和 `~/.codex` 读取会话；设置 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME` 可改为其他位置。原始会话文件不会被修改。

导入后的会话包含哪些内容，见[从 Claude Code 和 Codex 导入会话](../guides/sessions.md#从-claude-code-和-codex-导入会话)。

### `kimi upgrade`

立即检查最新版本并展示更新提示，选择操作后退出。也可以使用别名 `kimi update`。

```sh
kimi upgrade [-y]
```

对全局 npm、pnpm、yarn、bun 安装，`kimi upgrade` 会展示更新选项；选择 `Install update now` 后运行对应的前台安装命令。对 native 安装（含 Windows），会在前台下载并校验新二进制，并在下次启动时替换生效。当前安装方式无法自动升级时，改为打印手动更新命令。传入 `-y, --yes` 可跳过确认提示，直接安装更新。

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

包含五个动作：

#### `kimi provider add <url>`

从自定义 registry（`api.json`）批量导入所有供应商。命令会拉取 registry，把它的地址和密钥存进 `[provider_registries.<id>]`，再为每个条目创建指向它的 `[providers.<id>]` 和 `[models.<alias>]`，使 TUI 下次启动时自动刷新同一 registry 下的供应商和模型。用同一个地址再次导入时复用这一项，传了 `--api-key` 就替换其中的密钥。当 registry 条目声明了 `env` 字段时，命令会打印一条提示，指明声明的变量名——想用就在 `config.toml` 里给这个 registry 条目设置 `api_key_env`，详见[平台与模型](../configuration/providers.md)。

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

```sh
kimi provider remove acme
```

#### `kimi provider list`

按行打印每个已配置的供应商，含类型、模型数量、来源。加 `--json` 可输出原始的 `providers` 和 `models` 表，便于程序化处理。

```sh
kimi provider list
kimi provider list --json | jq '.providers | keys'
```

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
