# 三端功能同步（TUI / Desktop / Web）— Design

## 1. Surface model

| Surface | Implementation | Evidence |
| --- | --- | --- |
| TUI | `apps/kimi-code/src/tui`；通过 `@moonshot-ai/kimi-code-sdk`（进程内引擎）执行 | `apps/kimi-code/src/tui/commands/registry.ts`；`apps/kimi-code/src/tui/commands/dispatch.ts` |
| Desktop | Electron main + `apps/desktop/src/renderer`（Vue 3），通过 KAP `/api/v1` 与 `/api/v1/ws` 驱动 `packages/kap-server` | `apps/desktop/src/renderer/App.vue`；`apps/desktop/src/main` |
| Web | 同一套 `apps/desktop/src/renderer` 的 Web 构建（`apps/desktop/vite.web.config.ts` → `web-dist`），由 `kimi web` 提供的 KAP 服务加载 | `apps/desktop/vite.web.config.ts`；`apps/desktop/src/renderer/web-stubs/EmptyComponent.vue` |

Desktop/Web 的差异是构建期的，不是两套实现：

- `vite.web.config.ts` 把 `TerminalPanel` / `TerminalDropZone` / `TerminalResizeHandle` / `PanelTermTab` / `PanelBrowserTab` / `TerminalFontPreview` 替换为 `EmptyComponent.vue`。
- `apps/desktop/src/renderer/lib/settingsTabs.ts` 在 `desktopBridge === false` 时隐藏 `browser` 与 `shortcuts` 两个设置页。
- `PanelTabs.vue` 在 Web 中不渲染 `browser` / `term` 标签页。
- 其余 UI、store、composable、命令处理全部共用。

因此本 spec 的“桌面/Web 同步”实现一次即可；任何新能力不得引入只存在于 Electron 的依赖，否则 Web 构建会失败或运行时缺模块。

## 2. Parity method and matrix

### 2.1 Method

1. 以 TUI 的 `BUILTIN_SLASH_COMMANDS`（54 条，`registry.ts`）为左集合。
2. 以 Vue 客户端的 `SLASH_COMMANDS`（`packages/app-core/src/lib/slashCommands.ts`）与 `App.vue` 的 `handleCommand` 为右集合。
3. 对每条 TUI 命令判定：
   - `both`：Vue 有同名命令或有可点击等价入口；
   - `TUI-only`：端固有，写入豁免表并说明理由；
   - `gap`：缺失且无固有理由。
4. 对桌面/Web 独有的能力组做反向判定；GUI 固有或桌面原生能力写入矩阵的 `Desktop-Web-only` 行。

### 2.2 Matrix — TUI commands

| TUI 命令 | Vue 等价 | 分类 | 证据 |
| --- | --- | --- | --- |
| `/yolo` `/auto` `/permission` `/effort` `/theme` | `App.vue` 直接处理 | both | `App.vue` 2544-2580、2695-2706 |
| `/settings` `/experiments` `/plugins` `/mcp` `/provider` `/model` `/secondary-model` | 设置页 / 模型菜单 | both | `App.vue` 2665-2714；`settingsTabs.ts` |
| `/plan` `/spec` `/swarm` `/tower` `/goal` `/hello-world` `/workflow` | `App.vue` 直接处理 | both | `App.vue` 2218-2437、2582-2614 |
| `/new` `/clear` `/btw` `/compact` `/undo` `/fork` `/title` `/reload` `/init` `/export-md` | `App.vue` 直接处理 | both | `App.vue` 2461-2523、2615-2743 |
| `/sessions` `/tasks` `/usage` `/status` `/help` `/version` `/login` `/logout` `/feedback` `/copy` `/remote-control` `/import-sessions` | `App.vue` 直接处理 | both | `App.vue` 2615-2743 |
| `/operation` `/op` | Operation log 对话框 | both | `App.vue` 2461-2491 |
| `/superagent` | 设置页 SuperAgentPanel | both | `packages/app-components/src/settings/SuperAgentPanel.vue` |
| `/workspace` | 账户菜单 business workspace 切换 | both | `apps/desktop/src/renderer/components/UserMenu.vue`、`UserMenuWorkspaceItem.vue` |
| `/find` | 转录搜索（`TranscriptSearch.vue` + 快捷键） | both（等价 UI） | `apps/desktop/src/renderer/components/chat/TranscriptSearch.vue` |
| `/editor` `/reload-tui` `/web` `/desktop` `/exit` `/clipboard` | 端固有 | TUI-only | `registry.ts`；Web 指南 `docs/en/guides/web.md` |
| `/export-debug-zip` | 桌面 `/export` 导出带日志的 ZIP | both（等价命令 `/export`） | `packages/app-client/src/client/sessionActions.ts` `exportSession`；`packages/app-core/src/api/daemon/client.ts` `exportSession` |
| `/add-dir` | 命令已存在；`list` 子命令未处理 | both（`list` 子命令缺口 → R4） | `App.vue` 2504-2523 |
| `/advisor` | 只有设置页 advisor 区块，无命令 | gap → R4 | `packages/app-client/src/stores/config.ts` `setAdvisorConfig`；`SettingsDialog.vue` advisor 区块 |
| `/worktree` | TUI 已有完整 `/worktree` 面板；Vue 侧无实现 | gap → R2 | `apps/kimi-code/src/tui/commands/registry.ts`；`packages/agent-core-v2/src/app/worktree/worktree.ts`；`packages/node-sdk/src/kimi-harness.ts`；`packages/kap-server/src/routes/` 无 worktree |
| `/cron` | 桌面有 `/cron` + CronDialog；TUI 仅渲染触发消息 | gap → R3（TUI 侧） | `App.vue` 2668-2670；`packages/kap-server/src/routes/cron.ts`；`apps/kimi-code/src/tui/controllers/session-event-handler.ts` |
| 会话归档 | 桌面侧边栏归档/恢复 + Archived 页；TUI 只有删除 | gap → R5（TUI 侧） | `packages/app-components/src/sidebar/SessionListPanel.vue`；`packages/kap-server/src/routes/sessions.ts` `archiveSessionAction` |

### 2.3 Matrix — Desktop/Web capabilities

| 能力 | 分类 | 说明 | 证据 |
| --- | --- | --- | --- |
| 终端面板、内置浏览器、截图/标注 | Desktop-Web-only | 桌面原生 / 图形界面固有 | `apps/desktop/src/renderer/components/terminal`、`browser`；`vite.web.config.ts` |
| 原生菜单、托盘、自动更新、窗口控制 | Desktop-Web-only | Electron 固有 | `apps/desktop/src/main`；`CustomTitleBar.vue` |
| 文件树/文件预览/多标签面板 | Desktop-Web-only | 图形界面固有；TUI 用工具卡与 diff 预览 | `packages/app-components/src/FileTree*.vue`、`panelRegistry.ts` |
| session admin 批量表 | Desktop-Web-only | 桌面管理界面，TUI 无对应概念 | `packages/app-components/src/admin` |
| hosts/SSH 管理 UI | Desktop-Web-only | TUI 通过 `[environments]` 配置与 `--environment` 启动；能力存在 | `docs/en/guides/remote-environment.md` |
| 置顶/emoji/侧边栏排序 | Desktop-Web-only | 桌面 UI 偏好，TUI 无侧边栏 | `packages/app-client/src/stores/uiPreferences.ts` |
| 会话评分卡片 | both | TUI 有 survey 面板，不是缺失 | `apps/kimi-code/src/tui/controllers/survey-controller.ts` |

### 2.3b Vue-only commands

反向同样要解释：Vue 的额外命令在 TUI 有等价能力，或属于别名。

| Vue 命令 | TUI 等价 | 分类 | 证据 |
| --- | --- | --- | --- |
| `/stop` | `Esc` / `Ctrl+C` 中断当前 turn | both（等价按键） | `App.vue` 2656-2658；TUI 的 interrupt 处理 |
| `/optimize` | 设置中的 prompt optimizer 面板 | both（等价 UI） | `apps/kimi-code/src/tui/components/dialogs/prompt-optimize-panel.ts`、`prompt-optimizer-settings.ts` |
| `/cron` | R3 补齐后的 TUI `/cron` | both（R3 补齐） | `App.vue` 2668-2670；`packages/kap-server/src/routes/cron.ts` |
| `/clear` `/reset` | TUI `/new`（别名 `clear`）；`/reset` 是 Vue 侧 alias | both（别名） | `packages/app-core/src/lib/slashCommands.ts`（`/clear` 命令、`/reset` alias）；`registry.ts`（`new` 的 `clear` 别名） |
| `/export` | Vue 的 ZIP 导出；TUI 对应 `/export-debug-zip`（TUI `/export` 是 `/export-md` 的 markdown 别名，不是 ZIP） | both（等价命令 `/export-debug-zip`） | `App.vue` 2632-2634；`packages/app-client/src/client/sessionActions.ts` `exportSession`；`registry.ts`（`export-md` 的 `export` 别名） |
| `/op` | Vue `/op` 命令；TUI `/operation` 的 `op` 别名 | both（别名） | `SLASH_COMMANDS`；`registry.ts` |

### 2.4 Guard test

矩阵是 spec 批准时的审计快照（批准后不可编辑）；守卫测试把其中的命令级结论变成可执行断言。`/clipboard` 在 Vue 的 `SLASH_COMMAND_ALIASES` 中映射到 `/copy`，但 TUI 的 `/clipboard` 是粘贴诊断，语义不同——guard 不把 alias 当作覆盖，`clipboard` 留在 `TUI-only` 表中。

新增 `apps/desktop/tests/renderer/tuiParityMatrix.test.ts`（Vitest，源码级读取，避免把 TUI 的 i18n 单例与 pi-tui 拉进 jsdom）：

- 从 `apps/kimi-code/src/tui/commands/registry.ts` 提取 `name: '<command>'`；
- 从 `packages/app-core/src/lib/slashCommands.ts` 提取 `SLASH_COMMANDS` 的 `name: '/<command>'`；不读 `SLASH_COMMAND_ALIASES`；
- 一个显式的 `NO_VUE_COMMAND` 表，每条对应矩阵行并带 reason：
  - `TUI-only`：`editor`、`reload-tui`、`web`、`desktop`、`exit`（端固有）；`clipboard`（TUI 粘贴诊断；Vue `/clipboard` alias 指向 `/copy`，不是同一能力）；
  - `both` 但等价入口不是同名命令（可点击 UI 或另一个命令）：`find` → `TranscriptSearch.vue`；`workspace` → 账户菜单 business workspace 切换；`export-debug-zip` → `/export` 带日志 ZIP；
- 断言：`TUI commands - Vue command names - NO_VUE_COMMAND = ∅`；表中每一项都真实存在于 TUI 列表；`both` 条目必须给出 `equivalent` 名称；
- 断言 `/worktree`、`/advisor` 已出现在 Vue 命令集中，且 TUI 命令集包含 `cron`；
- 失败信息打印缺失命令与建议（“在 app-core 增加命令，或把理由/等价入口写进 NO_VUE_COMMAND”）。
- R2 的 KAP/UI 能力与 R5 的归档能力没有同名命令可断言，由各自任务的测试证明；本守卫只负责命令级集合。

## 3. R2 — Worktrees on Desktop/Web

### 3.1 Data flow

```
WorktreeDialog.vue
  → useWorktrees() (app-client)
    → getKimiWebApi() (app-core)
      → KAP /api/v1/workspaces/{id}/worktrees[...]
        → IWorktreeService (agent-core-v2, App scope)
          → git worktree ...
```

TUI 继续走 `KimiHarness` → `IWorktreeService`，不改。

### 3.2 KAP contract

新增 `packages/kap-server/src/protocol/rest-worktree.ts`（zod，snake_case）：

```ts
worktreeSchema = {
  path: string; name: string; head?: string; branch?: string;
  missing: boolean; managed: boolean;
}
worktreeListingSchema = {
  repo_root: string; current_checkout_root: string; bare: boolean;
  repo_branch?: string; repo_head?: string; worktrees: worktreeSchema[];
}
createWorktreeRequestSchema = { name?: string; base?: string; branch?: string } // .strict()
createdWorktreeSchema = {
  worktree: worktreeSchema; repo_root: string; source_root: string; cwd: string;
  cwd_fallback: boolean; copied_files: string[]; source_dirty: boolean;
}
inspectWorktreeRemovalRequestSchema = {
  path: string; delete_branch?: boolean; exclude_session_id?: string;
} // .strict()
worktreeRemovalCheckSchema = {
  path: string; missing: boolean; branch?: string;
  uncommitted_files: number; unique_commits: number;
  open_session_ids: string[]; closed_session_count: number;
  has_submodules?: boolean; locked?: boolean;
}
removeWorktreeRequestSchema = inspectWorktreeRemovalRequestSchema.extend({
  discard: { uncommitted_files: number; unique_commits: number } | 'all';
  force?: boolean;
}) // .strict()
```

新增 `packages/kap-server/src/routes/worktrees.ts`，在 `registerApiV1Routes.ts` 注册：

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/workspaces/{workspace_id}/worktrees` | `IProjectService.get(id)`；`undefined` 时直接返回 `errEnvelope(WORKSPACE_NOT_FOUND)`（404）→ `IWorktreeService.list(workspace.root)` |
| POST | `/workspaces/{workspace_id}/worktrees` | `create({ cwd: workspace.root, ...body })` |
| POST | `/workspaces/{workspace_id}/worktrees::inspect-removal` | `resolveCheckout(workspace.root)` 取 `repoRoot` → `inspectRemoval({ repoRoot, path, deleteBranch: body.delete_branch ?? false, excludeSessionId: body.exclude_session_id })` |
| POST | `/workspaces/{workspace_id}/worktrees::remove` | 同上 → `remove({ repoRoot, path, deleteBranch: body.delete_branch ?? false, excludeSessionId, discard: body.discard === 'all' ? 'all' : { uncommittedFiles: body.discard.uncommitted_files, uniqueCommits: body.discard.unique_commits }, force })` |

`defineRoute` 只把 `{param}` 转成 `:param`（`packages/kap-server/src/middleware/defineRoute.ts`），单个 `:` 会被 find-my-way 当作参数。动作后缀必须写成双冒号 `::inspect-removal` / `::remove`，发布到 OpenAPI 后是单冒号 `/worktrees:inspect-removal` / `/worktrees:remove`（与 `/mcp/servers::test` 的既有约定一致）；app-core 客户端调用的是发布后的单冒号路径。

`InspectWorktreeRemovalInput.deleteBranch` 是必填 `boolean`，wire 的 `delete_branch` 可选，路由必须默认 `false`；`RemoveWorktreeInput.discard` 的计数对象使用 camelCase，wire 是 `{ uncommitted_files, unique_commits }`，必须显式映射，不能把 wire 对象直接展开给引擎。

约定：

- 只接受已注册的 workspace id；不提供“任意 cwd”入口。远程 workspace 在本地 `IProjectService` 中不存在，返回 `WORKSPACE_NOT_FOUND`；桌面客户端在 `workspace.hostId !== undefined` 时直接禁用 worktree 入口。
- `WORKTREE_*` 错误当前不在 `packages/kap-server/src/transport/errors.ts` 的 `KIMI_TO_PROTOCOL` 中，`sendMappedError` 会回退到 `INTERNAL_ERROR`（500）。本任务先在该表补映射：`WORKTREE_NOT_GIT_REPO`、`WORKTREE_NO_COMMITS`、`WORKTREE_BASE_NOT_FOUND`、`WORKTREE_INVALID_NAME`、`WORKTREE_ALREADY_EXISTS`、`WORKTREE_GIT_FAILED`、`WORKTREE_INCLUDE_FAILED`、`WORKTREE_CANCELLED`、`WORKTREE_NOT_FOUND`、`WORKTREE_HAS_UNCOMMITTED`、`WORKTREE_HAS_UNIQUE_COMMITS`、`WORKTREE_IN_USE` → `VALIDATION_FAILED`。未知 workspace 仍返回 `WORKSPACE_NOT_FOUND`（404）；不再落 `INTERNAL_ERROR`。
- `schema:refresh` 更新 `schema/openapi.json`、`contract.txt`、`apiSurface` 快照。

会话移动复用现有的泛化动作路由，不新增同义路径：

- `POST /sessions/{tail}`（`sessions.ts` 已有的 `sessionActionRoute`）已经由 `sessionActions` 表分发 `fork/compact/undo/archive/restore/reload/...`。新增：
  - `packages/kap-server/src/protocol/rest-session.ts`：`SessionAction` 联合类型加入 `'move'`，并新增 `moveSessionRequestSchema = z.object({ work_dir: z.string().min(1) }).strict()`；
  - `packages/kap-server/src/routes/sessions.ts`：本地 `SessionAction` 联合类型加入 `'move'`；`sessionActionRequestSchema`（泛化路由的 `.strict()` body）增加 `work_dir: z.string().min(1).optional()`——不加这个键，路由会在分发前以 400 拒绝 `work_dir`；`sessionActions.move = { body: moveSessionRequestSchema, handle: moveSessionAction }` 再要求必填；
  - `packages/kap-server/src/openapi/transforms.ts`：`sessionActionDocs` 是 `Record<Exclude<SessionAction, ExperimentalSessionAction>, SessionActionDoc>`，必须补 `move: { response: getSessionResponseSchema, body: moveSessionRequestSchema, bodyRequired: true }`，否则 typecheck 失败；OpenAPI 会投影为 `/api/v1/sessions/{session_id}:move`，operationId `runSessionMoveAction`；
  - `moveSessionAction`：直接调用 `ISessionManager.moveToWorkDir({ sessionId, workDir: body.work_dir })`，返回的是 `ISessionScopeHandle`；必须用 `toLiveWireSession(core, handle)` 转成 wire session 再 `reply.send(okEnvelope(session, req.id))`，不能直接返回 handle。引擎的 `assertSessionIdleForMove` 已经检查 loop / pending prompt / compaction / background task / cron，并在忙时抛 `ErrorCodes.TURN_AGENT_BUSY`；在 `KIMI_TO_PROTOCOL` 中把 `TURN_AGENT_BUSY` 映射为 `SESSION_BUSY`（409），不要另写一套只覆盖 running/compaction 的检查。
- `schema:refresh` 会更新 `openapi.json` 的 `:move` 路径与 `work_dir` body；不要另建 `/sessions/{id}:move` 路由，否则会被泛化路由遮蔽或产生重复动作。

### 3.3 app-core contract

`packages/app-core/src/api/types.ts`：

```ts
AppWorktree, AppWorktreeListing, AppCreatedWorktree, AppWorktreeRemovalCheck
```

`packages/app-core/src/api/daemon/wire.ts`：对应 snake_case wire 类型。

`packages/app-core/src/api/daemon/client.ts`：

```ts
listWorktrees(workspaceId: string): Promise<AppWorktreeListing>
createWorktree(workspaceId: string, input: { name?; base?; branch? }): Promise<AppCreatedWorktree>
inspectWorktreeRemoval(workspaceId: string, input: {...}): Promise<AppWorktreeRemovalCheck>
removeWorktree(workspaceId: string, input: {...}): Promise<void>
moveSession(sessionId: string, workDir: string): Promise<AppSession>
```

导出到 `packages/app-core/src/api/index.ts`；映射测试覆盖 snake_case ↔ camelCase。还必须同步：

- `packages/app-core/src/api/types.ts` 的 `KimiWebApi` 接口加入这五个方法（`hostRouting.ts` 的 `ROUTES` 是 `as const satisfies Record<keyof KimiWebApi, Route>`，缺一个就 typecheck 失败）；
- `packages/app-core/src/api/hostRouting.ts` 为每个方法补 route 条目与 handler；worktree 是本地 workspace 操作，按现有 host 路由策略标注（远程 workspace 不应被路由到本地实现）。

### 3.4 app-client

新增 `packages/app-client/src/composables/useWorktrees.ts`（与 `usePlugins`、`useSlashMenu` 等同目录；不在 `stores/` 新建第二个状态容器）：

- `listing`, `loading`, `creating`, `error`
- `refresh(workspaceId)`, `create(workspaceId, input)`, `inspectRemoval(workspaceId, input)`, `remove(workspaceId, input)`
- `openSessionAt(workspaceId, path): Promise<AppSession>`：调用 `api.createSession({ cwd: path })`（不传 `workspace_id`，让引擎按 linked worktree 解析 project；KAP 的 `workspace_id + metadata.cwd` 组合要求 cwd 等于 workspace root，不能用于 worktree），返回服务端创建的 session；不在这里选择会话（app-client 的 `selectSession` 不是可导入的独立导出，只有 `useKimiWebClient()` 返回值上的 `client.selectSession`）。
- `moveCurrentSession(sessionId, path): Promise<AppSession>`：调用 `api.moveSession`，返回移动后的 session；不在这里刷新会话视图，由调用方决定 `client.reloadSession`。

### 3.5 Desktop/Web UI

新增 `apps/desktop/src/renderer/components/dialogs/WorktreeDialog.vue`：

- props：`open: boolean`、`workspace: WorkspaceView | null`、`activeSessionId: string | null`、`sessionBusy: boolean`（`@moonshot-ai/app-core/client/types` 的 `WorkspaceView`，与 App.vue 的 `visibleWorkspace` 一致；只需要 `id` 与 `hostId`）；emit `close`、`session-opened(sessionId)`、`session-moved(sessionId)`。用 `workspace.id` 调 API，用 `workspace.hostId !== undefined` 判断远程；用 `activeSessionId` 执行 Move；`sessionBusy === true` 时禁用 Move。组件不自己查 store，避免与打开的 workspace 不一致。
- 顶部：repo 分支/HEAD、当前 checkout、刷新按钮。
- 列表：名称、路径、分支/HEAD、`missing`/`managed` 标签；当前 checkout 行标记。
- 创建区：name（可选）、base（可选）、branch（可选）+ Create；创建中禁用并显示 spinner。
- 行操作：Open session、Move current session（有活动会话且空闲时）、Delete。
- Delete：先 `inspectRemoval`；确认框展示 `uncommitted_files` / `unique_commits` / `open_session_ids` / `has_submodules` / `locked`；用户选择 `discard`（`all` 或具体计数），锁定/子模块/强制场景提供 `force` 开关；确认后调用 `remove` 并带上 `force`。
- 远程 workspace：整页禁用并显示“仅本地 workspace 支持 worktree”。
- 错误：`useWorktrees().error` 渲染为 Banner，不吞。

入口：

- `App.vue` 增加 `showWorktreeDialog`、`worktreeWorkspace: WorkspaceView | null` 与 `/worktree` 分支：用 `if (cmd === '/worktree' || cmd.startsWith('/worktree '))` 放在 `switch (cmd)` 之前（switch 只匹配完整字符串，`/worktree foo` 永远到不了 case）；无参数时 `worktreeWorkspace.value = visibleWorkspace.value` 并打开，带未知子命令时 notify 用法。slash 条目用 `acceptsInput: false`，不要 `noArgs: true`（否则 `/worktree foo` 在 composer 被判 invalid，到不了 handler）。模板用 `:workspace="worktreeWorkspace"`、`:active-session-id="client.activeSessionId.value"`、`:session-busy="client.working.value"` 传参，并处理 `@session-opened="(id) => client.selectSession(id)"` 与 `@session-moved="(id) => client.reloadSession(id)"`。
- 工作区菜单：`packages/app-components/src/sidebar/WorkspaceMenu.vue` 增加 “Worktrees…” `MenuItem`（仅 `!isRemoteTarget`），点击调用 `openWorktrees(target.id)`。该函数来自 `packages/app-client/src/contracts.ts` 的模块级注册表（与 `openModelPicker` / `openArchivedSettings` 同模式）：新增 `registerWorktreeOpener` / `openWorktrees`；App.vue 注册 opener，按 `workspaceId` 从 workspaces store 解析出 `WorkspaceView` 赋给 `worktreeWorkspace`（不能忽略 id 直接沿用 `visibleWorkspace`），再打开。这样菜单在 `app-components` 内不需要 prop drilling，也没有 `desktopBridge` 条件，Web 可见。
- i18n：`packages/app-i18n/src/locales/en/worktree.ts` + `zh/worktree.ts`（含 `worktree.menu`），并在 locales 索引注册；`commands.worktree.desc` 放在现有的 `locales/en/commands.ts` + `zh/commands.ts`，因为 `/worktree` 的 `desc` 引用它。

### 3.6 TUI

不改 `/worktree` 的行为；新增的桌面命令只影响 Vue 侧。守卫测试断言 `/worktree` 已出现在 Vue 命令集中。

## 4. R3 — TUI cron management

### 4.1 node-sdk

`packages/node-sdk/src/rpc.ts`：

```ts
abstract createCronTask(input: SessionIdRpcInput & { cron: string; prompt: string; recurring?: boolean }): Promise<CronTaskInfo>;
abstract deleteCronTask(input: SessionIdRpcInput & { taskId: string }): Promise<boolean>;
```

`packages/node-sdk/src/sdk-rpc-client-v2.ts`：取主 agent 的 `IAgentCronService`（与 `getCronTasks` 相同的 `agentScope` + `handleOf(MAIN_AGENT_ID)` 路径），`addTask({ cron, prompt, recurring })` / `removeTasks([taskId])`，返回 `{ id, cron, prompt, createdAt, recurring, lastFiredAt, nextFireAt }`。

**校验必须发生在 `addTask` 之前**：`AgentCronService.addTask` 只生成 id/createdAt 并写入任务，不解析表达式（`packages/agent-core-v2/src/features/cron/cronService.ts`），解析在 KAP 路由里做。node-sdk 在 `createCronTask` 中先用 `parseCronExpression` 解析；非法表达式抛 `KimiError(ErrorCodes.CRON_EXPRESSION_INVALID, ...)`，不调用 `addTask`。

`parseCronExpression` 目前只从 `#/features/cron/internal/cron-expr` 导出，直接深导入会被 `check-deep-imports` 判为违规（`deep-import-baseline.txt` 只允许 kap-server 的站点）。因此先在 `packages/agent-core-v2/src/index.ts` 增加一个公共导出（`export { parseCronExpression } from '#/features/cron/internal/cron-expr';`），node-sdk 从 `@moonshot-ai/agent-core-v2` 根导入；不要新增深导入基线条目。

`CronTaskSnapshot`（`packages/node-sdk/src/types.ts`）增加 `prompt: string`；`getCronTasks` 的映射补上 `task.prompt`，否则 TUI 无法展示 prompt 摘要。

`packages/node-sdk/src/session.ts`：`createCronTask(input)`、`deleteCronTask(taskId)`；`packages/node-sdk/src/types.ts` 导出 `CreateCronTaskInput` / `CronTaskInfo`。

### 4.2 TUI

- `apps/kimi-code/src/tui/commands/registry.ts`：`/cron`，priority 60，`availability: 'always'`，描述 `tui.slashCommands.cron`。
- `apps/kimi-code/src/tui/commands/dispatch.ts`：在命令分发 switch 中增加 `case 'cron'` 并调用 `handleCronCommand(host, args)`。该文件对每个命令都有显式分支，缺这一句 `/cron` 会落入默认 skill 分支。
- `apps/kimi-code/src/tui/commands/cron.ts`：
  - `runCronCommand(host, args)`：`list` 或无参数打开面板；未知子命令显示用法。
  - `session.createCronTask` / `deleteCronTask` / `getCronTasks`。
- `apps/kimi-code/src/tui/components/dialogs/cron-panel.ts`：
  - 列表：`cron` 表达式、下次触发（本地时间）、`recurring`、prompt 截断；空状态提示。
  - 键位：`n` 新建（表单：cron、prompt、recurring），`x` 删除当前行（二次确认 `y`），`r` 刷新，`Esc` 关闭。
  - 新建/删除后重新拉取列表；错误显示在面板 notice 区。
- i18n：`apps/kimi-code/src/i18n/locales/en.ts` / `zh.ts` 的 `tui.cron.*`。
- 文档：`docs/en|zh/reference/slash-commands.md` 加 `/cron`。

## 5. R4 — Desktop/Web command parity

### 5.1 `/advisor`

- `packages/app-core/src/lib/slashCommands.ts`：新增 `{ name: '/advisor', desc: 'commands.advisor.desc', acceptsInput: true, argHint: 'commands.advisor.argHint' }`。
- `apps/desktop/src/renderer/App.vue`（镜像 `apps/kimi-code/src/tui/commands/config.ts` 的 `handleAdvisorCommand`）：
  ```ts
  const advisorConfig = () => configStore().config?.advisor;
  const currentModel = () => {
    const id = client.status.value.modelId;
    return id.length > 0 && id !== '—' && client.models.value.some((m) => m.id === id) ? id : undefined;
  };
  ```
  - 无参数：`openSettingsTab('agent')`（advisor 区块在 Agent 设置页），不切换开关；
  - `on` / `enable`：`const model = advisor.model ?? currentModel()`；`advisor.model` 或 `model` 存在时 `setAdvisorConfig({ enabled: true, ...(advisor.model ? {} : { model }) })`；两者都没有时打开 Settings → Agent，不写 model（`'—'` 哨兵不算模型）；
  - `off` / `disable`：`{ enabled: false }`；
  - `status`：notify enabled/model/effort；
  - 其他参数：视为模型 alias；在 `activeModels` / `client.models` 中校验，合法时 `openSettingsTab('agent')`（不调用 `setAdvisorConfig`，与 TUI 打开 picker 一致），未知则 warning toast；
  - 失败：warning toast。
  - 没有独立的 `model` 子命令；`model` 会被当作 alias，与 TUI 一致。
- i18n：`packages/app-i18n/src/locales/en/commands.ts` + `zh/commands.ts`。
- 测试：`packages/app-core/test/slashCommands.test.ts`；`apps/desktop/tests/renderer/tuiParityCommands.test.ts` 增加源码断言（`setAdvisorConfig` 只在 on/off 路径、`openSettingsTab('agent')` 在无参数/alias 路径、未知 alias 的 warning 分支、alias 分支不调用 `setAdvisorConfig`）。

### 5.2 `/add-dir list`

- `App.vue` `/add-dir` 分支：`arg.toLowerCase() === 'list'` 时读取 `workspacesStore().visibleWorkspace?.additionalDirs ?? []`（App.vue 已从 `workspaces` 解构 `visibleWorkspace`），notify `commands.addDir.listTitle` + 换行路径；空列表用 `commands.addDir.listEmpty`。
- 无参数与路径形式保持现有逻辑。
- i18n：`commands.addDir.listTitle` / `listEmpty`。
- 测试：`tuiParityCommands.test.ts` 的 `/add-dir` 源码块断言 `list` 分支与 `additionalDirs`。

## 6. R5 — TUI session archive

### 6.1 node-sdk

- `ListSessionsOptions` 增加 `archivedOnly?: boolean`。
- `listSessionsPage`：`archivedOnly` 时强制 `includeArchived: true`，过滤 `summary.archived === true`；分页按现有“short page 继续拉取”的模式补齐（与 scoped 分支一致）。
- `rpc.ts`：`abstract setSessionArchived(input: SessionIdRpcInput & { archived: boolean }): Promise<void>`。
- `sdk-rpc-client-v2.ts`：调用 `setSessionArchived(this.engineAccessor, sessionId, archived)`；引擎返回 `ColdSessionArchiveOutcome`（`'updated' | 'not_found'`），`'not_found'` 必须转成 `KimiError(ErrorCodes.SESSION_NOT_FOUND, ...)` 抛出，不能静默成功。归档（`archived=true`）前先检查 live session 的 main agent：`IAgentLoopService` running、`IAgentFullCompactionService.compacting !== null`、待处理 prompt 或后台任务时抛 `KimiError(ErrorCodes.SESSION_BUSY)`；否则引擎的 `archive()` 会 drain agents 并结束运行中的 turn。`@moonshot-ai/agent-core-v2` 的 `project/sessionLifecycle/coldSessionArchive` 已导出；若根导出缺失，在该包 index 增加导出。
- `kimi-harness.ts` / `session.ts`：`archiveSession(id)` / `restoreSession(id)` 或 `setSessionArchived(id, archived)`。
- 测试：归档后 `listSessions()` 不含；`listSessions({ archivedOnly: true })` 含；恢复后回到普通列表；`listSessionsPage` 在归档项与活跃项混合时仍能填满一页；归档一个不存在的 id 抛 `SESSION_NOT_FOUND`；归档一个运行中的会话抛 `SESSION_BUSY` 且会话仍在普通列表。

### 6.2 TUI

- `apps/kimi-code/src/tui/components/dialogs/session-picker.ts`：
  - `SessionsScope` 增加 `'archived'`；`SESSION_TABS` 增加 `{ scope: 'archived', labelKey: 'tui.dialogs.sessionPicker.tabArchived' }`。
  - `session-rows.ts`（或现有 row 构造）在 `archived` 行显示归档标签。
  - 键位：`Ctrl+E`（`Key.ctrl('e')`，在 `this.list.handleKey(data)` 之前处理，避免被搜索输入消费）在非 archived 作用域归档选中会话；在 archived 作用域恢复。组件只调用新增的 `onArchiveRequest(session, archived)` 回调，不直接持有 harness。
  - 组件选项增加 `archivedEnabled?: boolean`；组件内用一个 `tabsVisible = this.showTabs || this.archivedEnabled === true` 供所有 tab 路径使用：Tab/Shift+Tab 切换、tab 鼠标点击、三处 `pushTabStrip` 调用、hints 里的 `hintTab`。只改渲染会让 Archived tab 可见但键盘/鼠标不可达。`dialog-host.ts` 继续传 `showTabs: isGitRepo === true`，并新增 `archivedEnabled: this.host.archiveSessionFromPicker !== undefined`——这样非 git workspace 也显示且可切换 Archived tab，而 Cwd/Project/All 的原有 `showTabs` 语义不变。
  - `kimi-tui.ts` / `controllers/dialog-host.ts` 按 `onDeleteRequest` 的现有接线方式实现该回调：`dialog-host.ts` 转发到 host；`kimi-tui.ts` 先检查 `archived === true && session.id === this.state.appState.sessionId`，是则 `showError(t('tui.statusMessages.cannotArchiveCurrentSession'))` 并返回（不调 API、不动列表）；`archived === false` 的恢复允许。否则调用 `harness.setSessionArchived(id, archived)`（`not_found`/`SESSION_BUSY` 会 reject）。成功后按 `deleteSessionFromPicker` 的既有模式处理：先 `this.state.sessions = this.state.sessions.filter(row => row.id !== id)`，再 `fetchSessions`，校验 `sessionPickerRequestToken` 未变且 `activeDialog === 'session-picker'` 后 `remountSessionPicker()`，最后 `showStatus`；失败 `showError`，不 filter/remount。只调 `fetchSessions` 不够——已挂载的 picker 在挂载时复制了 `state.sessions`，行不会消失。
  - Hints 行加入 `Ctrl+E archive` / `Ctrl+E restore`（i18n）。
- `kimi-tui.ts` 的 `loadSessionPickerPage`：`scope === 'archived'` 时 `listSessionsPage({ includeArchived: true, archivedOnly: true, limit, before })`，不带 workDir（跨 workspace 的归档视图）。
- i18n：`tui.dialogs.sessionPicker.tabArchived`、`hintArchive`、`hintRestore`、`archivedTag`、`archiveDone`、`restoreDone`。
- 测试：`session-picker.test.ts` 覆盖第四个 tab、`archivedEnabled: true` 时 tab 可见（即使 `showTabs: false`）、`Ctrl+E` 调用 `onArchiveRequest`、archived 行标签；`kimi-tui` 的 fetch 测试覆盖 `archivedOnly` 参数；`dialog-host.ts` 用源码断言 `archivedEnabled` 接线；`kimi-tui` 的 archive 回调用一个 mock host 证明：成功到达 `harness.setSessionArchived` 并移除行/remount；归档当前会话被拒绝且不调 API；恢复当前会话允许；`not_found`/`SESSION_BUSY` reject 时 `showError` 且列表不变。

## 7. Rejected alternatives

| Alternative | Why rejected |
| --- | --- |
| Worktree 放进设置页 | 设置页是全局配置，worktree 是当前仓库/workspace 的操作；且设置页在 Web 中可用但没有会话上下文 |
| KAP 接受任意 `cwd` 的 worktree 路由 | 任意路径会触发 git 写操作，扩大本地服务的攻击面；workspace-scoped 已覆盖第一方需求 |
| 只做 session-scoped worktree 路由 | workspace 视图没有活动会话时也要能查看/创建 worktree |
| 在 `POST /sessions` 中放宽 `workspace_id + cwd` 的相等校验 | 核心会话创建契约（`AGENTS.md` 要求向后兼容）不为一个 UI 便利让步；改用 `workspace_root`/implicit project 或 move |
| TUI cron 只做 `/cron add/remove` 子命令 | 桌面有可浏览的 CronDialog；面板与 `tasks` 浏览器的交互一致，且能展示 next fire |
| TUI 归档混合进 Active 列表 | 归档会话与活跃会话混排会让分页和“最近会话”语义混乱；独立作用域与桌面 Archived 页对齐 |
| Advisor 只保留设置项 | 用户明确要求三端同步；TUI 已有命令语法，补命令成本低 |
| 把 Web 终端/浏览器也做成“同步” | 浏览器无法提供 Electron 的 PTY/嵌入视图；既有构建用 stub 明确降级，属于 out of scope |

## 8. Risks and mitigations

- **KAP 测试预算**：worktree e2e 要跑真实 `git`，可能超过 `kap-server` 默认 1s/用例。放在 `test/worktrees.e2e.test.ts`（`bunfig.toml` 已忽略 `**/*.e2e.test.ts`），验证时必须加 `--path-ignore-patterns ''` 覆盖包内忽略规则，并用 `--timeout 30000`；命令里要能看到非零用例数（Bun 会打印 `N pass`），0 个用例视为失败。确保 `test:heavy` 覆盖它。
- **worktree 内创建会话的 project 归属**：`POST /sessions` 在 `workspace_id + metadata.cwd` 下要求 cwd 等于 workspace root。方案是 `openSessionAt` 只传 `cwd`（implicit project），由 `IProjectService.resolveImplicit` 的 checkout 解析把 linked worktree 归入同一 project；如果服务端把它注册成独立 workspace，会话仍可用，但侧边栏分组可能不同。测试要断言 session 的 cwd 与可打开性；project 归属作为已知限制记录在 PR 描述里，不阻塞。
- **移动忙碌会话**：`moveToWorkDir` 的 `assertSessionIdleForMove` 已检查 loop / pending prompt / compaction / background task / cron，并抛 `TURN_AGENT_BUSY`；KAP 必须把这个 code 映射为 `SESSION_BUSY`，否则会落到 500。不要另写只覆盖 running/compaction 的检查。
- **归档分页**：`archivedOnly` 在客户端过滤会缩短页；实现必须循环拉取直到填满或耗尽，避免空页带 cursor。
- **Web 构建**：worktree 对话框不能 import `apps/desktop/src/main`、`node-pty`、Electron bridge；用 `bun run build:web` 验证。
- **i18n 门禁**：两端 locale 树都必须加 key；`check:locale-keys`、`check:locale-placeholders`、`check:t-coverage`、`check:no-hardcoded-prose` 是硬门禁。
- **Parity 守卫的脆弱性**：源码正则提取命令名依赖 `name: '...'` 的稳定写法；加注释说明，并在失败信息里给出修复指引。若后续重构注册表，同步更新守卫。

## 9. Verification plan

按包由窄到宽：

```sh
cd packages/kap-server && bun test --isolate --timeout 30000 --path-ignore-patterns '' test/worktrees.e2e.test.ts
cd packages/kap-server && bun run schema:refresh
cd packages/kap-server && bun test --isolate test/apiSurface.test.ts test/apiSurface.snapshot.test.ts test/openapi.test.ts
cd packages/app-core && bun test --isolate test/worktrees.test.ts test/slashCommands.test.ts
cd packages/app-client && bun test --isolate test/worktrees.test.ts
cd packages/node-sdk && bun test --isolate --timeout 30000 test/cron.test.ts test/session-archive.test.ts
cd apps/kimi-code && bun test --isolate test/tui/commands/cron.test.ts test/tui/components/dialogs/cron-panel.test.ts test/tui/components/dialogs/session-picker.test.ts
cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/worktreeDialog.test.ts tests/renderer/tuiParityMatrix.test.ts tests/renderer/tuiParityCommands.test.ts
cd apps/desktop && bun run typecheck
cd apps/desktop && bun run build:web
bun run check:locale-keys
bun run check:locale-placeholders
bun run check:t-coverage
bun run check:no-hardcoded-prose
bun run typecheck
bun run check:lint
```

手工检查（有可用的本地环境时）：`bun run dev:web` + `KIMI_SERVER_URL` 指向 `bun run dev:server`，在浏览器打开一个 git workspace，执行 `/worktree`，创建、打开、移动、删除；记录截图或命令输出作为证据。若环境不可用，以组件测试 + `build:web` 作为替代证据，并在验收报告中标记“未做浏览器手检”。
