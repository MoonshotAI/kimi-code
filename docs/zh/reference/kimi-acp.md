# `kimi acp` 子命令

`kimi acp` 把 Kimi Code CLI 切换到 **ACP (Agent Client Protocol)** 模式：在标准输入/输出上以 JSON-RPC 形式与 ACP 客户端（如 Zed、JetBrains AI Chat 等）对话，让 IDE 直接驱动 kimi 的会话、prompt 与工具调用。

```sh
kimi acp
```

启动后命令不会打印任何 banner，立刻等待 ACP 客户端在 stdin 上发出 `initialize` 请求。日志会写到标准错误（以及 `~/.kimi-code/logs/` 下的诊断日志），所以 ACP 通道本身保持干净。

要为每个新会话指定 Agent 或 Skills 目录，把全局选项写在 `acp` 前面：

```sh
kimi --agent-file ~/agents/reviewer.md --skills-dir ~/team-skills acp
```

`--agent-file` 的相对路径以编辑器启动 `kimi` 时所在的目录为准；`--skills-dir` 的相对路径以该目录所属的 Git 仓库根目录为准，不在仓库里时以该目录为准。建议写绝对路径。`--agent` 和 `--agent-file` 只对 `session/new` 创建的会话生效；加载、恢复和 fork 的会话沿用创建时的 Agent。Agent 文件读不到或内容无效时，命令会输出错误并以退出码 `1` 退出。

客户端关闭 stdin 时命令退出。收到 `SIGINT`、`SIGTERM` 或 `SIGHUP` 时，命令会关闭会话以及它拉起的 MCP 服务和命令，然后以 `128` 加信号编号的退出码退出（例如 `SIGTERM` 为 `143`），最多等 8 秒。再收到一次信号会立即退出，这些进程同样会被结束。

agent 停止处理后 `session/prompt` 才会结束：后台任务在 agent 仍在工作时完成，剩余工作仍属于同一个 `session/prompt`。

Kimi 自己发起回合时（汇报已完成的后台任务、`Stop` hook 拦截后续跑、执行定时任务），`kimi acp` 会通过 `session/update` 把回复和工具调用发送给 IDE，即使上一次 `session/prompt` 已经结束。这时提交的新消息会等这个回合结束后再处理；[目标](../guides/interaction.md#目标模式)进行期间，新消息在当前回合结束后处理，之后目标继续推进。此时发送 Skill 命令，或在上一条消息得到回答之前再发一条，会收到 `turn.agent_busy`，可以等回合结束后重发。`session/cancel` 会同时停止这个回合和等待中的消息。回复结束后若正在自动压缩上下文，新消息会等压缩结束再处理；`session/cancel` 会停止压缩。

当 Agent 完成目标或遇到阻碍时，编辑器会通过 `session/update` 收到完成总结或受阻原因。客户端收到 `end_turn` 后应继续监听该会话的更新，无需开启额外能力。

::: tip 谁会调用它？
你通常不需要手动跑 `kimi acp`——这个命令是给 IDE 的子进程入口准备的。IDE 端的配置见[在 IDE 中使用](../customization/ides.md)。
:::

## 能力矩阵

下表列出 ACP server 声明的能力。`agentCapabilities` 字段在 `initialize` 响应里完整返回，IDE 端可据此调整 UI。

| 能力 | 取值 | 说明 |
| --- | --- | --- |
| `loadSession` | `true` | 支持 `session/load` 续接已有会话，加载时会同步回放历史 |
| `promptCapabilities.image` | `true` | 支持 ACP `image` 内容块（base64 + mimeType） |
| `promptCapabilities.audio` | `false` | 暂不支持音频 prompt |
| `promptCapabilities.embeddedContext` | `true` | 客户端可发送 `resource`/`resource_link` 嵌入式资源块，文本内容会以 `<resource uri="...">...</resource>` 形式注入 prompt，`session/load` 回放时还原为原来的资源块（`file:` 链接回放为路径文本）；blob 资源被丢弃，并提示用户哪些附件没有传给模型 |
| `sessionCapabilities.list` | `{}` | 支持 `session/list` 枚举在 ACP 编辑器中创建的会话 |
| `sessionCapabilities.resume` | `{}` | 支持 `session/resume` 重新挂接会话，不回放历史 |
| `sessionCapabilities.close` | `{}` | 支持 `session/close` 拆除存活中的会话 |
| `sessionCapabilities.delete` | `{}` | 支持 `session/delete` 永久删除会话 |
| `sessionCapabilities.fork` | `{}` | 支持 `session/fork` 从已有会话分叉 |
| `sessionCapabilities.additionalDirectories` | `{}` | 单个会话的额外工作目录。`session/new`、`session/load`、`session/resume` 和 `session/fork` 只打开请求中列出的目录；不传或传空列表则不打开任何额外目录。项目自身的额外目录在每个会话中始终可用，`session/list` 不返回它们。路径必须是已存在的绝对路径（`session/load` 和 `session/resume` 会跳过已随会话保存、但之后被删除的目录），否则返回 `invalidParams (-32602)` |
| `mcpCapabilities.http` | `true` | 转发 IDE 配置的 HTTP MCP 服务 |
| `mcpCapabilities.sse` | `true` | 转发 IDE 配置的旧式 SSE MCP 服务 |
| `auth.logout` | `{}` | 支持 ACP `logout`，丢弃托管供应商的 token |

## ACP 方法覆盖

在 `@agentclientprotocol/sdk@1.x` 中，ACP 方法按命名空间组织：`core` 与 `session` 覆盖主 agent 流程，`providers`、`nes`（inline-edit 预测）与 `document`（缓冲区同步）是可选扩展面；客户端侧的 reverse-RPC 方法则分组在 `session`、`fs`、`terminal` 与 `elicitation` 下。

**概览：ACP server 实现了全部 core（3/3）与 session（11/11）agent 侧方法、10/11 客户端 reverse-RPC 方法，以及 `session/set_model`、`_session/steering` 扩展方法。未实现：`providers/*`、`nes/*`、`document/*` 与 `elicitation/complete`——对这些方法的请求一律返回 `methodNotFound`。**

### core agent 侧 — IDE → agent（3 / 3）

| 方法 | 状态 | 说明 |
| --- | --- | --- |
| `initialize` | 是 | 版本协商；返回 `agentInfo: { name: 'Kimi Code CLI', version }`、能力矩阵、顶层 `_meta.steering.supported: true`、`authMethods`（一等 `type:'terminal'` 加旧式 `_meta['terminal-auth']` 回退） |
| `authenticate` | 是 | 校验 `method_id='login'`；token 缺失返回 `authRequired (-32000)`；配置文件无法读取、API key 的环境变量没有设置或没有可用模型时，错误信息会写明原因；未知 id 返回 `invalidParams (-32602)` |
| `logout` | 是 | 丢弃托管供应商的 token；后续受限调用会再次返回 `auth_required` |

### session agent 侧 — IDE → agent（11 / 11）

会话不存在，或所属项目已被移除且无法恢复时，`session/load`、`session/resume` 和 `session/fork` 返回 `resourceNotFound (-32002)`，`data.sessionId` 为该 ID。会话没有在当前连接中打开时，`session/prompt`、`session/set_mode`、`session/set_config_option`、`session/set_model` 和 `_session/steering` 返回同样的错误。

| 方法 | 状态 | 说明 |
| --- | --- | --- |
| `session/new` | 是 | 接受 `cwd` / `mcpServers` / `additionalDirectories`，返回 `sessionId` + `configOptions[]` + `modes`。`cwd` 不是绝对路径或目录不存在时，返回 `invalidParams (-32602)` |
| `session/load` | 是 | 恢复磁盘会话，使用请求中的 `additionalDirectories`，在响应返回前把整段对话以 `session/update` 同步回放，包括压缩之前的消息、用户消息和工具结果里的图片（工具结果里的图片总量过大时只回放最新的）、编辑的差异，以及以 `plan` 发送的当前待办清单。会话已恢复、但为编辑器取回历史消息时出错，会发一条警告（`notice`，不支持的客户端收到 `agent_message_chunk`），说明全部或部分较早的消息没有显示，会话仍可继续；会话文件本身损坏不在此列。`cwd` 必须是该会话的目录，与 `session/list` 返回的一致；传入其他目录会返回 `invalidParams (-32602)`。项目文件夹移动或改名后，在旧路径建一个指向新位置的链接，就可以用新路径加载以前的会话。会话正在回答时，先停止该回合再打开 |
| `session/resume` | 是 | `session/load` 的轻量兄弟方法，以同样方式使用 `additionalDirectories`，跳过历史回放。`cwd` 的检查方式相同 |
| `session/list` | 是 | 枚举在 ACP 编辑器中创建的磁盘会话，以及旧版本创建、没有记录来源的会话；不包含在终端、Web、桌面端或 VS Code 扩展中创建的会话，除非在 ACP 编辑器中打开并发送过消息。可按 `cwd` 过滤，路径和指向它的符号链接视为同一个目录；保存过额外目录的会话会在 `additionalDirectories` 中返回这些目录 |
| `session/fork` | 是 | 从源会话分叉；打开请求中的 `additionalDirectories`，不继承源会话的额外目录。请求上的 `cwd` / `mcpServers` 会被忽略。会话正在压缩时不能分叉，返回 `-32600`，错误信息写明原因 |
| `session/close` | 是 | 尽力拆除：中断进行中的 turn（未完成的工具卡片以 `failed` 收尾，打开的提问被撤回）、释放会话级资源并关闭存活会话；会话仍在加载时，等加载结束再关闭；未知 id 不算错误 |
| `session/delete` | 是 | 永久删除会话及其持久化数据。后续的 `session/list` 调用会从列表中排除该会话。删除未知 ID 视为成功。会话还在、但因所属项目已被移除且无法恢复而不能删除时，返回 `invalidParams (-32602)`。会话已无法识别、但文件夹还留在磁盘上时（例如上次删除中途失败），返回 `-32603`，错误信息写明文件夹的位置，需要手动删除。 |
| `session/prompt` | 是 | 接受 `text` / `image` / `resource` / `resource_link` 内容块，流式输出 `agent_message_chunk`。回合开始之后失败时返回 JSON-RPC 错误：认证失败返回 `authRequired (-32000)`，其他失败返回 `-32603`，`message` 是错误信息，错误码放在 `data.code`。回复被供应商的内容过滤拦下时，以停止原因 `refusal` 结束；回复因模型的输出上限被截断时，以 `max_tokens` 结束；发出 `session/cancel` 之后失败的回合，仍以 `cancelled` 结束。`/compact` 在压缩完成、失败或被取消后才返回；压缩期间发送 `session/cancel` 会停止压缩。`/undo [<count>]` 撤回最近一条或最近 `<count>` 条消息以及之后的全部内容，例如供应商拒绝了一条消息、之后的消息也一直被拒绝时。模型不再收到这部分内容，待办列表和计划模式恢复到之前的状态，文件、goal、定时任务和正在运行的命令保持不变。回复里会引用被撤回的那条消息。agent 在这条消息之后自己发起的回合会一起撤回；被 `UserPromptSubmit` hook 拦下的消息没有进入会话，因此没有内容可撤回。ACP 没有办法让客户端移除消息，所以它们会一直显示，直到重新加载会话。最近一次压缩之前的消息不能撤回 |
| `session/cancel` | 是 | 中断当前 turn（针对 prompt 的 JSON-RPC `$/cancel_request` 走同一条取消路径） |
| `session/set_mode` | 是 | 校验 `modeId`，与 `set_config_option({configId:'mode'})` 走同一个模式切换 |
| `session/set_config_option` | 是 | 统一的 model / thinking / mode picker 分发。值无效时返回 `invalidParams (-32602)`。换到另一个模型后，思考强度改为用该模型新建会话时的档位；组织管理策略不允许的模型和模式不会列出。Plan 始终列出；策略不允许逐项审批时，选择 Plan 会保留会话当前的权限模式，因此规划期间 shell 命令和 MCP 工具可能不经询问直接执行 |

`kimi acp` 启动时会在后台刷新供应商的模型列表，不影响会话创建。刷新后列表有变化时，已打开的会话会收到 `config_option_update`。如需关闭启动刷新，在 `config.toml` 的 `[model_catalog]` 中设置 `refresh_on_start = false`，或设置环境变量 `KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START=0`。

会话使用的模型不再可用时，`kimi acp` 会提示你是哪个模型，并在模型选择器里把它标为不可用。它不会自动切换到其他模型，在你选择新模型之前，发送消息会失败。默认模型不再可用时，新会话会在没有选中模型的状态下打开，并提示你选择一个。如果供应商下架默认模型时指定了替代模型，已打开的、正在使用它的会话会切换到替代模型，`kimi acp` 会提示换成了哪个。组织策略禁用了会话的模型或权限模式时，打开会话会换成允许的那个，`kimi acp` 同样会提示。

在模式选择器中，Auto（`auto`）可以自动批准敏感操作，仍遵守显式拒绝规则。YOLO（`yolo`）自动批准常规操作，遇到敏感操作仍可能请求确认。

在计划模式下创建或恢复会话时，两种模式选择器都会显示 Plan。批准计划或选择“拒绝并退出”后，选择器会更新为实际生效的权限模式。

### 客户端 reverse-RPC — agent → IDE（10 / 11）

| 方法 | 状态 | 说明 |
| --- | --- | --- |
| `session/update` | 是 | 流式推送 `agent_message_chunk` / `tool_call*` / `plan` / `config_option_update` / `available_commands_update`；`user_message_chunk` / `agent_message_chunk` / `agent_thought_chunk` 携带稳定的 `messageId`。客户端声明 `clientCapabilities.session.notices` 时，重试进度以 warning 级别的 `notice` 推送；其他客户端通过 `agent_message_chunk` 收到同样的状态。`UserPromptSubmit` hook 拦截消息的原因，以及 hook 无法执行时的一次性警告，也以同样方式发送。这些更新都不会写入模型历史 |
| `session/request_permission` | 是 | 工具审批和提问共用此通道。Bash 审批包含完整命令和工作目录，写文件的审批包含内容，MCP 调用的审批包含参数。subagent 发起审批时，`toolCall.content` 里有一行 `sub agent · <描述>` 标明来源，调用结束后会更新这张卡片的状态。已解析的绝对文件路径通过 `toolCall.locations` 提供 |
| `fs/read_text_file` | 是 | 客户端声明 `fsCapabilities` 时，引擎的文件读取路由到客户端。客户端报告找不到的文件改从磁盘读取。Kimi 自己的会话文件（例如计划）始终直接读写磁盘 |
| `fs/write_text_file` | 是 | 引擎的文件写入路由到客户端 |
| `terminal/create` · `output` · `release` · `kill` · `wait_for_exit` | 是 | 客户端声明 `clientCapabilities.terminal` 时，shell 执行通过 reverse-RPC 交给客户端；否则命令在本机运行，运行中已打印的内容以 `tool_call_update` 的文字内容发给客户端。发完最后一条展示该终端的 `tool_call_update` 之后才释放终端 |
| `elicitation/create` | 是 | 客户端声明 `elicitation.form` 时，ask-user 问题走原生表单。每道题 `q<n>` 后面有一个可选的文本字段 `q<n>_other`，供用户填写自己的答案；单选题填了文字时以文字为准，多选题的文字会附在所选选项后面；整张表单都留空等于不回答。客户端不支持表单或表单请求失败时，改用 `session/request_permission` 逐题询问，只能选列出的选项，每题只能选一项；跳过一题会继续问下一题，取消任意一题等于全部不回答 |
| `elicitation/complete` | 否 | |

当会话许可覆盖一条正在等待审批的工具请求时，Kimi Code 会发送 `$/cancel_request`，让编辑器撤下这条请求。如果你停止了回合，编辑器仍需对待审批的请求回复 `cancelled`。

如果编辑器处理工具审批请求时返回错误或无法识别的选项，Kimi Code 会报告审批失败，不执行工具，也不记住会话许可。[PermissionResult](../customization/hooks.md) 钩子会收到 `decision: "error"`。如果出错的是计划审批，当前回合结束，计划模式保持开启。

### 扩展方法

| 方法 | 状态 | 说明 |
| --- | --- | --- |
| `session/set_model` | 是 | 从 ACP 0.23 不稳定面保留下来的扩展方法，等价于 `set_config_option({configId:'model'})` |
| `_session/steering` | 是 | 向正在运行的回合注入补充消息（对应 TUI 的 `Ctrl+S` steering）。接受 `{ sessionId, prompt }`，运行中返回 `{ outcome: 'injected' }`，原 `session/prompt` 继续保持挂起直到包含该补充的整个回合结束；没有运行中的回合，或只有 Agent 自己发起的回合在运行时，返回 `{ outcome: 'promptRequired', reason: 'noRunningTurn' }`，不消费输入，由客户端改用 `session/prompt` 发起新回合 |

上述未列出的方法一律返回 `methodNotFound`。

## MCP 转发

ACP 客户端在 `session/new`、`session/load` 或 `session/resume` 中提供 `mcpServers` 时，ACP server 做如下转换：

- `http` → kimi 的 `transport: 'http'` 配置
- `stdio` → kimi 的 `transport: 'stdio'` 配置
- `sse` → kimi 的 `transport: 'sse'` 配置
- `acp` → 丢弃并写一条 warn 日志

会话仍处于打开状态时再次加载或恢复，客户端之前提供的 server 会替换为新列表：新增的会连接，列表里没有的会断开，没有变化的保持连接。`mcp.json` 和插件提供的 server 不受影响。模型如何得知新增的工具，见[运行时增删改](../customization/mcp.md)；不支持动态加载工具的模型需要新建会话才能调用它们。

MCP server 启动失败，或断开后 10 秒内没有重新连上时，编辑器里会显示一条提醒，写明 server 名称；先后不到一秒启动失败的合并成一条。会话打开期间，每个 server 只提醒一次；用 `session/load` 重新加载后会再提醒。运行 `/mcp` 查看所有 server 的状态和失败原因。

## 下一步

- [在 IDE 中使用](../customization/ides.md) — Zed / JetBrains 配置步骤和故障排查
- [kimi 命令参考](./kimi-command.md) — 完整子命令列表
