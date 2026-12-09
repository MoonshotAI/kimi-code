# 内置工具

内置工具是 Kimi Code CLI 随核心引擎提供的工具集，无需安装 MCP server 即可使用。Agent 在每次对话中会根据任务需要自动选择并调用这些工具；用户可以通过权限审批界面查看每次工具调用的细节。

与 MCP 工具相比，内置工具由运行时直接管理，生命周期与会话绑定，无需外部进程。两者都遵循统一的审批机制：**只读类工具**（如 `Read`、`Grep`、`Glob`）默认自动放行，**写入与执行类工具**（如 `Write`、`Edit`、`Bash`）默认需要用户审批。"Ask When Needed" 模式下普通工具调用的审批会被跳过，但 Plan 模式下的退出审批不受影响。

## 文件类

文件类工具负责读取、写入、搜索本地文件系统，是代码分析和修改任务的基础工具。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `Read` | 自动放行 | 读取文件内容（文本，或以多模态内容读取图片与视频） |
| `Write` | 需审批 | 创建或覆盖文件 |
| `Edit` | 需审批 | 精确字符串替换 |
| `Grep` | 自动放行 | 基于 ripgrep 的全文搜索 |
| `Glob` | 自动放行 | 按 glob 模式查找文件 |
| `RepoMap` | 自动放行 | 列出仓库子树中由 git 跟踪的路径 |
| `Memory` | 需要审批 | 搜索并管理 `~/.kimi-code/memory` 下的 markdown 记忆 |
| `Knowledge` | 需审批 | 搜索并维护当前项目的本地知识库 |
| `Workflow` | 需要审批 | 在后台运行多阶段 agent 工作流 |
| `lsp` | 需审批 | 通过语言服务器做语义导航（实验性） |
| `MemoryGraph` | 需要审批 | 读写实验性关联记忆 |

**`Read`** 接受文件路径（`path`）以及可选的 `line_offset`（起始行号，支持负数从末尾倒数）、`column_offset`（正向读取时，起始行内从 0 开始的位置）、`n_lines`（请求读取的源文件行数）和 `max_chars`（结果的字符上限，包含行号和状态信息）。省略 `n_lines` 时向文件末尾读取。默认上限与单次调用可申请的最大值都是 100,000 字符，并且单次调用还会在估算 token 数达到上限的四分之一时停止（默认约 25,000），因此中文等非 ASCII 字符较多的文本每次返回的字符更少；这两个值都可通过 [`read` 配置](../configuration/config-files.md#read) 修改。当调用指定了范围（使用 `n_lines` 或负数 `line_offset`），而在 `max_chars` 内容纳的行仍然超出 token 上限时，`Read` 会返回一个建议范围内可读行数的错误，而不是只返回其中一部分；只被 `max_chars` 截断的范围仍会返回带有 `Next Read` 参数的一页。字符数和列偏移按显示文本的 JavaScript 字符串长度计算，列偏移不包含行号前缀：常见字母和汉字各计 1，许多 emoji 计 2。

`Read` 优先返回完整行，结果不会再被通用工具输出限制缩短。除非整份文件完整返回且没有需要说明的内容，否则正文之后会附带状态块。如果单独一行也无法在一页中容纳，工具会返回片段，并在状态中说明列范围及 `Next Read` 参数，无需提高额度即可继续读取。拼接同一行的片段时不要额外插入换行。一行只返回部分内容时，仍会计入剩余的 `n_lines` 范围，直到行尾返回为止。非法列偏移会明确报错，不会跳过内容。

尾读优先返回请求范围中较新的完整行。如果连一条完整行都无法容纳，结果会给出未读范围的正向 `Next Read` 参数；`column_offset` 不能与负数 `line_offset` 同时使用。续读位置针对文件的当前内容，文件变化后应重新读取。如果尾读提示读取期间文件发生变化，请基于更新后的文件重试。10 MiB 以内的 UTF-16 LE/BE 文件会先尝试严格解码；失败后，`Read` 会将损坏序列替换为 `�` 并返回可读文本，同时在每一页提示发生了有损解码、文本可能与原文不同。告警也计入字符额度；有效文件中原本就有的 `�` 不会触发告警。

图片与视频文件会以多模态内容发送给模型（上限 100 MB），需要当前模型具备对应的视觉能力（`image_in` / `video_in`）。默认读图会按配置的模型限制压缩；`region` 可按原图坐标全保真查看局部区域，`full_resolution` 在文件不超过单图字节预算时跳过降采样。如果自动压缩无法安全满足限制，工具会返回错误且不发送原图，并提示模型先创建更小的副本再读取。

**`Write`** 接受 `path`、`content` 和可选的 `mode`（`overwrite` 或 `append`，默认覆盖）。缺失的父目录会自动创建；`append` 模式将内容追加到文件末尾，不自动添加换行。写入已存在的文件（无论 `overwrite` 还是 `append` 模式）要求本会话中先用 `Read` 读过该文件——若文件自上次读取后在磁盘上发生变化，写入会被拒绝；新建文件不受此限。

**`Edit`** 接受 `path`、`old_string`（要替换的精确文本）和 `new_string`（替换后的文本）。默认只替换唯一一处匹配，若文件中存在多处相同内容会报错并提示使用 `replace_all: true`。`old_string` 与 `new_string` 不能相同。目标文件必须在本会话中先用 `Read` 读过；若文件自读取后在磁盘上发生变化，编辑会被拒绝。

**`Grep`** 调用 ripgrep 搜索文件内容，支持正则表达式（`pattern`）、搜索路径（`path`）、文件类型过滤（`type`，如 `ts`、`py`）、glob 过滤（`glob`）和输出模式（`output_mode`：`files_with_matches` / `content` / `count_matches`，默认 `files_with_matches`）。`content` 模式支持上下文行（`-A`、`-B`、`-C`）、忽略大小写（`-i`）、行号（`-n`，默认 true）、跨行匹配（`multiline`）。所有模式支持 `offset` + `head_limit` 分页，`head_limit` 默认 250、传 0 表示不限。`.env`、私钥等敏感文件会被自动过滤；`include_ignored=true` 可搜索被 `.gitignore` 忽略的文件，但敏感文件仍保持过滤。

**`Glob`** 按 glob 模式（`pattern`）在指定目录（`path`，默认工作目录）中匹配文件，结果按修改时间倒序排列，默认返回 100 条。默认尊重 `.gitignore`、`.ignore` 和 `.rgignore`；设置 `include_ignored=true` 可包含构建产物等被忽略的文件，但敏感文件仍会被过滤。支持 `*.{ts,tsx}` 这类花括号模式，也允许宽泛通配符模式。

使用 `offset`（默认 0）和 `head_limit`（默认 100）对匹配路径分页；有更多结果时，工具会给出下一页的 offset。设置 `head_limit: 0` 可取消条数限制，但字符上限仍然有效：达到上限时，页面会在完整路径处结束，并给出下一页的 offset。较大的页面会保存到文件，Agent 可用 `Read` 读取。每次调用都会重新搜索当前文件系统，因此文件变化可能导致跨页结果移动。超时、目录无法读取或输出采集上限仍可能造成搜索不完整；结果会提示这些情况，增加 offset 无法恢复尚未收集的路径。

**`RepoMap`** 列出当前仓库中由 git 跟踪的路径，取自 HEAD 的记录。参数：`path`（可选的路径前缀，按仓库根目录给出；若在仓库根下没有匹配项，也会再按工作目录尝试）和 `depth`（在 `path` 之下展开的层数——depth 1 返回直接子项，depth 2 返回子项的子项，以此类推，默认 3）。输出是 git 的原始路径清单，因此反映的是已提交的目录树，而不是工作目录里未跟踪或被忽略的文件。输出有上限，超出时最后一行会说明还有多少条路径未列出。该工具是实验性的，只有开启 `git_memory` 实验开关后才可用，并且只有当前工作目录位于 git 仓库内时才可用。

**`MemoryGraph`** 读写实验性关联记忆。它把你写入的内容记录为原子单元，学习它们之间的关联，并在每轮把相关记忆注入上下文。操作：

- `write`：记录一条笔记。它会被切成原子单元，并与相似的内容建立关联。
- `recall`：返回与 `query` 线索相关的原子和概念。
- `pin` / `forget`：把某个原子或概念标记为重要（不衰减），或连同它的关联一起从召回中移除（被遗忘的原子会留下墓碑供历史召回查看）。
- `list` / `export`：查看记忆内容，或把全部内容写到工作目录下的 `memory-export.json`。
- `replay`：重新巩固被推翻的记忆，优先级高的先做。
- `propose` / `approve`：提议一条记忆法典规则，然后批准写入法典文件。
- `label`：用你写的标签替换概念的生成标签。
- `reconsolidate`：把新证据写回到一条已被召回的记忆；当证据与它矛盾时，旧记忆被覆盖而不是删除。
- `audit` / `stats` / `explain`：查看审计日志、统计数量，以及一次召回为什么召回了这些内容。
- `rebuild`：重放所有笔记，从头重建图。

写入默认针对当前项目；`scope: "global"` 记录跨项目生效的内容，读取默认同时查两个 scope。只有开启 `associative_memory` 实验开关后该工具才可用。

**`Memory`** 搜索并管理 `~/.kimi-code/memory/` 下的 markdown 记忆，按 scope 组织：`global`（跨项目知识）、`project`（按仓库为键，重新克隆或移动后仍然有效）和 `session`。操作：`search`（全文；未给 `scope` 时覆盖所有项目和会话）、`read`、`write`（默认 `project`，绝不写入你指定的 scope 之外）、`list`、`delete`、`log`（memory 仓库的最近提交，新的在前）和 `revert`（按 `log` 给出的完整 `sha` 回滚一次提交；短 sha 会被拒绝，调用返回前会重新同步搜索索引）。

开启 `git_memory` 实验开关后，`write` 额外要求正文引用一个真实提交——一个 7–40 位的十六进制字符串，且能被工作目录或 memory 仓库里的 `git cat-file` 解析——并且写入和删除都会提交到该仓库，`log` 与 `revert` 因此才有意义。当 `associative_memory` 实验开关关闭时该工具可用。

**`Knowledge`** 操作当前项目的本地知识库——编码规范、陷阱、架构决策和工作流规则。每轮开始前它会被自动查询以注入相关规范，而它的操作让你直接维护：`search`（按查询、文件路径或标签）、`add`（记录你在工作中发现的规范或陷阱）、`confirm`（把 AI 学到的条目升级为已确认）和 `reject`（移除错误或过时的条目）。它用于项目特有的规则，不用于通用知识、单次会话的偏好，或 `AGENTS.md` 里已有的内容。

**`Workflow`** 运行多阶段编排的 agent 工作流。`run` 启动一个——用 `name` 指定已注册的工作流，或用内联 `script`——并立即返回 `run_id`，结果在工作流结束时以通知送达；脚本默认有 30 分钟的截止时限，从启动算起、覆盖整个脚本，`deadline_ms` 可为单次运行调高或调低。`status` 查看进度，`wait` 阻塞到运行结束，`cancel` 停止它。

**`lsp`** 在文件的某个位置执行一次 Language Server Protocol 操作，并把结果以文本返回：`goToDefinition`、`findReferences`、`goToImplementation` 和 `hover`。位置从 1 开始计数（第 1 行是第一行，character 1 是该行的第一个 UTF-16 码元），文件必须在当前会话工作区内。需要在 `[lsp]` 配置小节里为该文件的扩展名配置语言服务器；没有时会返回如何配置的说明。该工具是实验性的，只在启用 `lsp` 实验开关后注册。

## 会话历史

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `session_query` | 需审批 | 搜索历史会话、追溯 fork 谱系 |

**`session_query`** 搜索本工作区自己的会话历史。仅主 agent 可用，接受一个 `operation`：

- `session_search` —— 跨本工作区的会话做全文搜索。`query` 是字面短语，不是查询语法；结果按最强匹配事件给会话排序，并附上有界的片段。过滤条件：`session_ids`、`created_at_from` / `created_at_to`（含端点的 ISO 8601）、`parent_session_ids`、`include_root_sessions`、`availability`（`live` / `persisted`），以及事件范围 `event_seq_from` / `event_seq_to` / `event_time_from` / `event_time_to` / `event_types`。
- `event_search` —— 在单个会话的事件内做全文搜索；省略 `session_id` 表示当前会话。查询语义相同，可选 `seq_from` / `seq_to` / `time_from` / `time_to` / `event_types` 范围。
- `session_trace` —— 单个会话的 fork 谱系（省略 `session_id` 表示当前会话）：祖先链与后代树。

每次调用最多返回 20 条；缩小查询范围或增加过滤条件以找到更多。

## Shell

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `Bash` | 需审批 | 执行 Shell 命令 |
| `PowerShell` | 需审批 | 原生执行 PowerShell 脚本（仅 Windows） |
| `run_code` | 需审批 | 在隔离子进程中运行 TypeScript/JavaScript 程序 |

**`Bash`** 是权限要求最严格的工具，也是功能最通用的工具。参数：

- `command`（必填）：要执行的 Shell 命令
- `cwd`：工作目录
- `timeout`：超时时间（秒）；前台默认 60 秒、最长 5 分钟
- `run_in_background`：是否以后台任务运行；后台默认 10 分钟超时（print 模式 `kimi -p` 下默认无超时）
- `description`：后台任务描述，`run_in_background=true` 时必填
- `disable_timeout`：后台任务是否取消超时限制

前台模式会阻塞当前轮次，直到命令结束或超时；命令运行期间，TUI 会把 stdout 和 stderr 流式显示在正在运行的 `Bash` 工具卡片中。前台命令超时后默认不会被终止，而是转为后台任务继续运行（受 600 秒默认后台超时约束）；如需恢复超时即终止的行为，将 `[task]` 的 [`bash_auto_background_on_timeout`](../configuration/config-files.md#task) 设为 `false`。600 秒的默认后台超时可通过 [`bash_task_timeout_s`](../configuration/config-files.md#task) 配置（`0` = 无超时），且在 print 模式（`kimi -p`）下默认无超时。后台模式立即返回任务 ID，任务结束时自动通知 Agent。每次执行都会在子进程环境中注入当前会话的 `KIMI_CODE_SESSION_ID` 与所属工作区的 `KIMI_CODE_WORKSPACE_ID`。stdin 始终被关闭，交互式命令会立即收到 EOF。任务被停止或后台超时时采用两阶段终止策略（SIGTERM → 5 秒宽限期 → SIGKILL），确保进程可靠结束。Windows 上 shell 的解析顺序（内置 bash 载荷 `kimi shells provision --bash`、自动探测 Git Bash 或 MSYS2 bash，以及 `KIMI_SHELL_PATH` 覆盖项）见[环境变量](../configuration/env-vars.md)。Windows 上的 bash 调用会在 `PATH` 前注入 `/usr/local/bin:/usr/bin:/bin`，确保 MSYS2/Git Bash 工具始终可用。

**`PowerShell`**（仅 Windows）以独立的 PowerShell 进程执行脚本——不经 bash 中转——因此非 ASCII 文本（含中文）的输出也始终是干净的 UTF-8。需要执行 PowerShell 脚本、或处理注册表、服务、winget 等 Windows 原生任务时，用它代替在 `Bash` 里调用 `powershell.exe` / `pwsh`。参数与 `Bash` 一致（`command`（必填）、`cwd`、`timeout`、`run_in_background`、`description`、`disable_timeout`），前台/后台超时默认值也相同。脚本以单个编码载荷传入，引号转义无需操心；每次调用都是全新的非交互进程（`-NoProfile -NonInteractive`）。可执行文件的解析顺序（含 `KIMI_PWSH_PATH` 覆盖项与内置 pwsh 载荷 `kimi shells provision --pwsh`）见[环境变量](../configuration/env-vars.md)。

**`run_code`** 在隔离子进程中运行 TypeScript/JavaScript 程序，并返回其控制台输出和完成值。参数：`code`（必填；程序体作为 async 函数执行，因此顶层 `await` 和 `return` 都可用）和 `timeout_ms`（默认 `30000`，取值 `1000` 到 `120000`）。每次调用都会启动全新的子进程——调用之间不保留任何状态——子进程受内存上限约束。完成值必须可 JSON 序列化；函数、类和循环引用结构会失败。该子进程是软隔离边界，不是安全沙箱：对模型编写的代码要与 Bash 命令同信任级别对待；纯计算、数据转换和不需要 shell 特性的解析任务，优先用它而不是 Bash。

## 网络类

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `WebSearch` | 自动放行 | 网络搜索 |
| `FetchURL` | 自动放行 | 获取指定 URL 的内容 |

**`WebSearch`** 接受 `query`（搜索词）。需要宿主提供搜索实现，未注入时不会出现在工具列表中。

**`FetchURL`** 接受单个 `url` 参数，返回页面内容。对 HTML 页面，宿主会提取正文而非返回完整 HTML；纯文本或 Markdown 页面直接透传。同样需要宿主注入实现。每次调用的总超时时间为 30 秒，覆盖重定向、响应正文读取和回退抓取。

## Plan 模式

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `ExitPlanMode` | 自动放行（需用户确认计划） | 退出 Plan 模式并提交计划 |

Plan 模式是一种受约束的工作状态：进入后 `Write` 与 `Edit` 只允许写入当前的计划文件，`TaskStop`、`CronCreate`、`CronDelete` 被完全拦截。其余工具（包括 `Bash`）仍按当前权限规则处理。

**`ExitPlanMode`** 读取当前计划文件内容，在任何权限模式下都将计划呈现给用户审批，之后退出 Plan 模式。可选参数 `options` 允许 Agent 提供 1–3 个备选方案（每项含 `label` 与 `description`，`label` 最长 80 字符），供用户在审批时选择；`label` 不能重复，也不能使用 `Approve`、`Reject`、`Reject and Exit`、`Revise` 等保留词。

## Spec 模式

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `EnterSpecMode` | 自动放行 | 进入 Spec 模式 |
| `ExitSpecMode` | 自动放行（需用户确认规格） | 提交规格预审并启动 spec-goal 运行 |
| `SpecSubmitForReview` | 自动放行 | 在 spec-goal 运行中提交实现，触发独立验收 |

Spec 模式在动代码之前先就书面契约达成一致。它与 Plan 模式的差别在于留下的东西：plan 是每个会话的临时草稿，而 spec 是一组写进**你的仓库**里 `specs/<id>/` 的文档，会随代码一起提交，并被之后的会话和同事再次读到。

Spec 模式是一种受约束的工作状态：进入后写入被限制在当前 spec 目录内，`TaskStop`、`CronCreate`、`CronDelete` 被完全拦截——因为它们会改动超出本次 spec 生命周期的任务。其余工具（包括 `Bash`）仍按当前权限规则处理。解析后落在 spec 目录之外的写入（包括通过软链接绕过）都会被拒绝。

Spec 模式要求三份文档，任何一份缺失或为空时 `ExitSpecMode` 都会被拒绝：

- `requirements.md` —— 做什么：目标、面向谁、边界，以及明确不在范围内的部分。
- `design.md` —— 怎么做：具体方案、约束，以及被否决的替代方案。
- `tasks.md` —— 怎么验证：拆分到可完成、可独立检查的粒度，每项带 `Covers:` 与 `Verify:` / `Pass:` / `Evidence:` / `Report:` 验收细节。

第四份文件 `progress.md` 是记录实施进度的工作笔记。它可选，且**永远不会**阻塞 `ExitSpecMode`；它是留给下一个读这份 spec 的人的。

**`EnterSpecMode`** 不接受任何参数，进入成功后返回工作流指引及 spec 目录路径。已在 Spec 模式时再次进入会被拒绝。

**`ExitSpecMode`** 先校验验收结构并运行独立预审，再把三份文档呈现给用户审批。预审有 blocking 时直接返回 findings，不弹审批框。驳回审阅会保持 Spec 模式开启，让 Agent 继续修订；"Reject and Exit" 则在未获批准的情况下直接关闭 Spec 模式。可选参数 `options` 的用法与 `ExitPlanMode` 完全一致——1–3 个备选方案供用户选择，唯一性与保留词规则相同。预审由一个可见的 `draft-reviewer` 子代理执行：它的思考、工具调用和结果会实时显示在一张 agent 卡片里，输入框上方另有一行当前阶段；取消本轮即可中止它。

审批通过会**冻结**三份文档，并启动一个持久化的 **spec-goal** 运行。运行会跨轮次自动推进 `tasks.md`，把进度写进 `progress.md`，不会停下来询问是否继续。当 Agent 认为全部 requirement 与 task 都已满足时，调用 `SpecSubmitForReview`，提交覆盖每个 task id 的 Markdown 验收报告。一个全新的只读 `spec-verifier` 会重新跑验收命令并检查仓库；只有通过才完成运行。失败时返回缺失项并继续。`/spec resume` 在阻塞条件解除后恢复运行；`/spec off` 取消运行或丢弃 blocked 运行。

在「完全自动」模式下，spec 会完成预审并自动批准，不弹交互审阅框；但会明确告知 Agent：用户并未批准它，spec-goal 运行仍会启动。

## Goal 模式

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `CreateGoal` | 自动放行 | 启动一个跨轮次持续推进的目标 |
| `GetGoal` | 自动放行 | 读取当前目标 |
| `SetGoalBudget` | 自动放行 | 为当前目标设置硬性预算 |
| `UpdateGoal` | 自动放行 | 修改当前目标的状态 |

**`CreateGoal`** 启动一个运行时跨多个轮次持续推进的持久目标。只在用户明确要求开始目标或自主推进某个结果时调用，或宿主的目标收集提示要求创建时调用——不要用于问候、普通问题或没有可检验终态的请求。请求含糊时，先向用户询问缺失的完成判据；如果已提醒措辞含糊或有风险、用户仍坚持，则照常创建。`objective` 应简洁，较长的任务描述用文件路径引用。已存在目标时创建会失败；只有用户明确想放弃当前目标时才传 `replace: true`。

**`GetGoal`** 读取当前目标：目标、完成判据、状态、各预算的剩余量，以及停止后的终态原因。没有当前目标时返回 `{ "goal": null }`。

**`SetGoalBudget`** 为当前目标设置硬性预算，且只在用户明确给出时设置（「20 轮后停止」「最多用 50 万 token」「30 分钟内完成」）。不要自己编造上限，也不要为「花点时间」这类含糊措辞设置。复合时间先换算成单一单位：「2 小时 3 分钟」→ `value: 123, unit: "minutes"`。

**`UpdateGoal`** 设置当前目标的状态。`active` 在用户明确要求继续处理时恢复已暂停或已阻塞的目标；`complete` 与 `blocked` 结束自主工作。不要只因为完成了某一片工作就调用它——`complete` 或 `blocked` 之后，在下一条消息里写出完成总结或阻塞原因。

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
| `AgentSwarm` | 自动放行；仅在 swarm mode 中运行 | 启动基于 item 的 subagent，或恢复已有 subagent |
| `AskUserQuestion` | 自动放行 | 向用户提问以获取结构化输入 |
| `NotifyUser` | 自动放行 | 在轮次进行中向用户展示一条简短的进展更新 |
| `Skill` | 自动放行 | 调用已注册的 inline Skill |

**`Agent`** 将子任务委托给 subagent 执行。必填参数：`prompt`（完整任务描述）和 `description`（3–5 个词的简短说明）。可选参数：`subagent_type`（默认 `coder`）、`resume`（恢复已有 Agent 的 ID，与 `subagent_type` 互斥）、`run_in_background`（默认 false）和 `model`（通过系统提醒告知的 [subagent 模型池](../configuration/config-files.md#subagent-模型池) 别名；未配置模型池或 `resume` 时传入会报错）。未传入时 subagent 绑定池的 `default_model`；未配置模型池时，subagent 一律继承调用方模型。Agent 任务默认 2 小时超时，可通过 `config.toml` 的 `[subagent] timeout_ms`（`0` = 无超时，或 `KIMI_SUBAGENT_TIMEOUT_MS` 环境变量）配置，且在 print 模式（`kimi -p`）下默认无超时。前台模式下父 Agent 等待 subagent 完成再继续；后台模式立即返回任务 ID，完成时通过合成 User 消息自动回到 main agent。subagent 在完成前被停止、超时或失败时，父 Agent 仍会收到它在这次运行中已写出的文字，并标注为未完成。多个前台 `Agent` 调用在同一步运行时，TUI 会合并展示，并为每个 subagent 显示运行、等待、完成或失败状态以及已耗时长。subagent 体系细节见 [Agent 与 subagent](../customization/agents.md)。

**`AgentSwarm`** 可以从共享的 `prompt_template` 和 `items` 数组启动 subagent，也可以通过 `resume_agent_ids` 恢复已有 subagent，或在一次调用中同时使用两者。它仅在 swarm mode 开启时运行，且只有你可以开启 swarm mode（例如通过 `/swarm`，或将 [`KIMI_CODE_SWARM`](../configuration/env-vars.md#运行时开关) 环境变量设为真值使新建会话默认进入 swarm mode）；swarm mode 关闭时，该调用会被拒绝，不会启动任何 subagent。模板必须包含 `{{item}}` 占位符；每个 item 会替换该占位符，并启动一个新的 subagent。传入 `subagent_type` 可以指定整个 swarm 中所有新启动的 subagent 使用的 profile；省略时默认使用 `coder`。传入 `model` 可以让新启动的 subagent 运行在 [subagent 模型池](../configuration/config-files.md#subagent-模型池) 别名上（未配置模型池时传入会报错）。未传入时新启动的 subagent 绑定池的 `default_model`；未配置模型池时则继承调用方模型。恢复的 subagent 保持其原有模型，未传 `items` 时传入 `model` 会报错。不传 `resume_agent_ids` 时，本工具要求至少 2 个 item；传入 `resume_agent_ids` 时，可以恢复 1 个或多个已有 subagent。本工具最多支持 128 个 subagent，会等待全部 subagent 完成，并返回聚合报告。每个 subagent 默认 2 小时超时，可通过 `config.toml` 的 [`[swarm] timeout_ms`](../configuration/config-files.md#swarm)（`0` = 无超时，或 `KIMI_CODE_SWARM_TIMEOUT_MS` 环境变量）配置，且在 print 模式（`kimi -p`）下默认无超时；超时的 subagent 会被中止，并在聚合报告中标记为失败。在 TUI 中，前台 swarm 会在输入框上方显示实时 `Agent swarm` 进度面板。若一次模型响应调用 `AgentSwarm`，该调用必须是该响应中的唯一工具调用；如需运行多个 swarm，应先调用一个 `AgentSwarm` 并等待结果，再调用下一个，若单个模板可以覆盖这些工作，也可以合并为一个 swarm。在 `manual` 权限模式下，未处于 swarm mode 时调用 `AgentSwarm` 会触发审批，除非已有权限规则允许；swarm mode 已开启时，`AgentSwarm` 本身会自动放行。权限规则只能按工具名 `AgentSwarm` 匹配，不支持 `AgentSwarm(swarm)` 这类参数模式。默认情况下，本工具会逐步提升并发且不设上限（立即启动 5 个 subagent，之后每 700 毫秒再启动 1 个）；将 `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` 设为正整数可限制该阶段同时运行的 subagent 数量，不设置则表示不限制。若设置为非正整数的值，本次 AgentSwarm 调用会立即失败。

**`AskUserQuestion`** 以结构化多选题的形式向用户提问，适用于需要消歧或选择方案的场景。`questions` 参数接受 1–4 道题，每道题需提供 `question`（以 `?` 结尾）、`options`（2–4 个选项，每项含 `label` 和 `description`）以及可选的 `header`（最多 12 字符）和 `multi_select`（默认 false）。系统自动附加"其他"选项。在 Kimi Code for VS Code 中，包含多道题的提问支持 Back 导航，并在题目之间切换时保留已选择或自定义的答案。`background` 为 true 时启动后台问题任务并立即返回任务 ID；问题在本轮结束后仍保持待答，用户作答后答案会以通知形式直接送回 Agent。宿主未实现交互式提问能力时返回失败提示，Agent 应改为在文本回复中直接提问。

**`NotifyUser`** 让 main agent 和 subagent 在不结束本轮的情况下发布进展更新。每条更新包含 `title`（可选，一行简短标题，在空间有限的地方单独显示）和 `message`（用轻量 Markdown 写的详细内容）。只有工具成功返回并确认已展示后，更新才会显示；失败、中断或被关闭开关抑制的调用不会显示，对话中的工具调用记录会保留实际展示结果。重要发现仍须写入最终回复或 subagent 的最终汇报。

在 TUI 中，更新显示在输入框上方的 `Updates` 面板里，每个来源一个标签页：main agent 在最前，之后是每个发布过更新的 subagent，以其 Agent 类型命名。按 `Ctrl-N` 聚焦面板，用 `←`/`→` 切换标签页，用 `↑`/`↓` 翻阅该标签页的更新，按 `Esc` 退出。未聚焦时，面板始终跟随最新一条更新。轮次结束后，面板折叠为一行摘要，显示当前更新的标题；下一次 main agent 轮次开始时清空。新会话、`/clear` 和重新打开会话时，面板从空白开始。

在桌面端和 Web UI（`kimi web`）中，每条更新以进展行的形式出现在对话里，显示其标题，点击可展开阅读正文。

该功能默认关闭。如需开启，可设置 `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`、在 `config.toml` 中写入 `[experimental] notify_user = true`，或在 TUI 的 `/experiments` 或桌面端和 Web UI 设置的实验室中打开；仅对之后新建的会话生效。关闭状态下创建的会话不会提供该工具，也不会包含相关提示词指导。

已有会话的通知工具可用性和提示词保持不变，重新打开会话后也一样。关闭功能会隐藏面板并停用其快捷键；已有的 `NotifyUser` 调用仍正常结束，并返回更新未展示的说明。重新开启后，已具有该工具的会话恢复展示；如果会话是在关闭状态下创建的，需要新建会话才能使用进展更新。在 `/experiments` 中仅修改这个开关不会重载会话。

**`Skill`** 允许 Agent 主动调用已注册的 inline 类型 Skill。接受 `skill`（Skill 名称）和可选的 `args`（附加参数文本）。只有 `type = "inline"` 的 Skill 能通过此工具调用；`disableModelInvocation: true` 的 Skill 会被拒绝。嵌套调用深度上限 3 层。Skill 体系细节见 [Agent Skills](../customization/skills.md)。

## 后台任务

后台任务工具用于管理通过 `Bash`、`Agent` 或 `AskUserQuestion` 启动的后台任务。任务进入终止状态时会自动把状态和已保存的输出路径（问题任务则直接送回答案）送回 Agent；如需提前检查进度，使用 `TaskOutput`；如果下一步必须等待某个任务的结果，使用 `WaitFor` 在当前轮次内等待。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `TaskList` | 自动放行 | 列出后台任务 |
| `TaskOutput` | 自动放行 | 查看后台任务的输出 |
| `TaskStop` | 需审批 | 停止正在运行的后台任务 |
| `WaitFor` | 自动放行 | 等待后台任务结束 |

**`TaskList`** 返回后台任务列表。可选参数 `active_only`（默认 true，仅列出运行中的任务）和 `limit`（默认 20，取值范围 1–100）。

**`TaskOutput`** 根据 `task_id` 返回任务状态与输出。内联预览最多包含最近 32 KB 的内容；完整日志保存在磁盘上，工具会一并返回 `output_path` 并提示通过 `Read` 分页读取。该调用始终是非阻塞的——立即返回当前快照，任务完成会通过自动通知送达。

**`TaskStop`** 接受 `task_id` 和可选的 `reason`（默认 `Stopped by TaskStop`）。对已处于终止状态的任务也能安全调用。停止的是 subagent 任务时，结果还会附上它停止前已写出的文字（标注为未完成）和它的 agent ID，可通过 `Agent` 继续这项工作。

**`WaitFor`** 把当前轮次挂起，直到后台任务结束、超时或有新输入注入当前轮次。参数：`timeout`（必填，单位秒，上限 90）和可选的 `task_id`。不传 `task_id` 时，调用时刻运行中的任意一个后台任务结束即返回；当前没有运行中的后台任务时立即返回。超时不是错误——结果会列出仍在运行的任务，Agent 可以再次等待，也可以先处理其他工作。新消息会提前结束本次等待。

在终端中，Agent 等待期间按 `Enter` 会将消息注入当前轮次，等待开始时已在队列中的消息也会被自动注入。如果队列中有 Shell 命令或 Skill，则不会自动投递，队列和新输入仍排队到轮次结束。按 `Ctrl-S` 可手动将编辑器和队列中的非 Shell 输入注入当前轮次。在 Agent 读取之前，注入的文字保持淡色；如果消息因轮次中断转入后续轮次，淡色会持续到后续轮次开始。后台任务继续运行，完成后仍会自动通知。已通过 `WaitFor` 汇报结果的任务不会再推送自动完成通知。

## 定时任务

定时任务工具允许 Agent 把一段 prompt 在未来某个时间重新注入到当前会话——既可以是一次性提醒，也可以是按 cron 周期触发的任务（定期巡检、每日报表、部署监控等）。计划绑定到会话，用 `kimi --session` 恢复会话后仍然有效，但不会带入全新的会话。单个会话最多保留 50 个生效中的定时任务。设置 `KIMI_DISABLE_CRON=1` 可整体禁用，详见[环境变量](../configuration/env-vars.md#运行时开关)。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `CronCreate` | 需审批 | 安排一个在未来时刻触发的 prompt |
| `CronList` | 自动放行 | 列出已安排的定时任务 |
| `CronDelete` | 需审批 | 取消已安排的定时任务 |

**`CronCreate`** 接受 `cron`（用户本地时区下标准的 5 段 cron 表达式：`minute hour day-of-month month day-of-week`）、`prompt`（触发时要注入的文本，UTF-8 上限 8 KB）以及可选的 `recurring`（默认 `true`；传 `false` 表示一次性提醒，触发后自动删除）。成功时返回 `id`（新任务为 26 位 ULID；旧版本写入的 8 位 16 进制 id 仍被接受）、人类可读的 `humanSchedule`（如 `every 5 minutes`）和 `nextFireAt`（下次触发时间的 ISO 时间戳）。

为避免整批用户在整点同时触发，调度器会做确定性抖动：周期任务向后偏移 `min(周期的 10%, 15 分钟)`；一次性任务若恰好落在 `:00` 或 `:30` 则向前提前最多 90 秒。如果调度器错过了若干触发时刻（如笔记本合盖），唤醒后只会触发一次，prompt 会包裹在 `<cron-fire>` 信封里并附带 `coalescedCount`。周期任务存活超过 7 天后会以 `stale="true"` 做最后一次触发后自动删除；想继续保留时，再次调用 `CronCreate` 即可。

**`CronList`** 是只读工具，不接受任何参数。为每个生效中的任务返回一条记录，字段包括 `id`、`cron`、`humanSchedule`、`nextFireAt`、`recurring`、`ageDays` 和 `stale`。记录用 `---` 分隔，按调度时间排列。

**`CronDelete`** 只接受一个 `id`。对周期任务，未来所有触发立即停止；对一次性任务，挂起的那次触发会被取消。已触发的一次性任务会自动删除，因此对已触发过的一次性任务调用 `CronDelete` 会返回 `No cron job with id ...`。删除不可撤销，需要还原时只能再次 `CronCreate`。`CronDelete` 在 Plan 模式下同样会被拦截。

## 动态工具加载

当前模型声明 `dynamically_loaded_tools` 能力时，被标记为 `deferred: true` 的 MCP 服务器工具不会进入顶层工具列表，而是按需加载。本工具只在该模式下存在，详见 [MCP — 按需加载工具](../customization/mcp.md#按需加载工具)。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `select_tools` | 自动放行 | 按精确名称加载被延迟的 MCP 工具，或在名称未知时按能力搜索 |

`select_tools` 接受 `names`（要加载的精确工具名）或 `query`（在所有可加载工具中按能力搜索）之一。搜索只返回候选，因此需要再用精确名称调用一次，工具才可被调用。可加载的名称来自系统上下文里最新一条 `<tools_added>` / `<tools_removed>` / `<tools_relevant>` 公告。

## GitHub

GitHub 工具直连 GitHub REST API，Agent 因此可以开 PR、读 diff、整理 issue，你不用离开终端。这些工具**只在配好 token 时**才出现在工具列表里——在 `config.toml` 的 `[github]` 段设置 `token`，或导出 `GITHUB_TOKEN` / `GH_TOKEN`，详见[配置文件](../configuration/config-files.md#github)。没有 token 时，下面这些工具一个都不存在，Agent 也无从访问 GitHub。

要把工具指向 GitHub 企业版（GitHub Enterprise Server）实例而不是 GitHub 公网 API，用 `base_url`（`config.toml` 的 `[github]` 段）或 `GITHUB_API_URL`。

下面「只读」表里的工具全部自动放行，和 `Read`、`FetchURL` 一样；「写入」表里的工具除自动模式外都需要你审批，包括那些只添加一条评论的工具。

**只读** —— 26 个工具，自动放行：

| 工具 | 说明 |
| --- | --- |
| `GitHubGetRepo` | 仓库元信息（描述、默认分支、star 数、可见性） |
| `GitHubListBranches` | 列出仓库的分支 |
| `GitHubListCommits` | 列出仓库的提交，可按分支/sha 或路径过滤 |
| `GitHubGetCommit` | 单个提交，含 diff 统计与变更文件 |
| `GitHubGetFileContents` | 文件或目录列表；文件内容以 base64 编码放在 `content` 字段里 |
| `GitHubGetRef` | 取 Git 引用（分支或 tag 的头），形如 `heads/main` 的引用名返回当前 SHA |
| `GitHubListIssues` | 列出仓库的 issue（不含 PR，除非与搜索配合使用），可按状态和标签过滤 |
| `GitHubGetIssue` | 按编号取单个 issue |
| `GitHubListIssueComments` | 列出 issue 或 PR 的评论 |
| `GitHubListPRs` | 列出仓库的 PR |
| `GitHubGetPR` | 按编号取单个 PR |
| `GitHubGetPRDiff` | 取 PR 的 unified diff |
| `GitHubGetPRFiles` | 列出 PR 改动的文件 |
| `GitHubListPRReviewComments` | 列出 PR 的 review 评论（行内代码评论） |
| `GitHubSearchCode` | 跨仓库搜索代码，支持 `repo:owner/name`、`path:`、`language:` 等限定符 |
| `GitHubSearchRepos` | 搜索仓库，支持 `language:`、`stars:>100`、`user:` 等限定符 |
| `GitHubSearchIssues` | 搜索 issue 和 PR，支持 `repo:`、`is:pr`、`author:`、`state:` 等限定符 |
| `GitHubListWorkflowRuns` | 列出仓库的 GitHub Actions workflow run |
| `GitHubGetRepoTree` | 递归列出仓库文件树（路径、类型、大小、SHA），无需克隆仓库 |
| `GitHubListPRCommits` | 列出 PR 中的提交 |
| `GitHubGetCheckRuns` | 列出某个 commit ref 的 CI check run（每个 check 的状态与结论） |
| `GitHubListWorkflowRunJobs` | 列出某次 GitHub Actions workflow run 的 job |
| `GitHubGetWorkflowRun` | 取单个 GitHub Actions workflow run |
| `GitHubListReleases` | 列出仓库的 release |
| `GitHubGetLatestRelease` | 取仓库最新发布的 release |
| `GitHubGetMe` | 当前鉴权用户——可用来验证配置的 token 是否可用 |

**写入** —— 12 个工具，逐个需要审批：

| 工具 | 说明 |
| --- | --- |
| `GitHubCreateIssue` | 新建 issue |
| `GitHubUpdateIssue` | 更新 issue（标题、正文、状态、标签、指派人） |
| `GitHubAddIssueComment` | 给 issue 或 PR 添加评论 |
| `GitHubCreatePR` | 新建 PR |
| `GitHubUpdatePR` | 更新 PR（标题、正文、状态、目标分支） |
| `GitHubCreatePRReview` | 提交 PR review（`APPROVE`、`REQUEST_CHANGES` 或 `COMMENT`） |
| `GitHubMergePR` | 合并 PR |
| `GitHubCreateOrUpdateFile` | 创建或更新文件，`content` 传纯文本（自动帮你做 base64 编码）；更新已有文件时要传 `sha` |
| `GitHubCreateTree` | 由文件条目创建 Git tree |
| `GitHubCreateCommit` | 为一个 tree SHA 连同父提交 SHA 创建 commit 对象 |
| `GitHubUpdateRef` | 把 Git 引用移动到新的提交 SHA |
| `GitHubCreateBranch` | 新建分支，指向已有的提交 SHA |

`GitHubCreateTree`、`GitHubCreateCommit`、`GitHubUpdateRef` 是底层的 Git Data API 三件套：合起来可以在没有本地克隆的情况下，通过 API 推一个多文件提交，`GitHubCreateBranch` 则覆盖只移动一个引用的常见情形。日常的本地改动仍优先用 `Bash` 调 `git`——这几个工具是为没有克隆可用的场景准备的。

## Tower

Tower 工具用于协调一次 [Tower 多 Agent 协作](../guides/tower.md)。它们只在开启 `tower` 实验开关后注册，并且由 `TowerSpawn` 启动的 tower worker 与 reviewer agent 使用——不是驱动整个流程的主 agent。它们都不在默认自动放行列表里，因此每次调用都需要审批，除非有匹配的权限规则。

| 工具 | 默认审批 | 说明 |
| --- | --- | --- |
| `TowerInit` | 需审批 | 在当前仓库初始化 tower 工作区 |
| `TowerStatus` | 需审批 | 显示 tower 仪表盘 |
| `TowerMission` | 需审批 | 读取或更新 tower 任务 |
| `TowerPlan` | 需审批 | 把 tower 目标拆成任务 |
| `TowerSpawn` | 需审批 | 启动 tower worker 或 reviewer |
| `TowerReview` | 需审批 | 为分配到的分支提交评审结论 |
| `TowerMerge` | 需审批 | 把任务分支合并进基线分支 |
| `TowerRebase` | 需审批 | 把任务分支变基到基线分支 |
| `TowerComplete` | 需审批 | 完成调用方 worker 负责的任务 |
| `TowerTeardown` | 需审批 | 拆除 tower 工作区 |
| `TowerInbox` | 需审批 | 读取 tower 收件箱 |
| `TowerSend` | 需审批 | 发送收件箱消息 |
| `TowerFinding` | 需审批 | 提交一条结构化 finding |

**`TowerInit`** 在当前仓库初始化一个 tower 多 Agent 工作区。

**`TowerStatus`** 显示 tower 仪表盘：任务及其状态与负责人、agent 名单、每个未合并任务的合并门禁状态、你的收件箱未读数，以及最近的活跃日志。用于面向人类的状态汇报或更深入的诊断，不要每次唤醒后机械地调用——唤醒本身已带消息引用和门禁摘要。

**`TowerMission`** 读取或更新一个 tower 任务。

**`TowerPlan`** 把 tower 目标拆成任务。每个任务得到一个 id（`M1`、`M2`、…）、一个分支（`feat/<slug>`）和一个隔离的 git worktree。

**`TowerSpawn`** 把一个 tower worker 或 reviewer 作为后台子 agent 启动，并登记到 tower 名单里。

**`TowerReview`** 为通过 `TowerSpawn review_target` 分配给你评审的分支提交评审结论。

**`TowerMerge`** 把一个 tower 任务分支合并进基线分支（`--no-ff`）。**`TowerRebase`** 在任务自己的 worktree 里把任务分支变基到当前基线分支。

**`TowerComplete`** 完成调用方 tower worker 负责的任务，并在一次加锁的协议流程里持久化其完成通知。tower 与 reviewer 不能使用它；如果还有未读消息在等待，存储会拒绝名单 agent 自己的 `TowerComplete`。

**`TowerTeardown`** 在所有任务合并或放弃之后拆除 tower 工作区。

**`TowerInbox`** 读取你的 tower 收件箱——发给你的消息加上广播，最新在前。只有实际返回的消息才会被确认，输出会报告还剩多少未读，因此要持续读取直到归零。设置 `include_read=true` 可回看已确认的历史。

**`TowerSend`** 向名单里的某个 agent、`tower`（控制塔）或 `all`（广播）发送收件箱消息。

**`TowerFinding`** 提交一条结构化 finding（bug / improve / vuln / idea）到 `.tower/comms/findings/`，由 tower 分派。

## SuperAgent

SuperAgent 工具服务于 [SuperAgent 模式](../guides/superagent.md) 的工单。只有 `superagent` 实验开关开启时才注册，并且只提供给专用 profile：router 会话拿到 route、stop 与 read 工具，worker 会话拿到 report、reply、handback 与 read 工具，SuperAgent 模式里的协调者拿到 dispatch、space、read、remember、accept、answer、stop ticket 与 mode exit 工具。你自己会话的主 Agent 不会获得这些工具。

| 工具 | Profile | 描述 |
| --- | --- | --- |
| `SuperAgentRoute` | Router | 研判候选消息——接受、挂到已有工单、忽略或不可读——对每条启用规则恰好判断一次，并给出请求方向 |
| `SuperAgentStop` | Router | 在人明确要求停止时停掉一张进行中的工单并撤回其 Mandate |
| `SuperAgentRead` | Router 与 worker | 读取绑定的工单；没有绑定工单时读取策略、工作线与进行中的工单 |
| `SuperAgentDispatch` | 协调者（SuperAgent 模式） | 把人的请求直接变成一张工单，可选 `space` 归属到某条工作线 |
| `SuperAgentSpace` | 协调者（SuperAgent 模式） | 列出、读取、创建或更新工作线；读取与写入持久上下文（写入需带 revision），`goal` 与 `context` 注入该工作线的 worker |
| `SuperAgentRemember` | 协调者（SuperAgent 模式） | 记录一条持续约束或更正，可作用于全局、某张工单、某个线程或某条工作线 |
| `SuperAgentAccept` | 协调者（SuperAgent 模式） | 验收一张已汇报 `ready` 的工单，记录验收理由并以 `completed` 结案；没有 ready 报告的工单会被拒绝 |
| `SuperAgentAnswer` | 协调者（SuperAgent 模式） | 回答一张工单的待决问题 |
| `SuperAgentStopTicket` | 协调者（SuperAgent 模式） | 停止一张工单并撤回其 Mandate |
| `SuperAgentModeExit` | 协调者（SuperAgent 模式） | 退出 SuperAgent 协调模式，恢复主 Agent 的常规工具 |
| `SuperAgentReport` | Worker | 汇报 `progress`、`waiting`、`ready`、`blocked`、`failed` 或 `dropped`，附摘要；`blocked` 与 `failed` 必须附一个具体问题 |
| `SuperAgentReply` | Worker | 向工单线程上的人发送确认、回答或结果 |
| `SuperAgentHandback` | Worker | 交还工单，并说明它为何超出 Mandate 范围 |

`SuperAgentReport` 从不接受模型传入的 ticket id：工单绑定在 worker 会话上，报告只能描述该工单。`ready` 默认完成工单；把 `review_ready` 设为 `true` 时，没有 PR 的 ready 工单会停在 review，等待协调者用 `SuperAgentAccept` 验收。报告里给了 Pull Request 时，工单改为跟随该 PR 直到它被合并或关闭，验收会被拒绝。`blocked` 与 `failed` 会产生一条等待唯一回答的 Attention。

`SuperAgentDispatch` 的 `space` 把工单放进一条工作线；space 的 `goal` 与 `context` 会注入该工作线的每个 worker assignment，`SuperAgentRemember` 可以用 `scope: "space"` 记录只作用于该工作线的约束。

## 下一步

- [Agent 与 subagent](../customization/agents.md) — `Agent` 工具的调度机制与上下文隔离
- [Hooks](../customization/hooks.md) — 在工具调用前后触发本地脚本
- [斜杠命令](./slash-commands.md) — TUI 内置控制命令速查
- [配置文件](../configuration/config-files.md#github) — 设置 `[github]` 的 token 与 API 基地址
