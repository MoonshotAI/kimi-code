# 内置工具

内置工具是 Kimi Code CLI 随核心引擎提供的工具集，无需安装 MCP server 即可使用。Agent 在每次对话中会根据任务需要自动选择并调用这些工具；用户可以通过权限审批界面查看每次工具调用的细节。

与 MCP 工具相比，内置工具由运行时直接管理，生命周期与会话绑定，无需外部进程。两者都遵循统一的审批机制：**只读类工具**（如 `Read`、`Grep`、`Glob`）默认自动放行，**写入与执行类工具**（如 `Write`、`Edit`、`Bash`）默认需要用户审批。"Ask When Needed" 模式下普通工具调用的审批会被跳过，但 Plan 模式下的退出审批不受影响。

## 文件类

文件类工具负责读取、写入、搜索本地文件系统，是代码分析和修改任务的基础工具。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `Read` | 自动放行 | 读取文本、图片或视频文件 |
| `Write` | 需审批 | 创建或覆盖文件 |
| `Edit` | 需审批 | 精确字符串替换 |
| `Grep` | 自动放行 | 基于 ripgrep 的全文搜索 |
| `Glob` | 自动放行 | 按 glob 模式查找文件 |

**`Read`** 接受文件路径（`path`），可以指向文本、图片或视频文件，也可以是当前会话的 `kimi-file://` 附件。读取文本文件时，还接受可选的 `line_offset`（起始行号，支持负数从末尾倒数）、`column_offset`（正向读取时，起始行内从 0 开始的位置）、`n_lines`（请求读取的源文件行数）和 `max_chars`（结果的字符上限，包含行号和状态信息）；这四个参数对图片和视频不生效。省略 `n_lines` 时向文件末尾读取。默认上限和调用可申请的最大值都是 100,000 字符，单次调用还会在估算 token 数达到最大值的四分之一（默认 25,000）时停止，因此中文等非 ASCII 字符较多的文本每次返回的字符更少；两个值都可通过 [`read` 配置](../configuration/config-files.md#read) 修改。如果调用指定了范围（带 `n_lines` 或负的 `line_offset`），而 `max_chars` 之内放得下的行仍超过 token 上限，`Read` 会返回错误并建议一个放得下的范围，而不是只返回其中一部分；只被 `max_chars` 截短的范围仍会返回一页内容并附带 `Next Read` 参数。字符数和列偏移按显示文本的 JavaScript 字符串长度计算，列偏移不包含行号前缀：常见字母和汉字各计 1，许多 emoji 计 2。

`Read` 优先返回完整行，结果不会再被通用工具输出限制缩短。除非一次就返回了整个文件且没有需要说明的情况，否则内容后面会附带状态信息。如果单独一行也无法在一页中容纳，工具会返回片段，并在状态中说明列范围及 `Next Read` 参数，无需提高额度即可继续读取。拼接同一行的片段时不要额外插入换行。一行只返回部分内容时，仍会计入剩余的 `n_lines` 范围，直到行尾返回为止。非法列偏移会明确报错，不会跳过内容。

尾读优先返回请求范围中较新的完整行。如果连一条完整行都无法容纳，结果会给出未读范围的正向 `Next Read` 参数；`column_offset` 不能与负数 `line_offset` 同时使用。续读位置针对文件的当前内容，文件变化后应重新读取。如果尾读提示读取期间文件发生变化，请基于更新后的文件重试。10 MiB 以内的 UTF-16 LE/BE 文件会先尝试严格解码；失败后，`Read` 会将损坏序列替换为 `�` 并返回可读文本，同时在每一页提示发生了有损解码、文本可能与原文不同。告警也计入字符额度；有效文件中原本就有的 `�` 不会触发告警。

当 `path` 指向图片或视频时，只要当前模型支持对应输入（`image_in` / `video_in`），`Read` 会把它作为多模态内容发给模型，文件大小上限为 100 MB。读图会无损保存原图，并在发送前按当前模型的接收方式适配：内嵌发送时压缩到 `max_edge_px` 与 `read_byte_budget` 以内，文件上传发送时（例如 Kimi 模型）仅在超出 `max_edge_px` 时按比例缩小（见 [`image` 配置](../configuration/config-files.md#image)）。无法安全解码的图片在不超过供应商单图内嵌上限时会按原图发送；若超出发送限制或压缩后仍超出限制，原图不会被发送，而是提示模型先裁剪或创建更小的副本再读取。需要查看大图局部细节时，Agent 会用 `Bash` 或图像处理工具把局部裁成单独文件再读取。使用 Kimi 模型时，单次请求中所有视频的总时长上限为 500 秒（包含历史消息中的视频），超出时较早的视频会被省略并提示先裁剪或分段；读取长视频前建议先用 `ffmpeg` 等工具切出不超过上限的片段。

**`Write`** 接受 `path`、`content` 和可选的 `mode`（`overwrite` 或 `append`，默认覆盖）。缺失的父目录会自动创建；`append` 模式将内容追加到文件末尾，不自动添加换行。写入已存在的文件（无论 `overwrite` 还是 `append` 模式）要求本会话中先用 `Read` 读过该文件——若文件自上次读取后在磁盘上发生变化，写入会被拒绝；新建文件不受此限。

**`Edit`** 接受 `path`、`old_string`（要替换的精确文本）和 `new_string`（替换后的文本）。默认只替换唯一一处匹配，若文件中存在多处相同内容会报错并提示使用 `replace_all: true`。`old_string` 与 `new_string` 不能相同。目标文件必须在本会话中先用 `Read` 读过；若文件自读取后在磁盘上发生变化，编辑会被拒绝。

**`Grep`** 调用 ripgrep 搜索文件内容，支持正则表达式（`pattern`）、搜索路径（`path`）、文件类型过滤（`type`，如 `ts`、`py`）、glob 过滤（`glob`）和输出模式（`output_mode`：`files_with_matches` / `content` / `count_matches`，默认 `files_with_matches`）。`content` 模式支持上下文行（`-A`、`-B`、`-C`）、忽略大小写（`-i`）、行号（`-n`，默认 true）、跨行匹配（`multiline`）。所有模式支持 `offset` + `head_limit` 分页，`head_limit` 默认 250、传 0 表示不限；`files_with_matches` 按修改时间从新到旧排列，其余模式按文件路径排列，因此文件没有变化时可以连续翻页。`glob` 的写法与下文的 `Glob` 一致：`*.ts` 匹配任意深度，`src/**/*.ts` 这类带斜杠的模式相对于 `path`，以 `!` 开头表示排除。`.env`、私钥等敏感文件会被自动过滤；`include_ignored=true` 可搜索被 `.gitignore` 忽略的文件，但敏感文件仍保持过滤。

**`Glob`** 按 glob 模式（`pattern`）在指定目录（`path`，默认工作目录）中匹配文件，结果按修改时间倒序排列，默认返回 100 条。默认尊重 `.gitignore`、`.ignore` 和 `.rgignore`，结果会说明有多少个匹配的文件被排除。如果 `path` 或模式开头直接写出了被忽略的目录，如 `node_modules/react/**`，则会搜索该目录；设置 `include_ignored=true` 可在所有位置包含被忽略的文件，但敏感文件和 `.git` 等版本控制目录仍会被过滤。支持 `*.{ts,tsx}` 这类花括号模式，也允许宽泛通配符模式。

使用 `offset`（默认 0）和 `head_limit`（默认 100）对匹配路径分页；有更多结果时，工具会给出下一页的 offset。设置 `head_limit: 0` 可取消条数限制，但字符上限仍然有效：达到上限时，页面会在完整路径处结束，并给出下一页的 offset。较大的页面会保存到文件，Agent 可用 `Read` 读取。每次调用都会重新搜索当前文件系统，因此文件变化可能导致跨页结果移动。超时、目录无法读取或输出采集上限仍可能造成搜索不完整；结果会提示这些情况，增加 offset 无法恢复尚未收集的路径。

在媒体读取并入 `Read` 之前创建的会话，恢复后仍保留独立的 **`ReadMediaFile`** 工具（默认自动放行）及其可选的 `region`、`full_resolution` 图片细节参数。新会话中的媒体读取都经过 `Read`，因此为 `ReadMediaFile` 编写的[权限规则](../configuration/config-files.md#permission)和 [Hook](../customization/hooks.md) 匹配规则应改为匹配 `Read`。

## Shell

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `Bash` | 需审批 | 执行 Shell 命令 |

**`Bash`** 是权限要求最严格的工具，也是功能最通用的工具。参数：

- `command`（必填）：要执行的 Shell 命令
- `cwd`：工作目录
- `timeout`：超时时间（毫秒）；前台默认 60 秒、最长 5 分钟
- `run_in_background`：是否以后台任务运行；后台任务默认无超时（传入 `timeout` 秒数可设置后台限时，最长 24 小时）
- `description`：后台任务描述，`run_in_background=true` 时必填

前台模式会阻塞当前轮次，直到命令结束或超时；命令运行期间，TUI 会把 stdout 和 stderr 流式显示在正在运行的 `Bash` 工具卡片中。前台命令超时后会转为后台任务继续运行而非终止（后台默认无超时）。如需给后台任务设置默认超时，可通过 [`bash_task_timeout_s`](../configuration/config-files.md#background) 配置秒数（缺省或 `0` = 无超时）。后台模式立即返回任务 ID，任务结束时自动通知 Agent。每次执行都会在子进程环境中注入当前会话的 `KIMI_CODE_SESSION_ID` 与所属工作区的 `KIMI_CODE_WORKSPACE_ID`。stdin 始终被关闭，交互式命令会立即收到 EOF。任务被停止或命中显式配置的后台超时时采用两阶段终止策略（SIGTERM → 5 秒宽限期 → SIGKILL），确保进程可靠结束。在 macOS 和 Linux 上，命令用 `&` 或 `nohup` 留下的进程可以在会话期间继续运行，关闭、归档或删除会话以及退出 Kimi Code 时会以同样的方式结束；把 [`keep_alive_on_exit`](../configuration/config-files.md#background) 设为 `true` 可保留它们。Windows 平台默认使用 Git Bash。

### Windows 路径处理

在 Windows 上，`Bash` 通过 Git Bash 运行；Git Bash 是 POSIX 兼容环境（使用 Unix 风格的命令和路径），并非 PowerShell。向 `tar` 等 POSIX 程序传递路径时，应使用 POSIX 风格；否则 Windows 盘符前缀可能会被当作远程路径（`host:path`）解析。

```sh
# 在 Git Bash 中使用 POSIX 风格路径。
tar -cf /e/work/archive.tar sample.txt

# 不要将 Windows 盘符路径传给 tar 等 POSIX 程序。
# 它可能被当作远程路径，并报错：
# "tar: Cannot connect to E: resolve failed"。
tar -cf E:\work\archive.tar sample.txt
```

如需 Windows 原生路径行为或 PowerShell 专用语法，请显式调用 PowerShell，而不要假设 `Bash` 在 PowerShell 中运行。

## 网络类

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `WebSearch` | 自动放行 | 网络搜索 |
| `FetchURL` | 自动放行 | 获取指定 URL 的内容 |

**`WebSearch`** 接受 `query`（搜索词）。需要宿主提供搜索实现，未注入时不会出现在工具列表中。

**`FetchURL`** 接受单个 `url` 参数，返回页面内容。对 HTML 页面，宿主会提取正文而非返回完整 HTML；纯文本或 Markdown 页面直接透传。同样需要宿主注入实现。每次调用的总超时时间为 30 秒，覆盖重定向、响应正文读取和回退抓取。

这两个网络工具始终从运行 Kimi Code 的机器发起请求，即使会话绑定了 [远程环境](../guides/remote-environment.md)——请求不会从目标环境出网。

## Plan 模式

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `ExitPlanMode` | 自动放行（需用户确认计划） | 退出 Plan 模式并提交计划 |

Plan 模式是一种受约束的工作状态，只能由用户打开（`Shift-Tab` 或 `/plan`），Agent 没有进入它的工具。打开后主 Agent 的 `Write` 与 `Edit` 只允许写入当前的计划文件（子 Agent 不受此限制），`TaskStop`、`CronCreate` 和 `CronDelete` 被完全拦截。其余工具（包括 `Bash` 和 MCP 工具）仍按当前权限规则处理，各权限模式下的表现见 [Plan 模式](../guides/interaction.md#plan-模式)。

**`ExitPlanMode`** 读取当前计划文件内容，在任何权限模式下都将计划呈现给用户审批，之后退出 Plan 模式。可选参数 `options` 允许 Agent 提供 1–3 个备选方案（每项含 `label` 与 `description`，`label` 最长 80 字符），供用户在审批时选择；`label` 不能重复，也不能使用 `Approve`、`Reject`、`Reject and Exit`、`Revise` 等保留词。

## 状态管理

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `TodoList` | 自动放行 | 管理任务待办列表 |

**`TodoList`** 在多步骤操作中维护一份可见的子任务列表，状态存储在 Agent 会话内。`todos` 参数接受一个数组，每项含 `title` 和 `status`（`pending` / `in_progress` / `done`）；省略 `todos` 则仅查询当前列表，传入空数组则清空列表。

## 协作类

协作类工具负责 Agent 间协作、用户交互和 Skill 调用。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `Agent` | 自动放行 | 派生 subagent 执行子任务 |
| `AgentSwarm` | 自动放行；仅在 swarm mode 中可用 | 启动基于 item 的 subagent，或恢复已有 subagent |
| `AskUserQuestion` | 自动放行 | 向用户提问以获取结构化输入 |
| `NotifyUser` | 自动放行 | 在轮次进行中向用户展示一条简短的进展更新 |
| `Skill` | 自动放行 | 调用已注册的 inline Skill |

**`Agent`** 将子任务委托给 subagent 执行。

| 参数 | 是否必填 | 说明 |
| --- | --- | --- |
| `prompt` | 必填 | 完整任务描述 |
| `description` | 必填 | 3–5 个词的简短说明 |
| `subagent_type` | 可选 | subagent 类型，默认 `coder` |
| `resume` | 可选 | 要恢复的已有 Agent ID，与 `subagent_type` 互斥 |
| `run_in_background` | 可选 | 默认 false |
| `model` | 可选 | 通过系统提醒告知的 [subagent 模型池](../configuration/config-files.md#subagent-模型池) 别名；未配置模型池或 `resume` 时传入会报错 |

未传入 `model` 时，subagent 自动绑定池中唯一的候选；候选有 2 个及以上时必须传入 `model`。未配置模型池时，subagent 一律继承调用方模型。

Agent 任务默认 2 小时超时，可通过 `config.toml` 的 `[subagent] timeout_ms` 或 `KIMI_SUBAGENT_TIMEOUT_MS` 环境变量配置。设为 `0` 表示不限制时间。使用 `kimi -p` 启动的 print 模式默认不限制时间。

前台模式下，父 Agent 等待 subagent 完成再继续。后台模式立即返回任务 ID，完成时通过合成 User 消息自动回到 main agent。subagent 在完成前被停止、超时或失败时，父 Agent 仍会收到它在这次运行中已写出的文字，并标注为未完成。

多个前台 `Agent` 调用在同一步运行时，TUI 会合并展示，并为每个 subagent 显示运行、等待、完成或失败状态以及已耗时长。subagent 体系细节见 [Agent 与 subagent](../customization/agents.md)。

**`AgentSwarm`** 可以从共享的 `prompt_template` 和 `items` 数组启动 subagent，也可以通过 `resume_agent_ids` 恢复已有 subagent，或在一次调用中同时使用两者。本工具仅在开启 swarm mode 后运行，可输入 `/swarm` 或将 [`KIMI_CODE_SWARM`](../configuration/env-vars.md#运行时开关) 设为真值让新会话默认进入。swarm mode 未开启时，调用会被拒绝，不会启动任何 subagent。

| 参数 | 是否必填 | 说明 |
| --- | --- | --- |
| `prompt_template` | 启动新 subagent 时必填 | 必须包含 <code v-pre>{{item}}</code> 占位符的模板 |
| `items` | 启动新 subagent 时必填 | 每个 item 替换占位符并启动一个新的 subagent |
| `resume_agent_ids` | 可选 | 要恢复的已有 subagent，可与 `items` 同时使用 |
| `subagent_type` | 可选 | 所有新启动 subagent 使用的类型，默认 `coder` |
| `model` | 可选 | 新启动 subagent 使用的 [subagent 模型池](../configuration/config-files.md#subagent-模型池) 别名；未配置模型池时传入会报错 |

未传入 `model` 时，新启动的 subagent 自动绑定池中唯一的候选；候选有 2 个及以上时必须传入 `model`。未配置模型池时则继承调用方模型。恢复的 subagent 保持其原有模型。未传 `items` 时传入 `model` 会报错。

不传 `resume_agent_ids` 时，本工具要求至少 2 个 item；传入时可以恢复 1 个或多个已有 subagent。本工具最多支持 128 个 subagent，会等待全部 subagent 完成并返回聚合报告。

每个 subagent 默认 2 小时超时，可通过 `config.toml` 的 [`[swarm] timeout_ms`](../configuration/config-files.md#swarm) 或 `KIMI_CODE_SWARM_TIMEOUT_MS` 环境变量配置。设为 `0` 表示不限制时间。使用 `kimi -p` 启动的 print 模式默认不限制时间。超时的 subagent 会被中止，并在聚合报告中标记为失败。

在 TUI 中，前台 swarm 会在输入框上方显示实时 `Agent swarm` 进度面板。若一次模型响应调用 `AgentSwarm`，该调用必须是响应中的唯一工具调用。如需运行多个 swarm，应先调用一个并等待结果，再调用下一个；若单个模板可以覆盖这些工作，也可以合并为一个 swarm。

swarm mode 开启期间，`AgentSwarm` 会自动放行。权限规则只能按工具名 `AgentSwarm` 匹配，不支持 `AgentSwarm(swarm)` 这类参数模式。

`AgentSwarm` 先启动 1 个 subagent，让后续请求可以复用已缓存的提示词前缀。它首次收到模型流式输出时立即启动第 2 个；若提前失败则立即启动后续 subagent；若 10 秒内未收到输出也未结束，则在第 10 秒启动第 2 个。之后每 700 毫秒再启动 1 个。即使在预热期间遇到供应商限流，`AgentSwarm` 也会切换到重试调度。

将 `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` 设为正整数可限制同时运行的 subagent 数量，不设置则不限制。若设置为非正整数的值，本次 `AgentSwarm` 调用会立即失败。

**`AskUserQuestion`** 以结构化多选题的形式向用户提问，适用于需要消歧或选择方案的场景。`questions` 参数接受 1–4 道题，每道题需提供 `question`（以 `?` 结尾）、`options`（2–4 个选项，每项含 `label` 和 `description`）以及可选的 `header`（最多 12 字符）和 `multi_select`（默认 false）。系统自动附加 "其他" 选项。在 Kimi Code for VS Code 中，包含多道题的提问支持 Back 导航，并在题目之间切换时保留已选择或自定义的答案。`background` 为 true 时启动后台问题任务并立即返回任务 ID；问题在本轮结束后仍保持待答，用户作答后答案会以通知形式直接送回 Agent。宿主未实现交互式提问能力时返回失败提示，Agent 应改为在文本回复中直接提问。

**`NotifyUser`** 让 main agent 和 subagent 在不结束本轮的情况下发布进展更新。每条更新包含 `title`（可选，一行简短标题，在空间有限的地方单独显示）和 `message`（用轻量 Markdown 写的详细内容）。只有工具成功返回并确认已展示后，更新才会显示；失败、中断或被关闭开关抑制的调用不会显示，对话中的工具调用记录会保留实际展示结果。重要发现仍须写入最终回复或 subagent 的最终汇报。

在 TUI 中，更新按 Agent 分组显示在输入框上方的 `Updates` 面板里。按 `Ctrl-N`（全屏模式下也可以单击面板）浏览更新。面板在轮次结束后折叠，并在下一次 main agent 轮次开始时重置。

在桌面端和 Web UI（`kimi web`）中，每条更新以进展行的形式出现在对话里，显示其标题，点击可展开阅读正文。

该功能在各端均为实验性功能且默认关闭，并按宿主档案分开保存开关状态（`kimi` 与 `kimi web` 共用 `[experimental.cli]`，桌面端使用 `[experimental.desktop]`），互不覆盖：在 TUI 或 `kimi web` 中，可在 `/lab` 或设置 > 实验室中打开 **NotifyUser tool** / **进展更新**、在 `config.toml` 中写入 `[experimental.cli] notify_user = true`，或设置 `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`；在桌面端中，可在设置 > 实验室中打开 **进展更新**，或在 `config.toml` 中写入 `[experimental.desktop] notify_user = true`。更改仅对之后新建的会话生效；关闭状态下创建的会话不会提供该工具，也不会包含相关提示词指导。

已有会话的通知工具可用性和提示词保持不变，重新打开会话后也一样。关闭功能会隐藏进展展示；已有的 `NotifyUser` 调用仍正常结束，并返回更新未展示的说明。重新开启后，已具有该工具的会话恢复展示；如果会话是在关闭状态下创建的，需要新建会话才能使用进展更新。

**`Skill`** 允许 Agent 主动调用已注册的 inline 类型 Skill。接受 `skill`（Skill 名称）和可选的 `args`（附加参数文本）。只有 `type = "inline"` 的 Skill 能通过此工具调用；`disableModelInvocation: true` 的 Skill 会被拒绝。Skill 体系细节见 [Agent Skills](../customization/skills.md)。

## 后台任务

后台任务工具用于管理通过 `Bash`、`Agent` 或 `AskUserQuestion` 启动的后台任务。任务进入终止状态时会自动把状态和输出（不超过 2 KB 时直接内联原文，否则给出已保存的输出路径；问题任务则直接送回答案）送回 Agent；使用 `TaskList` 枚举当前任务，使用 `TaskOutput` 读取增量输出或在当前轮次内等待结果。上下文压缩（compaction）后，Agent 会收到一条提醒，列出仍在运行的后台任务。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `TaskList` | 自动放行 | 列出后台任务 |
| `TaskOutput` | 自动放行 | 读取后台任务的增量输出，或等待后台任务结束 |
| `TaskStop` | 需审批 | 停止正在运行的后台任务 |

**`TaskList`** 返回后台任务列表，包含 `task_id`、状态、描述、可读的 `Wall time`（已耗时）、ISO 格式的 `started_at`（结束后含 `ended_at`）以及 `output_size_bytes`。可选参数 `active_only`（默认 true，仅列出运行中的任务）和 `limit`（默认 20，取值范围 1–100；超出时会附总数提示）。

**`TaskOutput`** 立即读取后台任务的输出，或等待任务结束、超时或收到 steer 消息。`timeout` 以秒为单位，范围为 0–1500（最多 25 分钟）。省略 `timeout` 或传 `0` 时必须指定 `task_id`。任务仍在运行时会立即返回快照（`output_status: snapshot`）。

指定 `task_id` 后，首次预览在 `[new_output]` 中显示日志末尾最多 32 KiB 的内容，还可能在 `[earlier_context]` 中附上紧邻这段内容的前几行。后续读取在 `[new_output]` 中显示新增内容的末尾最多 32 KiB，并可能在 `[old_output]` 中重复显示已读的内容。两种上下文各自最多 20 行、4 KiB。

超时不会报错，结果会列出仍在运行的任务。等待超时或被打断时，仍会返回指定任务的最新输出。要查看省略的内容，请用 `Read` 分页读取 `output_path` 指向的完整日志。再次调用 `TaskOutput` 不会补发省略的内容。

不传 `task_id` 且 `timeout` 为正数时，调用时正在运行的任意一个任务结束就会返回。如果当前没有运行中的任务，调用会立即返回。

**`TaskStop`** 接受 `task_id` 和可选的 `reason`（默认 `Stopped by TaskStop`），返回任务状态。对已结束的任务也能安全调用。停止后台子代理后，用同一个 `task_id` 调用 `TaskOutput`，可查看子代理已经写出的文字。此时的文字会标注为未完成。如果用户要求继续这项工作，把 `Agent` 启动时返回的 `agent_id` 传给 `Agent` 的 `resume` 参数。

在终端中，Agent 在正数 `timeout` 的 `TaskOutput` 等待期间按 `Enter` 会将消息注入当前轮次，等待开始时已在队列中的消息也会被自动注入。如果队列中有 Shell 命令或 Skill，则不会自动投递，队列和新输入仍排队到轮次结束。按 `Ctrl-S` 可手动将编辑器和队列中的非 Shell 输入注入当前轮次。在 Agent 读取之前，注入的文字保持淡色；如果消息因轮次中断转入后续轮次，淡色会持续到后续轮次开始。后台任务继续运行，完成后仍会自动通知。

## 定时任务

定时任务工具允许 Agent 把一段 prompt 在未来某个时间重新注入到当前会话——既可以是一次性提醒，也可以是按 cron 周期触发的任务（定期巡检、每日报表、部署监控等）。计划绑定到会话，用 `kimi --session` 恢复会话后仍然有效，但不会带入全新的会话。单个会话最多保留 50 个生效中的定时任务。设置 `KIMI_DISABLE_CRON=1` 可整体禁用，详见[环境变量](../configuration/env-vars.md#运行时开关)。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `CronCreate` | 需审批 | 安排一个在未来时刻触发的 prompt |
| `CronList` | 自动放行 | 列出已安排的定时任务 |
| `CronDelete` | 需审批 | 取消已安排的定时任务 |

**`CronCreate`** 接受 `cron`（用户本地时区下标准的 5 段 cron 表达式：`minute hour day-of-month month day-of-week`）、`prompt`（触发时要注入的文本，UTF-8 上限 8 KB）以及可选的 `recurring`（默认 `true`；传 `false` 表示一次性提醒，触发后自动删除）。成功时返回 8 位 16 进制 `id`、人类可读的 `humanSchedule`（如 `every 5 minutes`）和 `nextFireAt`（下次触发时间的 ISO 时间戳）。

为避免整批用户在整点同时触发，调度器会做确定性抖动：周期任务向后偏移 `min(周期的 10%, 15 分钟)`；一次性任务若恰好落在 `:00` 或 `:30` 则向前提前最多 90 秒。如果调度器错过了若干触发时刻（如笔记本合盖），唤醒后只会触发一次，prompt 会包裹在 `<cron-fire>` 信封里并附带 `coalescedCount`。周期任务存活超过 7 天后会以 `stale="true"` 做最后一次触发后自动删除；想继续保留时，再次调用 `CronCreate` 即可。

**`CronList`** 是只读工具，不接受任何参数。为每个生效中的任务返回一条记录，字段包括 `id`、`cron`、`humanSchedule`、`nextFireAt`、`recurring`、`ageDays` 和 `stale`。记录用 `---` 分隔，按调度时间排列。

**`CronDelete`** 只接受一个 `id`。对周期任务，未来所有触发立即停止；对一次性任务，挂起的那次触发会被取消。已触发的一次性任务会自动删除，因此对已触发过的一次性任务调用 `CronDelete` 会返回 `No cron job with id ...`。删除不可撤销，需要还原时只能再次 `CronCreate`。`CronDelete` 在 Plan 模式下同样会被拦截。

## 下一步

- [Agent 与 subagent](../customization/agents.md) — `Agent` 工具的调度机制与上下文隔离
- [Hooks](../customization/hooks.md) — 在工具调用前后触发本地脚本
- [斜杠命令](./slash-commands.md) — TUI 内置控制命令速查
- [远程环境](../guides/remote-environment.md) — 创建时绑定环境与声明式环境配置
