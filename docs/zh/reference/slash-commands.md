# 斜杠命令

斜杠命令是 Kimi Code CLI 在交互式 TUI 中提供的内置控制命令，涵盖账号配置、会话管理、模式切换、信息查询等操作。在输入框中输入 `/` 即可触发命令补全，候选列表随后续字符实时过滤；命令的别名也会一并参与匹配。

输入完整命令名后按 `Enter` 执行。如果输入的 `/` 开头内容不匹配任何内置或 Skill 命令，则按普通消息发送给 Agent。

::: tip 提示
部分命令仅在空闲（idle）状态下可用。会话正在流式输出或压缩上下文时执行这些命令会被拦截，需先按 `Esc` 或 `Ctrl-C` 中断。下表「随时可用」列标注了流式输出期间也可用的命令。
:::

## 账号与配置

| 命令 | 别名 | 说明 | 随时可用 |
| --- | --- | --- | --- |
| `/login` | — | 选择账号或平台并登录：Kimi Code 走 OAuth 验证码流程，Kimi Platform 通过 API 密钥登录 | 否 |
| `/logout` | `/disconnect` | 清除当前所选账号的凭据 | 否 |
| `/provider` | `/providers` | 打开交互式供应商管理器，查看、添加和删除已配置的供应商。详见[平台与模型 — `/provider` 与供应商管理](../configuration/providers.md#provider-—-交互式供应商管理) | 是 |
| `/provider refresh [providerId]` | — | 运行时重新拉取供应商的模型列表：不带参数时刷新全部供应商，带参数时只刷新该供应商；新增与移除的模型会按供应商分别报告 | 是 |
| `/model` | — | 切换当前会话使用的 LLM 模型；agent 正在工作时，切换从下一轮生效 | 是 |
| `/secondary-model` | `/subagent-model` | 选择 subagent 的默认模型（写入 `[secondary_model] default_model`，详见[subagent 模型池](../configuration/config-files.md#subagent-模型池)） | 是 |
| `/advisor [<on \| off \| status \| model>]` | — | 配置或开关顾问模式（写入 `[advisor]`，详见 [`advisor`](../configuration/config-files.md#advisor)）。桌面端与 Web 端接受同一命令：不带参数或传入模型别名会打开「设置 → Agent」，`on` / `off` / `status` 则读写配置 | 是 |
| `/settings` | `/config` | 打开 TUI 内的设置面板 | 是 |
| `/experiments` | `/experimental` | 打开实验功能面板 | 否 |
| `/permission` | — | 选择权限模式 | 是 |
| `/editor` | — | 配置 `Ctrl-G` 调起的外部编辑器 | 是 |
| `/theme` | — | 切换终端 UI 配色主题 | 是 |

## 会话管理

| 命令 | 别名 | 说明 | 随时可用 |
| --- | --- | --- | --- |
| `/new` | `/clear` | 在当前环境开启全新会话，丢弃当前对话 | 否 |
| `/sessions` | `/resume` | 浏览历史会话并切换/恢复 | 否 |
| `/worktree` | — | 列出、创建、进入和删除当前仓库的 Git 工作树。详见[工作树](../guides/worktrees.md) | 否 |
| `/tasks` | `/task` | 浏览后台任务列表 | 是 |
| `/cron` | — | 列出定时 cron 任务；在面板中 `n` 新建、`x` 删除、`r` 刷新列表 | 是 |
| `/fork` | — | 基于当前会话 fork 一份新会话，保留完整对话历史；fork 后仍停留在当前会话 | 否 |
| `/title [<text>]` | `/rename` | 不带参数时显示当前会话标题；带参数时设置为新标题（最长 200 字符） | 是 |
| `/compact [<instruction>]` | — | 压缩当前对话上下文，释放 token 占用；可附带自定义指令，提示模型压缩时保留哪些信息；Agent 运行期间使用会加入消息队列，轮到它时自动执行；等待期间若上下文已被自动压缩，该次排队会被跳过 | 是 |
| `/undo [<count>]` | — | 从当前上下文撤销最近的提示词。不带数量时打开选择器；带数量时撤销对应条数。最后一次上下文压缩之前的提示词不能撤销。撤销会一并回滚这些提示词产生的 todo 列表和计划模式状态；只有开启 [Operation Log](#operation-log实验性) 时才会回滚代码改动 | 否 |
| `/find [<query>]` | — | 在全屏模式下搜索对话内容；打开转录搜索，可附带初始查询 | 是 |
| `/operation [list]` | `/op` | 按最新优先列出已记录的仓库操作及其完整操作 ID；需要开启 [Operation Log](#operation-log实验性) | 否 |
| `/operation undo` 或 `/operation redo` | `/op` | 撤销或重做一个仓库操作，不改变当前对话；需要开启 [Operation Log](#operation-log实验性) | 否 |
| `/operation restore <operation-id>` | `/op` | 恢复任意操作记录的仓库视图；需要开启 [Operation Log](#operation-log实验性) | 否 |
| `/reload` | — | 重新加载当前会话并应用最新的 `config.toml` 设置（供应商、模型等）与 `tui.toml` UI 偏好，无需重启 CLI；同时会把 AGENTS.md、Skill、subagent 及模型的外部变更告知 Agent | 否 |
| `/reload-tui` | — | 仅重新加载 `tui.toml` UI 偏好（主题、编辑器、通知等），不重建会话 | 是 |
| `/init` | — | 分析当前代码库并生成 `AGENTS.md` | 否 |
| `/export-md [<path>]` | `/export` | 将当前会话导出为 Markdown 文件 | 否 |
| `/export-debug-zip` | — | 将当前会话导出为调试用 ZIP 压缩包（与 [`kimi export`](./kimi-command.md#kimi-export) 行为一致） | 否 |
| `/copy` | — | 将最后一条 AI 回复复制到剪贴板 | 否 |
| `/clipboard` | — | 诊断剪贴板粘贴：平台、原生模块、剪贴板格式与一次真实读取 | 否 |
| `/add-dir [<path>]` | — | 为当前会话添加额外的工作目录。不带路径（或传入 `list`）运行时列出已配置的目录。添加时可选择是否将目录记入工作区 registry | 否 |
| `/web` | — | 在 web UI 中打开当前会话：TUI 退出后，当前进程会在下一个空闲端口启动新的前台服务器，并在浏览器中打开该会话。参见 [`kimi web`](./kimi-command.md#kimi-web) | 是 |
| `/desktop` | `/install-desktop` | 通过 `kimi-code://sessions/<id>` 链接在 Kimi Code 桌面端中打开当前会话，随后退出 TUI；无法打开桌面端时会打印下载页面地址。使用 `/desktop install`（或其别名 `/install-desktop`）可改为打开桌面端下载页面（地址随当前区域而定：`https://www.kimi.com/code` 或 `https://www.kimi.ai/code`）。参见 [`kimi install-desktop`](./kimi-command.md#kimi-install-desktop) | 是 |
| `/remote-control` | `/rc` | 通过 Kimi Remote Control 打开当前会话。参见[远程控制](../guides/remote-control.md) | 是 |
| `/import-sessions` | — | 导入最近的 Claude Code 与 Codex 会话 | 否 |

### Operation Log（实验性）

Operation Log 把每次改变本地 Git 仓库的前台工具调用记录为一个操作，并保存操作前后的仓库视图。未改变仓库的工具调用不会产生操作。记录的视图包含文件树以及 Git `HEAD` 和 refs，不包含对话历史。

通过 `/experiments` 开启，或在 `config.toml` 中设置 `[experimental] operation_log = true`。`/operation list` 显示可供 `restore` 使用的完整操作 ID；`undo` 和 `redo` 在连续操作中后退或前进，`restore` 则选择任意已记录视图。`/undo` 仍按轮次撤销对话，并将被撤轮次的仓库恢复委托给 Operation Log。

当前或目标视图有 staged 改动、正在 merge 或 rebase、或者仓库中存在无法归因的写入时，恢复会被拒绝。采集失败会阻止工具调用，不会静默跳过记录。后台或脱离进程的写入不会作为可恢复操作被追踪，Tower mission 也不会作为一个整体回滚。

操作数据保存在仓库内的 `.git/kimi-operation-log`。默认最多接受 1000 个操作、最近 30 天的条目和总计 1 GiB 数据，任一上限先达到即生效；超限追加会报错，不会静默删除历史。详见 [Operation Log 配置](../configuration/config-files.md#operationlog) 和 [仓库操作数据](../configuration/data-locations.md#仓库操作数据)。

## 模式与运行控制

| 命令 | 别名 | 说明 | 随时可用 |
| --- | --- | --- | --- |
| `/yolo` | `/yes` | 打开权限模式列表并预选 "Ask When Needed"，按 `Enter` 确认开启。该模式下常规修改和命令自动完成；高危操作、提问和计划仍会问你 | 是 |
| `/auto` | — | 打开权限模式列表并预选 "Never Ask"，按 `Enter` 确认开启。该模式下所有操作和判断自动完成，只有 Plan 模式下的计划会等你审阅 | 是 |
| `/plan [on\|off]` | — | 切换 Plan 模式。不带参数时翻转；显式传 `on`/`off` 时强制设置。单纯切换不会创建空计划文件 | 是 |
| `/plan clear` | — | 清除当前 plan 方案 | 否 |
| `/spec [on\|off\|resume]` | — | 切换 Spec 模式。不带参数时翻转；`on`/`off` 强制设置；`off` 也会丢弃 blocked 的 spec-goal；`resume` 在阻塞条件解除后继续 blocked 的 spec-goal。与 Plan 模式不同，spec 会作为长期产物写入你的仓库——见[内置工具](./tools.md#spec-模式) | 否 |
| `/effort` | `/thinking` | 切换思考模式 | 是 |
| `/swarm on\|off` | — | 开启或关闭 swarm mode，但不发送提示词。`AgentSwarm` 仅在 swarm mode 开启时才会运行。 | 否 |
| `/swarm <task>` | — | 先开启 swarm mode，再把 `<task>` 作为普通提示词发送。如果该轮次正常完成，swarm mode 会自动关闭。若当前是 `manual` 权限模式，启动前会提示是否切换到「必要时询问」或「完全自动」模式。 | 否 |
| `/hello-world` | — | 翻转 hello-world 模式。该模式是带阶段门禁的开发 run 模式（requirements→design→implement→test→review→docs→deliver），产物落 `specs/<id>/` 四件套 | 否 |
| `/hello-world on\|off` | — | 开启或关闭 hello-world 模式，但不发送提示词 | 否 |
| `/hello-world <task>` | — | 开启 hello-world 模式并记录 `<task>`，再把 `<task>` 作为普通提示词发送。run 跨轮次存活，直到 `/hello-world off` 才退出。若当前是 `manual` 权限模式，启动前会提示是否切换到「必要时询问」或「完全自动」模式 | 否 |
| `/hello-world status` | — | 显示当前 run 面板：阶段、task、checklist 项与证据、豁免记录 | 否 |
| `/hello-world next` | — | 手动推进到下一阶段；已在最后阶段时无操作 | 否 |
| `/hello-world phase <stage>` | — | 手动切到指定阶段；阶段只进不退 | 否 |
| `/hello-world skip <item>` | — | 豁免一项 checklist 并留痕（该项记为 `waived`） | 否 |
| `/tower` 或 `/tower status` | — | 显示基地、使命、名册、评审门禁、收件箱、并发与最近活动，不触发模型轮次 | 是 |
| `/tower on` | — | 开启 Tower 模式，不改变已记录的基地、也不发送提示词；首次初始化默认取当前本地分支 | 是 |
| `/tower off` | — | 退出 Tower 模式，不停止正在运行的后台 agent，也不删除 `.tower/` 状态 | 是 |
| `/tower <base-branch>` | — | 开启 Tower 并设置或重设使命合并所用的本地基地分支；不会发送目标 | 是 |
| `/tower teardown` | — | 要求 agent 清理符合条件的使命 worktree，同时保护有未提交改动或有活跃 agent 的 worktree；保留分支与 `.tower/comms/`，Tower 模式保持开启 | 是 |
| `/workflow <name> [<args>...]` | — | 运行或管理工作流（列表、状态、取消或按名称运行） | 是 |
| `/goal [...]` | — | 开始或管理目标模式 | 见下文 |

Plan、Spec、Swarm、hello-world、Tower 五种模式互斥：开启其中一种会退出当时处于开启状态的冲突模式。Plan 与 Swarm、Plan 与 hello-world 可以同时开启。`Shift-Tab` 在 Plan 与 Spec 之间循环：两者都未开启时进入 Plan，再按一次切到 Spec，再按一次关闭 Spec，如此往复。它不会进入或退出 Swarm、hello-world、Tower，这几个模式请使用 `/swarm`、`/hello-world`、`/tower`。

hello-world 模式的阶段门禁、run 产物与证据推进规则见[hello-world 开发流程模式](../guides/hello-world.md)。

::: warning 注意
`/yolo` 会跳过普通工具调用的审批确认，使用前请确保了解可能的风险。Plan 模式的退出审批不会被 `/yolo` 跳过；Plan 模式下的 `Bash` 也按 `/yolo` 的普通放行规则处理。
:::

## 目标模式

`/goal` 用于开始或管理目标模式：Kimi Code 会在自动续跑的轮次中持续朝一个持久目标工作。使用指导和示例见[交互与输入：目标模式](../guides/interaction.md#目标模式)。

```sh
/goal 更新 checkout 文档，运行 docs build，如果 20 轮后仍被阻塞就停止
```

| 命令 | 作用 | 可用性 |
| --- | --- | --- |
| `/goal` 或 `/goal status` | 显示当前目标及其状态、已用时间、轮次数、token 数 | 随时可用 |
| `/goal pause` | 暂停当前的目标，但不删除 | 随时可用 |
| `/goal resume` | 继续被暂停或被阻塞的目标 | 仅空闲时 |
| `/goal cancel` | 移除当前目标 | 随时可用 |
| `/goal replace <objective>` | 用新目标替换已保存的目标 | 仅空闲时 |
| `/goal next <objective>` | 为当前会话安排一个后续目标。如果当前没有目标，则立即开始它。当前目标完成前，Agent 不会看到已排队的目标 | 随时可用 |
| `/goal next manage` | 打开后续目标管理器。用 <kbd>↑</kbd> / <kbd>↓</kbd> 浏览，<kbd>Space</kbd> 选择一个目标以便移动，选中后用 <kbd>↑</kbd> / <kbd>↓</kbd> 调整顺序，<kbd>E</kbd> 编辑，<kbd>D</kbd> 删除，<kbd>Esc</kbd> 取消。编辑输入框中，用 <kbd>Shift-Enter</kbd> 或 <kbd>Ctrl-J</kbd> 添加新行，用 <kbd>Enter</kbd> 保存 | 随时可用 |

`status`、`pause`、`resume`、`cancel`、`replace` 和 `next` 只有作为 `/goal` 后的第一个词时才是子命令。如果你的目标需要以这些词开头，请在目标前加 `--`：

```sh
/goal -- cancel 函数需要在订单失败时返回可重试错误，并补充测试
```

如果后续目标需要以 `manage` 开头，请在 `next` 后加 `--`：

```sh
/goal next -- manage 发布检查清单
```

在非交互式 prompt 模式中，只有创建形式会启动目标模式：

```sh
kimi -p "/goal 修复 checkout 测试失败"
```

Prompt 模式在目标完成时以退出码 `0` 退出，在目标阻塞时以 `3` 退出，在目标暂停时以 `6` 退出。其它 `/goal` 子命令，包括 `next`，都是 TUI 控制命令，不由 `kimi -p` 处理。

## SuperAgent（实验性）

`/superagent` 用于查看和控制实验性的 [SuperAgent 模式](../guides/superagent.md)。它优先使用当前窗口内的进程内运行时，没有时才回退到 `kimi web` 的 REST 接口；两者都不可用时，它会说明如何启用。

| 命令 | 作用 | 始终可用 |
| --- | --- | --- |
| `/superagent` 或 `/superagent status` | 显示工作区、运行状态、准入模式、工单计数与健康状态 | 是 |
| `/superagent tickets` | 列出进行中的工单及其阶段与 id | 是 |
| `/superagent spaces` | 列出工作线及其进行中工单数与 goal | 是 |
| `/superagent ticket <ticket-id>` | 显示一张工单的授权、worker 会话、最新汇报、PR 与结束状态 | 是 |
| `/superagent sources` | 列出事件源、失败次数与最后一次错误 | 是 |
| `/superagent poll <source-id>` | 立即轮询一个事件源 | 是 |
| `/superagent policy` | 显示策略版本、准入模式、启用规则数与事件源 | 是 |
| `/superagent policy reset` | 按配置文件重建策略，并把所有权交还给配置 | 是 |
| `/superagent stop <ticket-id>` | 停止一张工单并撤回其 Mandate | 是 |
| `/superagent pause` 或 `/superagent resume` | 暂停或恢复 dispatch 与新研判 | 是 |
| `/superagent panel` | 打开全屏面板：概览、工单、工作线、事件源、策略、健康 | 是 |
| `/superagent start` | 报告运行时是否可达，或说明如何启用并启动 | 是 |
| `/superagent mode on\|off\|status` | 进入、退出或查询协调模式：主智能体只协调，执行交给工单 worker | 是 |

## 信息与状态

| 命令 | 别名 | 说明 | 随时可用 |
| --- | --- | --- | --- |
| `/help` | `/h`、`/?` | 显示快捷键和所有可用命令 | 是 |
| `/btw [问题]` | — | 在 fork 出的 subagent 中打开旁路对话，不改变当前 main agent 轮次；不带问题时会先打开面板等待输入 | 是 |
| `/usage` | — | 显示 token 用量、上下文占用以及配额信息 | 是 |
| `/status` | — | 显示当前会话运行时状态：版本、模型、工作目录、权限模式等 | 是 |
| `/mcp` | — | 列出当前会话中的 MCP server 及连接状态 | 是 |
| `/plugins` | — | 打开交互式 plugin 管理器 | 是 |
| `/version` | — | 显示 Kimi Code CLI 版本号 | 是 |
| `/workspace` | — | 在 Kimi Code 账号的个人空间与企业空间之间切换 | 否 |
| `/feedback` | `/bug` | 提交反馈，附带会话诊断日志并可选附加代码库上下文 | 是 |

## 退出

| 命令 | 别名 | 说明 | 随时可用 |
| --- | --- | --- | --- |
| `/exit` | `/quit`、`/q` | 退出 Kimi Code CLI | 否 |

## 内置 Skill 命令

Kimi Code CLI 随包内置了一组 Skill，直接以 `/<name>` 形式出现在斜杠命令面板中。与外部 Skill 不同，它们不需要 `skill:` 前缀，开箱即用。

| 命令 | 说明 |
| --- | --- |
| `/mcp-config` | 配置 MCP server 并处理 MCP OAuth 登录。详见 [MCP](../customization/mcp.md) |
| `/custom-theme [<text>]` | 创建或编辑自定义 TUI 配色主题。详见 [主题](../customization/themes.md) |
| `/update-config` | 查看或编辑 `config.toml`（模型、供应商、权限、hooks）和 `tui.toml`（主题、编辑器、通知、自动更新） |
| `/check-kimi-code-docs` | 依据官方文档回答 Kimi Code 产品问题（CLI 用法、配置、会员、错误码） |
| `/import-from-cc-codex` | 从 Claude Code 和 Codex 导入 instructions、skills 和 MCP 设置 |
| `/sub-skill` | 发现并将本地 skill 库存重组为分层子 skill 包。包含 `/sub-skill.review`（只读提案）和 `/sub-skill.consolidate`（执行重组） |
| `/write-goal` | 帮助把粗略意图整理成规范的 `/goal` 目标——一份包含完成线、验证证据、边界与停止规则的完成契约。参见[目标模式](../guides/interaction.md#目标模式) |

所有内置 Skill 命令仅在空闲状态下可用。

## Skill 动态命令

已激活的外部 Skill 会自动注册为斜杠命令。普通外部 Skill 以 `skill:` 作为命名空间前缀：

```text
/skill:<name> [附加文本]
```

例如 `/skill:code-style` 加载名为 `code-style` 的 Skill 并发送给 Agent；命令后附带的文本拼接到 Skill 提示词之后。

外部子 Skill 会直接以点分名称出现在斜杠命令面板中：

```text
/<parent-skill>.<sub-skill> [附加文本]
```

例如，父 Skill 名为 `code-style`，其中子 Skill 的本地名称为 `review`，面板中显示为 `/code-style.review`。点分命令名由层级自动生成，子 Skill 的 `SKILL.md` 可以保留本地 `name`。

为方便输入，外部 Skill 命令同时支持省略 `skill:` 前缀的简写形式 `/<name>`，前提是该名称未被系统斜杠命令或插件命令占用——即 `/code-style` 会回退匹配到 `/skill:code-style`。

Kimi Code CLI 随包内置的 Skill 会直接以 `/<name>` 形式出现在斜杠命令面板中。例如，`/mcp-config` 用于配置 MCP server 和处理 MCP OAuth 登录，`/custom-theme [附加文本]` 用于进入自定义主题流程，创建或编辑 TUI 主题。

::: info 说明
Agent 忙碌时输入的外部 Skill 命令不会被拒绝，而是排队等待当前轮次结束——按 `Ctrl-S` 可让排队的命令立即插入正在运行的轮次。`flow` 类型的 Skill 同样通过 `/skill:<name>` 暴露，没有独立的 `/flow:` 命名空间。
:::

Skill 的安装与编写详见 [Agent Skills](../customization/skills.md)。

## 下一步

- [键盘快捷键](./keyboard.md) — TUI 键盘操作速查
- [内置工具](./tools.md) — Agent 可调用的工具完整参考
