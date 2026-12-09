# 三端功能同步（TUI / Desktop / Web）— Requirements

## Goal

把 TUI、桌面端、Web 端的功能面收敛到一份可核对的契约：

- 对 TUI 的每个内建能力，桌面/Web 要么有等价入口，要么被明确归类为“仅 TUI”并写明理由。
- 反向同理：桌面/Web 独有的能力要能解释为什么 TUI 不需要，或补上 TUI 入口。
- 本次补齐已确认的四类实质缺口：桌面/Web 的 worktree 管理、TUI 的 cron 管理、桌面/Web 的 `/advisor` 与 `/add-dir list`、TUI 的会话归档/恢复。

桌面端和 Web 端共用同一套 Vue 渲染层（`apps/desktop/src/renderer` + `packages/app-*`），Web 构建只把终端/浏览器面板替换为 stub，并通过 `desktopBridge` 隐藏原生设置页。因此“桌面/Web 同步”在本 spec 中按同一个 Vue 客户端处理；两者之间的差异必须保持“桌面原生能力在 Web 中降级”的既有约定，不得为了同步把桌面原生面板塞进 Web。

## Users

- 在 TUI、桌面 App 和浏览器之间切换、期望同一功能在三个入口都能找到的开发者。
- 维护三端一致性、需要一条可执行的检查来防止后续 TUI 新命令只落在一端的贡献者。
- 在本地 Git 仓库里用 worktree 并行开发、希望在图形界面也能创建/进入/清理 worktree 的用户。

## Definitions

- **Surface（端）**：TUI、Desktop、Web。Desktop 与 Web 共用 Vue 渲染层；TUI 是独立实现，通过 `@moonshot-ai/kimi-code-sdk` 直接驱动引擎。
- **Parity（同步）**：某能力在某一端存在，并且可以通过命令或可点击控件到达；有 en/zh 文案和对应测试。
- **Intentional divergence（有意差异）**：天然属于某一端的能力（终端仿真、原生菜单、TUI 的外部编辑器等），必须在矩阵中记录理由，而不是当作缺口。
- **Gap（缺口）**：一个端有、另一个端没有，且没有端固有的理由。

## Requirements

### R1 — 三端功能矩阵与可执行守卫

- 仓库内必须有一份书面矩阵，覆盖 TUI `BUILTIN_SLASH_COMMANDS` 的全部命令，以及桌面/Web 的能力组（会话、模式、设置、面板、账户等）和 Vue 独有命令（`/stop`、`/optimize`）与别名的 TUI 等价说明。
- 矩阵的每一行必须给出分类：`both` / `TUI-only` / `Desktop-Web-only` / `gap`，并引用证明该行状态的源码路径。矩阵是 spec 批准时的审计快照；批准后 spec 文档冻结，不作为实现期可编辑的文件。
- 必须有一个自动化测试读取 TUI 命令注册表与 Vue 客户端的 `SLASH_COMMANDS`（只读命令名，不读 alias），当某个 TUI 命令既没有同名 Vue 命令、也不在显式的 `NO_VUE_COMMAND` 表中时，测试失败。
- `NO_VUE_COMMAND` 表的两类条目都必须能对应矩阵行：
  - `TUI-only`：端固有，写 reason；
  - `both` 但等价入口不是同名命令（可点击 UI 或另一个命令）：写 reason 和等价的 UI/命令名（例如 `find` → 转录搜索，`workspace` → 账户菜单，`export-debug-zip` → `/export`）。
- 不允许把语义不同的同名 alias 当作覆盖：Vue 的 `/clipboard` alias 指向 `/copy`，与 TUI 的粘贴诊断不是同一能力，因此 `clipboard` 必须留在 `TUI-only` 表中并注明。
- 守卫测试必须证明：`/worktree`、`/advisor` 已出现在 Vue 命令集中，且 TUI 命令集包含 `/cron`。R2 的 KAP/UI 能力与 R5 的归档能力由各自任务的测试证明，验收报告逐项引用。

### R2 — 桌面/Web 的 worktree 管理

- 用户可以查看当前本地 workspace 的 worktree 列表：名称、路径、HEAD、分支、缺失状态，以及仓库根/当前 checkout。
- 用户可以创建一个 worktree：名称可选，base（分支/tag/commit）可选，branch 可选；创建失败要显示引擎返回的可操作错误（非 Git 仓库、base 不存在、名称非法、已存在、无提交等）。
- 用户可以检查一次删除：未提交文件数、独有提交数、仍打开的会话、子模块/锁定状态；确认后按引擎既有安全语义删除，支持 `discard` 选择；锁定/子模块场景需要用户显式确认并传递 `force`。
- 用户可以从 worktree 列表“在新会话中打开”：创建一个 cwd 指向该 worktree 的会话并选中它。
- 用户可以把当前会话移动到某个 worktree；会话正在运行、有待处理 prompt、压缩、后台任务或 cron 时拒绝移动，并给出明确提示（引擎 idle 检查抛 `TURN_AGENT_BUSY`，KAP 映射为 `SESSION_BUSY`）。移动复用现有 `POST /sessions/{id}:<action>` 动作路由的 `move` 动作，不新增同义路径。
- `/worktree` 在桌面/Web 打开 worktree 界面；工作区/会话菜单中有一个可发现的入口。
- 桌面和 Web 都必须可用。远程（SSH/host）workspace 不执行本地 worktree 操作，界面给出“仅本地 workspace 支持”的禁用状态，而不是报错或静默失败。
- KAP 只接受已注册的 workspace，不接受任意路径作为仓库根；所有写操作沿用现有认证；`worktree.*` 引擎错误映射为 `VALIDATION_FAILED`（400），未知 workspace 为 `WORKSPACE_NOT_FOUND`（404），不落到 `INTERNAL_ERROR`。
- 该能力不改变 TUI `/worktree` 的现有行为。

### R3 — TUI 的 cron 管理

- `/cron` 打开 cron 面板，列出当前会话主 agent 的 cron 任务：cron 表达式、下次触发时间、是否重复、prompt 摘要。`CronTaskSnapshot` 必须携带 `prompt`，不能只返回 id/cron/time。
- 用户可以创建任务：prompt、5 段 cron 表达式、是否重复；非法表达式在写入前被拒绝并显示解析器的具体原因，不创建任务。校验发生在 node-sdk 调用 `IAgentCronService.addTask` 之前（`addTask` 本身不解析表达式）。
- 用户可以删除任务；删除后列表刷新。
- 列表/创建/删除在空闲和运行中都可执行，且不会启动新的 turn。
- 没有活动会话时给出明确提示，不崩溃。
- 桌面/Web 的 `/cron` 能力保持不变；本次只补 TUI 端。

### R4 — 桌面/Web 的命令级同步

- `/advisor` 在桌面/Web 可用，形式与 TUI `handleAdvisorCommand` 对齐：
  - 无参数：打开 advisor 模型控件（桌面/Web 为设置 → Agent 页的 advisor 区块），不切换开关；
  - `on` / `enable`：若已配置 advisor model 或当前会话存在真实模型（`client.status.value.modelId` 不是 `'—'` 哨兵/空值，且在 `client.models` 中能解析到），启用 advisor；两者都没有时打开 advisor 模型控件，不凭空写 model；
  - `off` / `disable`：关闭 advisor；
  - `status`：显示启用状态、advisor model、effort；
  - 其他参数：按 TUI 语义视为模型 alias；alias 合法时打开 advisor 模型控件（桌面/Web 为 Settings → Agent；TUI 是带预选的 picker），**不直接写配置**；alias 未知时给出 warning，不修改配置；
  - 没有独立的 `model` 子命令；`model` 会像 TUI 一样被当作 alias。
- `/add-dir list` 列出当前可见 workspace 已配置的 additional dirs（`workspacesStore().visibleWorkspace?.additionalDirs`），而不是把 `list` 当作路径；无参数和路径形式保持现状。
- 两条命令都出现在斜杠菜单中，并有 en/zh 文案；命令失败时给出 warning toast，不静默。

### R5 — TUI 的会话归档/恢复

- `/sessions` 增加 Archived 作用域，列出已归档会话；Cwd / Project / All 继续只显示未归档会话。
- Archived 作用域在非 Git workspace 中也可用：session picker 的 `archivedEnabled` 必须在归档动作存在时为真，tab 可见条件是 `showTabs || archivedEnabled`；键盘 Tab/Shift+Tab、鼠标点击 tab、所有 tab strip 渲染必须使用同一条件，不能只改可见性；不能只由 `isGitRepo` 决定。
- 在未归档作用域选中会话按 `Ctrl+E` 归档：会话从当前列表移除，并显示状态提示；在 Archived 作用域按 `Ctrl+E` 恢复。不得使用未修饰的 `a`，因为该键会被搜索输入消费。
- 当前活动会话的**归档**（`archived=true`）从 picker 被拒绝：给出“先切换到其他会话”的错误，不调用归档 API，列表不变；**恢复**（`archived=false`）允许（例如当前会话被外部归档后从 Archived 作用域恢复）。
- 归档/恢复不存在的会话（引擎返回 `not_found` 或 SDK 抛 `SESSION_NOT_FOUND`）必须显示错误并保持列表不变，不能当作成功删除行。
- 归档一个正在运行、压缩中、有待处理 prompt 或后台任务的会话必须被拒绝并显示 `SESSION_BUSY` 错误，不能静默 drain 并结束 turn。
- 归档/恢复通过 session picker 的 host 回调完成：组件只触发 `onArchiveRequest(session, archived)`，由 `dialog-host.ts` / `kimi-tui.ts` 调用 SDK 并负责状态/错误显示；组件不得直接持有 harness。
- 归档不删除会话数据；现有删除行为不变。
- 失败（会话不存在、正在运行等）显示错误，不改变列表状态。
- 归档/恢复通过 SDK 完成，不依赖 KAP（TUI 走进程内引擎）。

### R6 — 文档、文案与 changeset

- 更新用户文档：TUI 斜杠命令表加入 `/cron`；worktree 指南加入桌面/Web 章节；Web 指南的能力表加入 worktree；服务端 API 文档加入 4 条 worktree 路由，并在会话动作路由中记录 `move` 动作。
- en/zh 两套文案同步；locale key、占位符、t-coverage、硬编码 prose 检查通过。
- 按仓库 changeset 规则为 CLI、桌面/Web、库改动补充 changeset；不 bump 版本。

## Out of Scope

- 把桌面原生能力搬到 Web：终端面板、内置浏览器、截图/标注、原生菜单、托盘、自动更新、桌面快捷键页。Web 构建继续用 stub 降级。
- 把以下 TUI 固有能力做成桌面命令：`/editor`、`/reload-tui`、`/web`、`/desktop`、`/exit`、`/find`（桌面已有转录搜索 UI）、`/clipboard` 诊断、`/export-debug-zip`（桌面 `/export` 已是带日志的 ZIP）。
- 会话置顶、emoji、侧边栏排序/分组、桌面端 session admin 批量表、TUI 的 `/undo <count>`；不新增 `/optimize` 命令（TUI 已有 prompt optimizer 面板/设置，见矩阵 2.3b），`/stop` 也不做 TUI 命令（`Esc` / `Ctrl+C` 已等价）。
- 远程/SSH workspace 上的 worktree 操作；跨 project 移动会话；worktree 分支删除语义的重写。
- 会话归档的批量管理 UI；改变归档的服务端语义。
- 版本号变更、发布流程、上游 ledger 的更新。

## Acceptance Overview

- `tuiParityMatrix` 守卫测试通过；矩阵中的每个 `gap` 都由 R2–R5 的对应任务与测试证据覆盖，验收报告逐项引用。
- worktree：KAP 路由、app-core 客户端、app-client 组合式、桌面/Web 对话框与命令的测试通过；Web 构建成功。
- cron：node-sdk 创建/删除 RPC、TUI `/cron` 面板与命令测试通过。
- advisor / add-dir：app-core 命令清单、桌面命令测试、en/zh 文案检查通过。
- archive：node-sdk 归档/恢复与 archived-only 列表测试、TUI 会话选择器测试通过。
- 最终 `bun run typecheck`、`bun run check:lint`、locale 检查通过，工作区无临时文件。
