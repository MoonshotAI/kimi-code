# Agent 与 subagent

Kimi Code CLI 中的每次会话都由一个 **main agent** 驱动。main agent 理解用户意图、规划步骤、调用工具，并在需要时向外派发 **subagent** 处理更聚焦的子任务：探索一个陌生代码库、并行审阅多处实现、或在不触碰主上下文的情况下规划一次大型重构。

subagent 接受 main agent 给出的任务描述，在自己的独立上下文里工作，最后把结论返回。它不会与用户直接对话，中间的思考和工具调用记录也不会混入 main agent 的历史。

## 内置默认 subagent

main agent 在派发子任务而未指定自定义 `subagent_type` 时，Kimi Code CLI 统一使用内置默认 subagent（`subagent`）。显式传入 `subagent_type: "coder"` 时，若未定义同名自定义 `coder`，同样运行默认 subagent。默认 subagent 使用独立的精简系统提示词，不拼接 main agent 的系统提示词。

默认 subagent 与 main agent 共享除主代理专属控制工具（子代理委派、向用户提问、Plan 审批、Goal 生命周期控制与 Tower 编排）之外的工具集，可以读写文件、在后台执行 Shell 命令、维护待办列表以及调用 Agent Skills。

subagent 的运行遵循三条规则：

- 默认 subagent 不含 `Agent` 与 `AgentSwarm` 工具，不能继续递归派发 subagent。main agent 处于 Plan 模式期间，新派发或恢复的 subagent 自动处于只读状态。
- 自定义 Agent 若启用了 `Agent` 或 `AgentSwarm` 工具但未声明 [`subagents`](#agent-文件格式) 列表，只能派发内置默认 subagent（省略 `subagent_type`），不能继续派发其他自定义 Agent，委派链默认在下一层终止。如需多级自定义委派，可在文件中显式声明 `subagents` 列表。
- 如果 subagent 结束自己的轮次时仍有后台任务在运行，这次运行会等这些后台任务全部结束后才回报完成。main agent 拿到结果时，背后的工作已经完成。

## 调用方式

调度包含派发、审批、回收三个阶段，都不需要手动管理。

subagent 由 main agent 根据任务复杂度、上下文消耗和子任务的独立性自动调度。

每次派发都会在终端以审批请求的形式呈现，方便你审视任务描述，除非你已用 allow 规则放行或处于 YOLO 模式。你也可以在对话中直接指示 main agent 派发子任务，或指定使用你定义的自定义 Agent，例如 "提交前先用 reviewer 检查一遍 diff"。

subagent 支持在后台运行：完成后结果自动回到 main agent，无需手动轮询。也可以唤回已有的 subagent 实例继续推进同一任务。

## 上下文隔离与资源开销

每个 subagent 拥有完全独立的上下文窗口，只能看到 main agent 显式传入的任务描述，看不到 main agent 的对话历史。subagent 自己的中间思考和工具调用记录不会回流，只有最终结果会出现在 main agent 的上下文里。

这种隔离带来两个好处：

- **main agent 上下文保持精炼**，长会话中不会被大量探索性日志撑满。
- **多个 subagent 可以并行运行**，互不干扰。

每个 subagent 都会独立消耗模型 token。简单任务没有必要派发 subagent，由 main agent 直接处理更经济。

如果较大的目标需要独立的实现 branch、独立 review 和带门槛的合并，见 [Tower 多 Agent 协作](../guides/tower.md)。Tower 是实验性的仓库级协调模式，不是普通 subagent 类型。

## 权限继承

subagent 的权限规则继承自 main agent：main agent 通过 `/permission` 或在审批中接受的 "始终允许" 规则，会自动覆盖到它派发出的所有 subagent，subagent 不需要重新审批同类工具调用。`Agent` 工具本身默认放行，因此 main agent 可以在不打断用户的前提下完成多次委派。

如果需要某类工具在 subagent 中始终不可用，应收紧 main agent 的权限规则。

## 自定义 Agent

除了内置默认 subagent，你还可以用 Markdown 文件定义特定角色的 Agent。每个文件描述一个 Agent：文件顶部的 Frontmatter 声明名称、描述和工具权限，文件正文是它的系统提示词。

自定义 Agent 可以作为 subagent 被委派：main agent 会自动发现它们，并通过 `subagent_type` 调用。自定义 Agent 也可以在启动时选为 main agent。

### Agent 目录

Kimi Code CLI 按作用域发现 Agent 文件，作用域越具体，优先级越高：**显式（`--agent-file`）> 项目 > 额外 > 用户 > Plugin > 内置**。两个文件定义了相同的 `name` 时，高优先级作用域胜出。每个目录都会递归扫描 `.md` 文件。

**用户级**（对所有项目生效）：

- `$KIMI_CODE_HOME/agents/`（默认：`~/.kimi-code/agents/`）
- `~/.agents/agents/`

Kimi 专属的用户 Agent 目录随 `KIMI_CODE_HOME` 移动，通用的 `~/.agents/agents/` 目录留在真实用户目录下，便于跨工具共享。

**项目级**：项目根目录指从工作目录向上查找、最近的包含 `.git` 的目录。可用位置：

- `.kimi-code/agents/`
- `.agents/agents/`

**额外目录**：在 `config.toml` 顶层通过 `extra_agent_dirs` 声明：

```toml
extra_agent_dirs = ["~/team-agents", ".agents/team-agents"]
```

**Plugin 级**：已启用 plugin 在其 manifest 的 `agents` 字段中声明的目录，省略时自动采用 plugin 根下的 `agents/` 目录，见 [插件 Agent](./plugins.md#插件-agent)。Plugin Agent 优先级仅高于内置 Agent。

**内置 Agent** 随 CLI 分发，优先级最低。目录中发现的文件不会仅凭同名覆盖内置 Agent；如确需替换，必须在 Frontmatter 中声明 `override: true`。通过 `--agent-file` 加载的文件视为显式启动意图，可以覆盖同名内置 Agent，优先级高于普通目录作用域，且仅对本次启动生效。

此外，由管理员通过[组织受管插件](../configuration/managed-policy.md#受管插件plugins)下发的 Agent 处于最高优先级，会覆盖包括 `--agent-file` 在内的所有同名自定义 Agent。

另外，`$KIMI_CODE_HOME/SYSTEM.md` 可永久覆盖默认 main agent 的系统提示词，它不参与 Agent 文件发现，优先级交互见 [SYSTEM.md 小节](#用-systemmd-覆盖-main-agent-的系统提示词)。

::: warning 信任模型
Agent 文件属于提示词配置，而项目级文件来自仓库本身，包括你刚刚 clone、尚不可信的仓库。在项目作用域中把文件命名为 `agent.md` 并声明 `override: true` 会替换**默认 main agent 的整个系统提示词**。不同于把 `AGENTS.md` 内容作为参考资料注入提示词，override 文件本身就是系统提示词，且不写 `tools` 的文件保留全部工具。在不熟悉的仓库中运行 Kimi Code 之前，请像审查脚本一样检查其中的 `.kimi-code/agents/` 与 `.agents/agents/` 目录。
:::

### Agent 文件格式

Agent 文件是带 Frontmatter 的普通 Markdown：

```markdown
---
name: reviewer
description: 严格的代码审查 Agent，按严重度分级报告问题
whenToUse: 代码评审与 PR 检查
override: false
tools:
  - Read
  - Grep
  - Glob
  - mcp__github__*
disallowedTools:
  - Bash
---

你是严格的代码审查者。阅读 diff 后，按严重度分级报告问题……
```

各字段的含义如下：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 否 | kebab-case 唯一标识。缺省时取文件名去掉扩展名后的部分；名字缺失或不是 kebab-case 的文件会被跳过并告警 |
| `description` | 是 | Agent 的用途。main agent 挑选 subagent 时会看到，请围绕委派决策来写 |
| `whenToUse` | 否 | 补充说明何时应使用该 Agent |
| `override` | 否 | 是否允许覆盖同名内置 Agent，默认 `false`。`--agent-file` 属于显式启动意图，无需设置此字段 |
| `tools` | 否 | 工具允许列表。MCP 工具用 glob 匹配（如 `mcp__github__*`）；支持 YAML 列表或逗号分隔字符串。缺省或单独的 `*` 表示允许全部工具，空列表表示禁用全部工具 |
| `disallowedTools` | 否 | 工具禁止列表，写法与匹配规则和 `tools` 相同，在 `tools` 之后应用 |
| `subagents` | 否 | 允许委派的 subagent 名称列表，写法与 `tools` 相同。默认 main agent 可派发内置默认 subagent（`subagent`）与所有已发现的自定义 Agent。自定义 subagent 省略此字段时只可派发 `subagent`，不可继续派发其他自定义 Agent；显式列出名称（包含 `subagent` 可同时保留内置默认 subagent）或单独的 `*` 时按列表限制（`subagents: []` 会禁止一切委派，包括 `subagent`） |

内置工具与用户工具按名称精确匹配（区分大小写）；以 `mcp__` 开头的条目按 glob 匹配 MCP 工具。以下三种写法永远匹配不到任何工具，在 profile 生效时会给出警告：

- 在 `mcp__` 模式之外使用通配符：`disallowedTools` 里单独的 `*` 什么也禁不掉。
- 写不全的 `mcp__` 字面量：`mcp__github` 匹配不到任何工具；匹配整个服务器要用 `mcp__github__*`。
- 任何已注册或内置工具都没有的名字：通常是笔误，如把 `Read` 写成 `read`。

正文即 Agent 的系统提示词，只展开 `${base_prompt}` 这一个变量：它会在放置的位置嵌入有效默认系统提示词（内置默认，或存在时为你的 `SYSTEM.md` 覆盖），因此文件可以包裹默认行为而不是替换它。其余所有 `${...}` 占位符（如 `${cwd}`、`${skills}`）都原样保留字面量，单独的 `$` 没有特殊含义。运行环境、`AGENTS.md` 内容、Skills 目录、plugin 指令和组织指令等运行时上下文通过独立的 `<system-reminder>` 消息下发，不再通过模板变量注入。变量表见 [SYSTEM.md 小节](#用-systemmd-覆盖-main-agent-的系统提示词)。

未知字段会被忽略，新版本写的文件在旧版本上仍可读取。其他 Agent 工具的字段（如 Claude Code 的 `model`、OpenCode 的 `mode`）同样会被忽略。加上 `tools` 的逗号分隔写法和 `name` 缺省回退到文件名，Claude Code 与 OpenCode 风格的 Agent 文件一般可直接加载，只含 `description` 和正文的最小文件可跨工具通用。

目录中发现的非法文件会被跳过并告警，不影响其他文件。通过 `--agent-file` 显式传入的文件必须合法，否则 CLI 会报错并退出。

::: warning 注意
`tools` 与 `disallowedTools` 不仅决定模型能 "看到" 哪些工具，还会在执行前再次强制检查。`subagents` 同样双重生效：系统提醒中的 Agent 类型列表只包含允许委派的 subagent，`Agent` 与 `AgentSwarm` 在实际派发前都会强制校验；唤回已有 subagent 不受此限制。权限规则仍是独立的控制层，用于决定哪些操作需要审批。
:::

作为 subagent 委派的自定义 Agent 不会携带内置 subagent 的角色框架（"你的最后一条消息就是完整交付"）。如果编写的 Agent 用于委派，请在正文中说明：其最后一条消息应当是交付给调用方的完整、自包含的结果。

### 选择 main agent

两个 CLI flag 用于选择驱动新会话的 Agent，在 print 模式（`kimi -p`）和交互式 TUI 中均可使用：

- **`--agent <name>`**：以指定 Agent 作为 main agent 启动会话。名称可以指向内置 Agent 或任何已发现的文件；名称不存在时会报错，并列出可用的 Agent。
- **`--agent-file <path>`**：以最高优先级加载一个 Agent 文件（仅本次启动）并以其启动。该 flag 只接受一个文件：不可重复传入，也不能与 `--agent` 同时使用。

两个 flag 都仅在新建会话时有效，不能与 `--session`/`--continue` 组合。Agent 在会话创建时绑定，恢复会话时会自动还原已绑定的 Agent，因此恢复时不需要（也不允许）携带这些 flag。

例如：

```sh
kimi --agent reviewer
kimi -p --agent reviewer "审查这个分支上的改动"
```

绑定的 Agent 即会话的身份，在会话首次绑定后即固定，之后不可切换。在 TUI 中，这些 flag 只绑定启动时的会话；之后在同一进程内新建的会话（例如通过 `/new`）使用默认 Agent。

定制 main agent 时，在正文中引用 `${base_prompt}` 可保留默认系统提示词文本以及已登录 Kimi Code 模型的云端指令，并在其前后追加自己的指令。正文不引用 `${base_prompt}` 时，Agent 完全拥有自己的提示词文本，适合自包含的 subagent 场景。运行环境、`AGENTS.md` 内容、Skills 目录、plugin 指令和组织指令的状态提醒独立于正文注入，不依赖 `${base_prompt}` 或 `${plugin_sections}`。

### 用 SYSTEM.md 覆盖 main agent 的系统提示词

希望永久覆盖 main agent 的系统提示词、而不必每次启动都传入 `--agent` 或 `--agent-file` 时，可以写一份 `$KIMI_CODE_HOME/SYSTEM.md`，默认位置为 `~/.kimi-code/SYSTEM.md`，随 `KIMI_CODE_HOME` 移动。文件存在且非空期间，它整体替换内置默认 main agent 的系统提示词；但只替换提示词，描述、工具集与允许委派的 subagent 列表仍沿用内置默认值。SYSTEM.md 在包括交互式 TUI 会话在内的所有启动方式下生效。

SYSTEM.md 是纯 Markdown 正文，不需要也不读取 Frontmatter。文件缺失或为空时不生效；读取失败时会告警并回退到内置提示词。

优先级上，显式意图仍然胜出：

- 项目作用域中声明了 `override: true` 的同名 Agent 文件、通过 `--agent-file` 传入的文件都排在 SYSTEM.md 之前。
- 用 `--agent` 选择其他 Agent 时，SYSTEM.md 不生效。
- 在用户作用域内部，SYSTEM.md 优先于 `agents/` 目录中扫描到的同名文件。

与普通 Agent 文件的正文一样，SYSTEM.md 在每次构建提示词时作为模板渲染，但只展开 `${base_prompt}`：

| 变量 | 内容 |
| --- | --- |
| `${base_prompt}` | 默认系统提示词。在 `SYSTEM.md` 中指内置默认提示词；在 Agent 文件中指有效默认提示词（内置默认，或存在时的 `SYSTEM.md` 覆盖）。main agent 使用已登录的 Kimi Code 模型且配置了云端指令时，内置默认提示词就是这段云端指令（见 [配置文件](../configuration/config-files.md#顶层字段) 中的 `cloud_instructions`） |

其余所有 `${...}` 占位符（包括 `${cwd}`、`${skills}`、`${agents_md}`、`${plugin_sections}`、`${product_name}`）都原样保留字面量，单独的 `$` 没有特殊含义。例如：

```markdown
我们团队使用 pnpm，不要运行 npm install。

${base_prompt}
```

## 指令文件

企业工作空间的管理员可以下发组织级系统提示词。登录企业工作空间后，Kimi Code 会在创建新会话时固化当前已获取的组织指令版本，并将同一版本应用到 main agent 及其派发的 subagent；恢复旧会话时继续使用该会话创建时的版本。组织指令优先于个人和项目指令，不需要本地配置。

全局 Kimi 专属指令可放在 `$KIMI_CODE_HOME/AGENTS.md`（默认：`~/.kimi-code/AGENTS.md`）。当你用 `KIMI_CODE_HOME` 移动数据根时，这份全局指令文件也会一起移动。跨工具通用指令仍可放在真实 OS home 下的 `~/.agents/AGENTS.md`，项目级指令仍放在项目目录中，例如 `.kimi-code/AGENTS.md` 或 `AGENTS.md`。

## 会话目录中的存储位置

subagent 的运行状态持久化到当前会话目录的 `agents/` 子目录下，每个 subagent 实例对应一个独立目录，其中包含按时间顺序记录提示词、消息历史与最终状态的 `wire.jsonl` 文件。后台 subagent 还会通过 `tasks/` 子目录暴露生命周期状态。

::: warning 注意
会话目录、wire 文件和任务记录都属于本地调试材料，可能包含用户 prompt、命令输出、仓库路径、工具返回内容或凭证痕迹。不要把这些文件直接提交到公开仓库、issue 或聊天记录里；如确需分享，请先脱敏。
:::

## 下一步

- [Hooks](./hooks.md)：在 subagent 完成等关键节点触发本地脚本通知或拦截
- [Agent Skills](./skills.md)：给 subagent 注入专业知识和工作流程
