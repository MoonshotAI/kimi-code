# 三端功能同步（TUI / Desktop / Web）— Tasks

任务按“先服务端、再客户端/UI、最后守卫与门禁”的顺序执行。每个任务都给出可运行的验证命令和可观察的通过条件；验收报告按任务编号逐条对应。

## Phase 1 — Worktree 服务端（R2）

### T1.1 KAP worktree 路由与协议

- Covers: R2
- 新增 `packages/kap-server/src/protocol/rest-worktree.ts`：`worktreeSchema`、`worktreeListingSchema`、`createWorktreeRequestSchema`（`.strict()`）、`createdWorktreeSchema`、`inspectWorktreeRemovalRequestSchema`（`.strict()`）、`worktreeRemovalCheckSchema`、`removeWorktreeRequestSchema`（`.strict()`）。
- 新增 `packages/kap-server/src/routes/worktrees.ts`，并在 `registerApiV1Routes.ts` 注册（`defineRoute` 的 path 中动作后缀写双冒号 `::`，发布后是单冒号；单冒号会被当作路由参数）：
  - `GET /workspaces/{workspace_id}/worktrees`
  - `POST /workspaces/{workspace_id}/worktrees`
  - `POST /workspaces/{workspace_id}/worktrees::inspect-removal`（发布为 `/worktrees:inspect-removal`）
  - `POST /workspaces/{workspace_id}/worktrees::remove`（发布为 `/worktrees:remove`）
- 通过 `IProjectService.get(id)` 解析 workspace；`get` 返回 `undefined` 时路由直接 `reply.send(errEnvelope(ErrorCode.WORKSPACE_NOT_FOUND, ...))`（不要抛 `Error2(ErrorCodes.WORKSPACE_NOT_FOUND)`：该 code 不在 `KIMI_TO_PROTOCOL` 中，`sendMappedError` 会落 `INTERNAL_ERROR` 500）；通过 `IWorktreeService.list/create/inspectRemoval/remove` 执行；`inspect-removal`/`remove` 的 `repo_root` 用 `resolveCheckout(workspace.root)` 解析，不接受请求体里的任意仓库根。
- 引擎 `InspectWorktreeRemovalInput.deleteBranch` 是必填 `boolean`，wire 的 `delete_branch` 可选，路由默认 `false`；`RemoveWorktreeInput.discard` 的计数对象是 camelCase `{ uncommittedFiles, uniqueCommits }`，wire 是 `{ uncommitted_files, unique_commits }`，必须显式映射；不能把 wire 对象直接展开给引擎。
- 在 `packages/kap-server/src/transport/errors.ts` 的 `KIMI_TO_PROTOCOL` 中补齐 `WORKTREE_*` 映射（`WORKTREE_NOT_GIT_REPO`、`WORKTREE_NO_COMMITS`、`WORKTREE_BASE_NOT_FOUND`、`WORKTREE_INVALID_NAME`、`WORKTREE_ALREADY_EXISTS`、`WORKTREE_GIT_FAILED`、`WORKTREE_INCLUDE_FAILED`、`WORKTREE_CANCELLED`、`WORKTREE_NOT_FOUND`、`WORKTREE_HAS_UNCOMMITTED`、`WORKTREE_HAS_UNIQUE_COMMITS`、`WORKTREE_IN_USE` → `VALIDATION_FAILED`）。当前这些 code 不在表中，`sendMappedError` 会回退到 `INTERNAL_ERROR`（500）。
- 引擎 `worktree.*` 错误经 `sendMappedError` 映射为 `VALIDATION_FAILED`（400），保留引擎消息。
- Acceptance:
  - Verify: 新增 `packages/kap-server/test/worktrees.e2e.test.ts`：在临时 home 启动 `startServer`，创建临时 git 仓库并注册为 workspace；依次调用 list（空）、create（带 name）、list（含新 worktree）、在 worktree 写一个未提交文件、inspect-removal（`uncommitted_files: 1`）、remove（`discard: { uncommitted_files: 1, unique_commits: 0 }`）、list（回到空）；再创建第二个 worktree 并用 `discard: 'all'` 删除；再调用一次未知 workspace 的 list 和一个非 Git 目录的 create。运行 `cd packages/kap-server && bun test --isolate --timeout 30000 --path-ignore-patterns '' test/worktrees.e2e.test.ts`。
  - Pass: Bun 输出至少 9 个 pass（`--path-ignore-patterns ''` 生效；0 个用例视为失败）；计数对象与 `'all'` 两条 discard 路径都成功；未知 workspace 返回 404 `WORKSPACE_NOT_FOUND`；非 Git 目录 create 返回 400 `VALIDATION_FAILED`（不是 500）；remove 后 worktree 目录不存在。
  - Evidence: 测试命令输出（pass/fail 计数）；`file:line` 指向路由、`KIMI_TO_PROTOCOL` 映射与测试用例；响应中的 `repo_root` 等于临时仓库根。
  - Report: 在 `verification.md` 写“KAP worktree 路由”小节：四个路由、错误映射条目、状态码、schema 名称、测试输出摘录与 `uncommitted_files` 的实际值。

### T1.2 会话移动到 worktree

- Covers: R2
- 复用现有 `POST /sessions/{tail}` 动作路由（`sessions.ts` 的 `sessionActionRoute` + `sessionActions` 表），不新增 `/sessions/{id}:move` 同义路径：
  - `packages/kap-server/src/protocol/rest-session.ts`：`SessionAction` 联合类型加入 `'move'`，新增 `moveSessionRequestSchema = z.object({ work_dir: z.string().min(1) }).strict()`；
  - `packages/kap-server/src/routes/sessions.ts`：本地 `SessionAction` 联合类型加入 `'move'`；`sessionActionRequestSchema`（泛化路由的 `.strict()` body）增加 `work_dir: z.string().min(1).optional()`；`sessionActions.move = { body: moveSessionRequestSchema, handle: moveSessionAction }`；
  - `packages/kap-server/src/openapi/transforms.ts`：`sessionActionDocs` 增加 `move: { response: getSessionResponseSchema, body: moveSessionRequestSchema, bodyRequired: true }`；否则 `Record<Exclude<SessionAction, ExperimentalSessionAction>, ...>` 缺键会 typecheck 失败；
  - `moveSessionAction`：直接调用 `ISessionManager.moveToWorkDir({ sessionId, workDir: body.work_dir })`，返回的是 `ISessionScopeHandle`；用 `toLiveWireSession(core, handle)` 转成 wire session 后 `reply.send(okEnvelope(session, req.id))`；引擎的 `assertSessionIdleForMove` 检查 loop/pending/compaction/background/cron 并抛 `TURN_AGENT_BUSY`；在 `KIMI_TO_PROTOCOL` 中把 `TURN_AGENT_BUSY` 映射为 `SESSION_BUSY`（409）。
- Acceptance:
  - Verify: 在 `packages/kap-server/test/worktrees.e2e.test.ts` 增加：创建一个会话（workspace root），创建 worktree，调用 `POST /api/v1/sessions/{id}:move`（body `{ work_dir }`）；断言响应 `cwd` 等于 worktree 路径。再让会话处于运行中（或 pending）断言 409 `SESSION_BUSY`。运行 `cd packages/kap-server && bun test --isolate --timeout 30000 --path-ignore-patterns '' test/worktrees.e2e.test.ts`。
  - Pass: 移动成功返回 200 且 `cwd` 为目标 worktree；忙碌会话返回 409 且 code 为 `SESSION_BUSY`；`openapi.json` 含 `/api/v1/sessions/{session_id}:move` 与 `runSessionMoveAction`，body 含 `work_dir`。
  - Evidence: 测试输出；响应 JSON 中的 `cwd`；409 用例的 `code`；`grep -n "sessions/{session_id}:move\|runSessionMoveAction\|work_dir" packages/kap-server/schema/openapi.json`。
  - Report: 写“会话移动”小节：泛化动作路由、`openapi/transforms.ts` 的 `move` 条目、`TURN_AGENT_BUSY` 映射、两种响应的实际 `cwd`/`code`。

### T1.3 Schema 刷新与契约快照

- Covers: R2
- 运行 `packages/kap-server` 的 `schema:refresh`，更新 `schema/openapi.json`、`schema/contract.txt`；新增路由会改变 `test/apiSurface.test.ts:13` 的 `HOST_CONTRACT.digest` 常量和 `test/__snapshots__/apiSurface.snapshot.test.ts.snap`。`schema:refresh` 只跑 golden 测试，不会改这两处：先跑 `apiSurface.test.ts` 从失败输出取得新 digest 并更新常量，再跑 `bun test --isolate test/apiSurface.snapshot.test.ts -u` 更新快照，最后重跑两者。
- Acceptance:
  - Verify: `cd packages/kap-server && bun run schema:refresh`；`bun test --isolate test/apiSurface.test.ts`（记录 expected/actual digest，更新 `HOST_CONTRACT.digest`）；`bun test --isolate test/apiSurface.snapshot.test.ts -u`；`bun test --isolate test/apiSurface.test.ts test/apiSurface.snapshot.test.ts test/openapi.test.ts`。
  - Pass: 最终三条测试命令 exit 0；`HOST_CONTRACT.digest` 与实时 OpenAPI/AsyncAPI 计算值一致；快照已更新；`grep -c "workspaces/{workspace_id}/worktrees" schema/openapi.json` 至少为 3（GET 与 POST 共用同一个 path item；`:inspect-removal` 与 `:remove` 各占一个）；`grep -c "sessions/{session_id}:move" schema/openapi.json` 至少为 1；`grep -c "runSessionMoveAction" schema/openapi.json` 至少为 1；`grep -c "work_dir" schema/openapi.json` 至少为 1；`grep -c "worktree" schema/contract.txt` 至少为 3。
  - Evidence: 命令输出；新的 digest 值；快照 diff；上述 grep 的计数；`git diff --stat` 中仅包含预期的 schema/快照/契约测试文件。
  - Report: 写“协议快照”小节：刷新命令、digest 更新、快照更新、grep 计数、受影响的 schema 文件列表。

## Phase 2 — Worktree 客户端与 UI（R2）

### T2.1 app-core worktree 客户端

- Covers: R2
- `packages/app-core/src/api/types.ts`：`AppWorktree`、`AppWorktreeListing`、`AppCreatedWorktree`、`AppWorktreeRemovalCheck`。
- `packages/app-core/src/api/daemon/wire.ts`：对应 snake_case wire 类型。
- `packages/app-core/src/api/daemon/client.ts`：`listWorktrees`、`createWorktree`、`inspectWorktreeRemoval`、`removeWorktree`、`moveSession`；路径参数用 `encodeURIComponent`；`moveSession` 返回 `AppSession`。
- `packages/app-core/src/api/types.ts` 的 `KimiWebApi` 接口加入这五个方法；`packages/app-core/src/api/hostRouting.ts` 的 `ROUTES` 表（`as const satisfies Record<keyof KimiWebApi, Route>`）为每个方法补 route 与 handler，否则 typecheck 失败。
- `packages/app-core/src/api/index.ts` 导出新类型与方法。
- Acceptance:
  - Verify: 新增 `packages/app-core/test/worktrees.test.ts`，用现有 fake HTTP 模式断言：请求路径/方法/body；snake_case ↔ camelCase 映射（`repo_root`→`repoRoot`、`uncommitted_files`→`uncommittedFiles` 等）；`moveSession` 的 body 是 `{ work_dir }`。运行 `cd packages/app-core && bun test --isolate test/worktrees.test.ts`；再运行 `bun run typecheck`（根目录）验证 `KimiWebApi`/`hostRouting.ROUTES` 的完整性。
  - Pass: 测试全部通过；每个方法至少一个请求形状断言和一个响应映射断言；typecheck exit 0。
  - Evidence: 测试输出；typecheck 输出；`file:line` 指向 client 方法、`KimiWebApi` 与 `hostRouting` 条目。
  - Report: 写“app-core worktree 客户端”小节：方法表、请求形状、映射字段、`KimiWebApi`/`hostRouting` 接线、测试与 typecheck 输出。

### T2.2 app-client worktree 组合式

- Covers: R2
- 新增 `packages/app-client/src/composables/useWorktrees.ts`：
  - 状态：`listing`、`loading`、`creating`、`error`；
  - `refresh(workspaceId)`、`create(workspaceId, input)`、`inspectRemoval(workspaceId, input)`、`remove(workspaceId, input)`；
  - `openSessionAt(workspaceId, path): Promise<AppSession>`：`api.createSession({ cwd: path })`，返回 session；不传 `workspace_id`（避免 KAP 的 `workspace_id + cwd` 相等校验）；不调用 `selectSession`（app-client 没有可导入的 `selectSession`）；
  - `moveCurrentSession(sessionId, path): Promise<AppSession>`：`api.moveSession`，返回移动后的 session；不在这里刷新视图；
  - 错误写入 `error`，不清空已有 listing。
- Acceptance:
  - Verify: 新增 `packages/app-client/test/worktrees.test.ts`，mock `getKimiWebApi()`，断言：refresh 填充 listing；create 追加并清空错误；remove 后重新 refresh；`openSessionAt` 返回 `createSession({ cwd })` 的结果且不传 `workspaceId`、不产生选择副作用；`moveCurrentSession` 返回 `moveSession` 的结果。
  - Pass: 全部用例通过；失败场景（API reject）保留旧 listing 并设置 `error`。
  - Evidence: 测试输出；组合式源码 `file:line`。
  - Report: 写“app-client worktree 组合式”小节：状态、动作、返回值、错误行为、测试输出。

### T2.3 桌面/Web WorktreeDialog

- Covers: R2
- 新增 `apps/desktop/src/renderer/components/dialogs/WorktreeDialog.vue`：
  - props `open: boolean`、`workspace: WorkspaceView | null`、`activeSessionId: string | null`、`sessionBusy: boolean`；emit `close`、`session-opened(sessionId)`、`session-moved(sessionId)`；用 `workspace.id` 调 API，用 `workspace.hostId !== undefined` 判断远程；Move 使用 `activeSessionId`，`sessionBusy` 时禁用；
  - 顶部 repo branch/HEAD、当前 checkout、刷新；
  - 列表行：name、path、branch/head、`missing`/`managed` 标签、当前 checkout 标记；
  - 创建表单：name/base/branch + Create；创建中禁用；
  - 行操作：Open session、Move current session、Delete；
  - Delete：先 `inspectRemoval`，确认框显示 `uncommitted_files` / `unique_commits` / `open_session_ids` / `has_submodules` / `locked`；用户选择 `discard`（`all` 或具体计数），锁定/子模块/强制场景提供 `force` 开关，确认后调用 `remove` 并带上 `force`；
  - 远程 workspace（`workspace.hostId !== undefined`）：整页禁用并显示“仅本地 workspace 支持 worktree”。
- Acceptance:
  - Verify: 新增 `apps/desktop/tests/renderer/worktreeDialog.test.ts`（Vitest jsdom），mock `getKimiWebApi()`：挂载 `workspace` + `activeSessionId: 's1'` + `sessionBusy: false` 后断言列表渲染 2 行；点击 Create 调用 `createWorktree` 并出现第 3 行；点击 Open session emit `session-opened` 带新 session id；点击 Move current session 调用 `moveCurrentSession('s1', path)` 并 emit `session-moved('s1')`；`sessionBusy: true` 时 Move disabled；点击 Delete 先调用 `inspectWorktreeRemoval`，确认框显示 `has_submodules`/`locked` 的告警文本，确认后调用 `removeWorktree` 且参数包含 `discard` 与 `force`；远程 workspace（`hostId` 非空）断言按钮 disabled 且提示文案存在；`workspace: null` 断言空状态。运行 `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/worktreeDialog.test.ts`。
  - Pass: 所有用例通过；三个动作的调用参数与列表变化被断言；`force`/`discard` 的传递被断言；远程禁用状态被断言。
  - Evidence: Vitest 输出；组件 `file:line`；mock 调用参数（含 `force` 与 `discard`）。
  - Report: 写“WorktreeDialog”小节：挂载条件、列表/创建/删除/移动的交互、锁定/子模块与 force、远程禁用、测试输出。

### T2.4 `/worktree` 命令与入口

- Covers: R2
- `packages/app-core/src/lib/slashCommands.ts`：新增 `{ name: '/worktree', desc: 'commands.worktree.desc', acceptsInput: false }`；不要 `noArgs: true`（否则 `/worktree foo` 在 composer 就被判 invalid，到不了 handler）。
- `apps/desktop/src/renderer/App.vue`：
  - import `WorktreeDialog`；
  - `showWorktreeDialog` ref 与 `worktreeWorkspace: WorkspaceView | null` ref；
  - 在 `switch (cmd)` 之前增加 `if (cmd === '/worktree' || cmd.startsWith('/worktree '))`：无参数时 `worktreeWorkspace.value = visibleWorkspace.value` 并打开对话框；带未知子命令时 notify 用法。不能写成 `case '/worktree'`（switch 只匹配完整字符串）。
  - 模板挂载 `<WorktreeDialog :open="showWorktreeDialog" :workspace="worktreeWorkspace" :active-session-id="client.activeSessionId.value" :session-busy="client.working.value" @close="showWorktreeDialog = false" @session-opened="(id) => client.selectSession(id)" @session-moved="(id) => client.reloadSession(id)" />`；
  - `packages/app-client/src/contracts.ts` 增加 `registerWorktreeOpener` / `openWorktrees`；App.vue 注册 opener：按传入的 `workspaceId` 从 workspaces store 解析 `WorkspaceView`（找不到则回退 `visibleWorkspace`），赋给 `worktreeWorkspace`，再打开对话框。
- `packages/app-components/src/sidebar/WorkspaceMenu.vue`：增加 “Worktrees…” `MenuItem`（仅 `!isRemoteTarget`），点击调用 `openWorktrees(target.id)`；不使用 `desktopBridge` 条件，Web 可见。
- 扩展 `apps/desktop/tests/renderer/tuiParityCommands.test.ts`：断言 `/worktree` 分支存在、`WorktreeDialog` 被挂载、`@session-opened` 调用 `client.selectSession`、`@session-moved` 调用 `client.reloadSession`、`WorkspaceMenu` 菜单项调用 `openWorktrees`、`contracts.ts` 的 opener 已在 App.vue 注册且使用传入的 workspace id。
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityCommands.test.ts`，并 `cd packages/app-core && bun test --isolate test/slashCommands.test.ts`。
  - Pass: 两个命令 exit 0；App.vue 源码断言通过；`/worktree` 出现在 `SLASH_COMMANDS`；`WorkspaceMenu.vue` 的菜单项与 `openWorktrees` 接线存在；opener 源码包含按 id 查找 workspace 的表达式。
  - Evidence: 命令输出；`App.vue`、`slashCommands.ts`、`WorkspaceMenu.vue`、`contracts.ts` 的 `file:line`。
  - Report: 写“`/worktree` 命令与入口”小节：命令清单、App.vue 分支与 opener、WorkspaceMenu/contracts 入口、测试输出。

### T2.5 Worktree 文案与 Web 构建

- Covers: R2, R6
- 新增 `packages/app-i18n/src/locales/en/worktree.ts` 与 `zh/worktree.ts`，覆盖：标题、`worktree.menu`（WorkspaceMenu 项）、repo/current、create 字段与按钮、行操作、删除确认（未提交/独有提交/打开会话/子模块/锁定）、远程禁用提示、错误。注册到 locales 索引。
- 在 `packages/app-i18n/src/locales/en/commands.ts` + `zh/commands.ts` 增加 `commands.worktree.desc`（斜杠菜单用；`/worktree` 的 `desc` 引用它）。
- 确认 `WorktreeDialog.vue` 不 import Electron/Node 专属模块（`node-pty`、`apps/desktop/src/main/**`、desktop preload）。
- Acceptance:
  - Verify: `bun run check:locale-keys && bun run check:locale-placeholders && bun run check:t-coverage`；`grep -n "worktree" packages/app-i18n/src/locales/en/commands.ts packages/app-i18n/src/locales/zh/commands.ts`；`cd apps/desktop && bun run build:web`。
  - Pass: 三个 locale 检查 exit 0（`check:locale-keys` 会解析嵌套对象并验证 `commands.worktree.desc` 存在）；en/zh 的 `commands.ts` 各出现一个 `worktree: { desc: ... }` 块；`build:web` exit 0；构建产物中不出现 `node-pty`/Electron 模块解析错误。
  - Evidence: 命令输出；`apps/desktop/web-dist` 构建成功日志；en/zh 文案文件的 `file:line`。
  - Report: 写“文案与 Web 构建”小节：新增 key 列表、三个检查的结果、`build:web` 的结果。

## Phase 3 — TUI cron（R3）

### T3.1 node-sdk cron 创建/删除

- Covers: R3
- `packages/node-sdk/src/rpc.ts`：`createCronTask` / `deleteCronTask` 抽象方法。
- `packages/agent-core-v2/src/index.ts`：增加公共导出 `export { parseCronExpression } from '#/features/cron/internal/cron-expr';`（避免 node-sdk 新增深导入；`check-deep-imports` 的基线只允许 kap-server 的现有站点）。
- `packages/node-sdk/src/sdk-rpc-client-v2.ts`：先在 `createCronTask` 中用从 `@moonshot-ai/agent-core-v2` 根导入的 `parseCronExpression` 校验；非法时抛 `KimiError(ErrorCodes.CRON_EXPRESSION_INVALID, ...)`，不调用 `addTask`。合法时取主 agent `IAgentCronService.addTask` / `removeTasks`；返回 `CronTaskInfo`（id、cron、prompt、createdAt、recurring、lastFiredAt、nextFireAt）。
- `CronTaskSnapshot` 增加 `prompt: string`；`getCronTasks` 映射补上 `task.prompt`，否则面板无法显示 prompt 摘要。
- `packages/node-sdk/src/session.ts`：`createCronTask` / `deleteCronTask`；`types.ts` 导出输入类型。
- Acceptance:
  - Verify: 新增 `packages/node-sdk/test/cron.test.ts`：创建合法 cron → 返回 id、`prompt` 与 `getCronTasks()` 中的 `prompt` 一致；删除 → 不在列表中；非法表达式（如 `not a cron`）reject，错误为 `CRON_EXPRESSION_INVALID`，且任务列表仍为空。运行 `cd packages/node-sdk && bun test --isolate --timeout 30000 test/cron.test.ts`。
  - Pass: 四个场景通过；非法 cron 的错误消息包含解析器原因；任务数从 0→1→0；`getCronTasks` 返回 `prompt`。
  - Evidence: 测试输出；`file:line` 指向 RPC/session 方法与校验分支；任务 id、prompt 与实际列表。
  - Report: 写“node-sdk cron”小节：方法、校验位置、返回形状（含 prompt）、非法表达式行为、测试输出。

### T3.2 TUI `/cron` 命令与面板

- Covers: R3
- `apps/kimi-code/src/tui/commands/registry.ts`：`/cron`（priority 60，`availability: 'always'`）。
- `apps/kimi-code/src/tui/commands/dispatch.ts`：增加 `case 'cron'` → `handleCronCommand(host, args)`；没有这一分支时 `/cron` 会落入默认 skill 分支。
- `apps/kimi-code/src/tui/commands/cron.ts`：`/cron` / `/cron list` 打开面板；未知子命令显示用法；无 session 时提示。
- `apps/kimi-code/src/tui/components/dialogs/cron-panel.ts`：
  - 列表：cron、next fire（本地时间）、recurring、prompt 摘要；空状态；
  - `n` 新建（cron、prompt、recurring 三个字段；非法 cron 显示错误并保留输入）；
  - `x` 删除（二次确认 `y`）；
  - `r` 刷新；`Esc` 关闭；
  - 新建/删除后重新拉取；错误显示在 notice 区。
- Acceptance:
  - Verify: 新增 `apps/kimi-code/test/tui/commands/cron.test.ts`（注册表、dispatch 分支、无 session 提示、未知子命令）与 `apps/kimi-code/test/tui/components/dialogs/cron-panel.test.ts`（渲染 2 行、`n` 提交调用 `createCronTask`、`x`+`y` 调用 `deleteCronTask`、非法 cron 显示错误）。运行 `cd apps/kimi-code && bun test --isolate test/tui/commands/cron.test.ts test/tui/components/dialogs/cron-panel.test.ts`。
  - Pass: 两个文件全部通过；dispatch 测试证明 `/cron` 到达 `handleCronCommand`；面板在创建/删除后调用 refresh；非法 cron 不调用 create。
  - Evidence: 测试输出；命令、dispatch 与面板源码 `file:line`。
  - Report: 写“TUI cron”小节：命令语义、dispatch 分支、面板键位、创建/删除/错误路径、测试输出。

### T3.3 cron 文案与文档

- Covers: R3, R6
- `apps/kimi-code/src/i18n/locales/en.ts` / `zh.ts`：`tui.cron.*` 与 `tui.slashCommands.cron`。
- `docs/en|zh/reference/slash-commands.md`：`/cron` 行（列表/新建/删除）。
- Acceptance:
  - Verify: `bun run check:locale-keys && bun run check:locale-placeholders && bun run check:t-coverage`；`grep -n "/cron" docs/en/reference/slash-commands.md docs/zh/reference/slash-commands.md`。
  - Pass: locale 检查 exit 0；两份文档都出现 `/cron` 行。
  - Evidence: 命令输出；文档 `file:line`。
  - Report: 写“cron 文案与文档”小节：新增 key、文档位置、检查结果。

## Phase 4 — 桌面/Web 命令（R4）

### T4.1 `/advisor`

- Covers: R4
- `packages/app-core/src/lib/slashCommands.ts`：`/advisor`（`acceptsInput: true`，argHint）。
- `apps/desktop/src/renderer/App.vue`（镜像 TUI `handleAdvisorCommand`）：
  - 无参数：`openSettingsTab('agent')`（advisor 模型控件所在页），不切换开关；
  - `on` / `enable`：`const model = advisor.model ?? currentModel()`；其中 `currentModel()` 只在 `client.status.value.modelId` 非空、不等于 `'—'` 且能在 `client.models` 中解析到真实模型时返回 id；`advisor.model` 或 `model` 存在时 `setAdvisorConfig({ enabled: true, ...(advisor.model ? {} : { model }) })`；两者都没有时打开 Settings → Agent，不写 model；
  - `off` / `disable`：`{ enabled: false }`；
  - `status`：notify enabled/model/effort；
  - 其他参数：视为模型 alias；在 `activeModels` / `client.models` 中校验，合法时 `openSettingsTab('agent')`（不调用 `setAdvisorConfig`，与 TUI 打开 picker 一致），未知则 warning toast；没有独立的 `model` 子命令；
  - 失败 warning toast。
- 文案：`packages/app-i18n/src/locales/en/commands.ts` + `zh/commands.ts`。
- 测试：扩展 `packages/app-core/test/slashCommands.test.ts` 与 `apps/desktop/tests/renderer/tuiParityCommands.test.ts`（源码块断言 `setAdvisorConfig` 只在 on/off 路径、`openSettingsTab('agent')` 在无参数/alias 路径、未知 alias 的 warning 分支、alias 分支不调用 `setAdvisorConfig`、`on` 在 `modelId === '—'` 或模型不可解析时走 `openSettingsTab('agent')` 而不写 model）。
- Acceptance:
  - Verify: `cd packages/app-core && bun test --isolate test/slashCommands.test.ts`；`cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityCommands.test.ts`。
  - Pass: 两个命令 exit 0；`/advisor` 在命令清单；App.vue 源码断言通过；en/zh 各新增至少 `commands.advisor.*` 四个 key。
  - Evidence: 命令输出；`slashCommands.ts`/`App.vue`/locale 文件 `file:line`。
  - Report: 写“`/advisor`”小节：语法（无参数/on/off/status/alias）、配置写入、未知 alias、测试输出。

### T4.2 `/add-dir list`

- Covers: R4
- `App.vue` `/add-dir` 分支：`arg.toLowerCase() === 'list'` → 读取 `workspacesStore().visibleWorkspace?.additionalDirs`，notify 列表；空列表提示；无参数/路径逻辑不变。
- 文案：`commands.addDir.listTitle` / `listEmpty`（en/zh）。
- 测试：`tuiParityCommands.test.ts` 的 `/add-dir` 源码块断言 `list` 分支与 `visibleWorkspace`/`additionalDirs`。
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityCommands.test.ts`；`bun run check:locale-keys`。
  - Pass: 测试 exit 0；源码断言通过；locale 检查 exit 0。
  - Evidence: 命令输出；`App.vue` 分支 `file:line`。
  - Report: 写“`/add-dir list`”小节：分支逻辑、文案 key、测试输出。

## Phase 5 — TUI 会话归档（R5）

### T5.1 node-sdk 归档/恢复与 archived-only 列表

- Covers: R5
- `ListSessionsOptions` 增加 `archivedOnly?: boolean`；`listSessionsPage` 在 `archivedOnly` 时强制 `includeArchived: true` 并过滤 `archived === true`，按现有“short page 继续拉取”的模式填满一页。
- `rpc.ts`：`setSessionArchived`；`sdk-rpc-client-v2.ts`：调用 `@moonshot-ai/agent-core-v2` 的 `setSessionArchived(this.engineAccessor, id, archived)`，把返回的 `ColdSessionArchiveOutcome` 中 `'not_found'` 转成 `KimiError(ErrorCodes.SESSION_NOT_FOUND, ...)` 抛出；归档（`archived=true`）前检查 live session 的主 agent loop running / compacting / 待处理 prompt / 后台任务，忙时抛 `KimiError(ErrorCodes.SESSION_BUSY)`（否则引擎的 `archive()` 会 drain 并结束 turn）；`kimi-harness.ts` / `session.ts` 暴露 `setSessionArchived`（或 `archiveSession`/`restoreSession`）。
- Acceptance:
  - Verify: 新增 `packages/node-sdk/test/session-archive.test.ts`：创建 2 个会话，归档 1 个 → `listSessions()` 只返回未归档；`listSessions({ archivedOnly: true })` 只返回归档；恢复 → 回到普通列表；混合 3 个（2 活跃 + 1 归档）时 `listSessionsPage({ archivedOnly: true, limit: 1 })` 返回 1 项且无 cursor 残留；归档一个不存在的 id 抛 `SESSION_NOT_FOUND`；归档一个运行中的会话抛 `SESSION_BUSY` 且会话仍在普通列表。运行 `cd packages/node-sdk && bun test --isolate --timeout 30000 test/session-archive.test.ts`。
  - Pass: 六个断言全部通过；归档/恢复不删除会话文件；不存在的 id 不会静默成功；运行中的会话不会被归档。
  - Evidence: 测试输出；`file:line` 指向选项、过滤、RPC 与忙检查。
  - Report: 写“node-sdk 归档”小节：选项、过滤/分页策略、`not_found`/`SESSION_BUSY` 行为、测试输出。

### T5.2 TUI Archived 作用域与归档动作

- Covers: R5
- `session-picker.ts`：`SessionsScope` 增加 `'archived'`；第四个 tab；archived 行标签；`Ctrl+E`（`Key.ctrl('e')`，在 `this.list.handleKey(data)` 之前处理）在非 archived 作用域归档、在 archived 作用域恢复；组件选项增加 `archivedEnabled?: boolean`，组件内用 `tabsVisible = showTabs || archivedEnabled === true` 驱动 Tab/Shift+Tab、tab 鼠标点击、三处 `pushTabStrip` 与 hints；组件只调用新增的 `onArchiveRequest(session, archived)` 回调，不直接持有 harness。
- `controllers/dialog-host.ts`：按 `onDeleteRequest` 的现有接线方式，增加 `onArchiveRequest: (session, archived) => this.host.archiveSessionFromPicker(session, archived)`；保留 `showTabs: isGitRepo === true`，新增 `archivedEnabled: this.host.archiveSessionFromPicker !== undefined`，否则非 git workspace 没有 Archived 入口。
- `kimi-tui.ts`：实现 `archiveSessionFromPicker`。先检查 `archived === true && session.id === state.appState.sessionId`，是则 `showError` 并返回（不调 API）；`archived === false` 的恢复允许。否则调用 `harness.setSessionArchived(id, archived)`（`not_found`/`SESSION_BUSY` reject）。成功后按 `deleteSessionFromPicker`（`kimi-tui.ts:5984-5999`）的既有模式：`state.sessions = state.sessions.filter(row => row.id !== id)` → `fetchSessions` → 校验 `sessionPickerRequestToken` 与 `activeDialog` → `remountSessionPicker()` → `showStatus`；失败 `showError` 且不 filter/remount。不能只调 `fetchSessions`。
- `kimi-tui.ts` 的 `loadSessionPickerPage`：`scope === 'archived'` 时 `listSessionsPage({ includeArchived: true, archivedOnly: true, limit, before })`（不带 workDir）。
- 文案：`tui.dialogs.sessionPicker.tabArchived`、`hintArchive`、`hintRestore`、`archivedTag`、`archiveDone`、`restoreDone`；hint 文案写明 `Ctrl+E`。
- Acceptance:
  - Verify: 扩展 `apps/kimi-code/test/tui/components/dialogs/session-picker.test.ts`：四个 tab 渲染；`showTabs: false, archivedEnabled: true` 时 Archived tab 可见；按 Tab/Shift+Tab 能切换到 Archived；点击 Archived tab 的鼠标区域能切换（用现有 tab 点击测试的坐标/事件方式）；archived 作用域行带标签；`Ctrl+E` 调用 `onArchiveRequest(session, true)`，在 archived 作用域调用 `onArchiveRequest(session, false)`；`a` 键仍作为搜索输入。用 `grep -n "archivedEnabled" apps/kimi-code/src/tui/controllers/dialog-host.ts` 证明接线。扩展 `kimi-tui` 测试：用 mock host 证明回调到达 `harness.setSessionArchived`；归档成功后 `state.sessions` 不再包含该行且 `remountSessionPicker` 被调用；在 Archived 作用域恢复后该行从归档列表移除；当前会话归档被拒绝且 `setSessionArchived` 未被调用；当前会话恢复允许；`not_found`/`SESSION_BUSY` reject 时 `showError` 且行不变。运行 `cd apps/kimi-code && bun test --isolate test/tui/components/dialogs/session-picker.test.ts` 以及对应的 `kimi-tui` 测试文件。
  - Pass: 所有用例通过；Cwd/Project/All 不显示 archived 行；archived 作用域只显示 archived 行；组件源码不含 harness 调用；`showTabs: false` 时 Archived 仍可见。
  - Evidence: 测试输出；grep 输出；`session-picker.ts`/`dialog-host.ts`/`kimi-tui.ts` 的 `file:line`。
  - Report: 写“TUI 归档”小节：第四个作用域、`Ctrl+E` 键位、`archivedEnabled` 条件、回调接线、fetch 参数、测试输出。

## Phase 6 — Parity 守卫（R1）

### T6.1 `tuiParityMatrix` 测试

- Covers: R1
- 新增 `apps/desktop/tests/renderer/tuiParityMatrix.test.ts`：
  - 正则提取 `apps/kimi-code/src/tui/commands/registry.ts` 的 `name: '<command>'`，以及 `packages/app-core/src/lib/slashCommands.ts` 的 `SLASH_COMMANDS` `name: '/<command>'`；不读 `SLASH_COMMAND_ALIASES`；
  - `NO_VUE_COMMAND` 表（每条带 reason，`both` 条目另带 `equivalent`）：
    - TUI-only：`editor`、`reload-tui`、`web`、`desktop`、`exit`、`clipboard`（TUI 粘贴诊断；Vue `/clipboard` alias 指向 `/copy`，不是同一能力）；
    - both with UI equivalent：`find` → `TranscriptSearch.vue`；`workspace` → 账户菜单 business workspace 切换；`export-debug-zip` → `/export` ZIP；
  - 断言 `TUI - Vue command names - NO_VUE_COMMAND = ∅`；断言表中每一项都真实存在；`both` 条目必须给出 `equivalent`；断言 `/worktree`、`/advisor` 在 Vue 集合中，且 TUI 集合包含 `cron`；
  - 失败信息打印缺失命令与修复建议。
- 不修改 spec 的矩阵（已冻结）；在 PR 描述/验收报告里说明矩阵中 `/worktree`、`/advisor` 已从 `gap` 变为 `both`；`/add-dir` 命令原本就是 `both`，R4 只补齐 `list` 子命令；`/cron` 与归档的 TUI 缺口已由对应测试覆盖。
- Acceptance:
  - Verify: `cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityMatrix.test.ts`。
  - Pass: 测试 exit 0；临时从 `SLASH_COMMANDS` 删除 `/advisor` 时测试失败并打印 `/advisor`（反向验证可手工执行并在报告中说明）。
  - Evidence: 测试输出；若做了反向验证，记录失败输出与恢复后的通过输出。
  - Report: 写“Parity 守卫”小节：提取方式、NO_VUE_COMMAND 表、`/worktree`/`/advisor`/`/cron` 断言、反向验证结果、最终通过输出。

## Phase 7 — 文档、changeset、总门禁（R6）

### T7.1 用户文档

- Covers: R6
- `docs/en|zh/reference/slash-commands.md`：`/cron`（已在 T3.3）、`/advisor` 的桌面等价说明（如文档面向 TUI，注明桌面/Web 用设置页或 `/advisor`）。
- `docs/en|zh/guides/worktrees.md`：新增“Desktop and Web”章节：`/worktree`、列表、创建、打开会话、移动会话、删除确认、仅本地 workspace。
- `docs/en|zh/guides/web.md`：能力表增加 worktree 行；说明 Web 与桌面共用同一服务端实现。
- `docs/en|zh/reference/server-api-service.md`（或对应 API 参考页）：4 个 worktree 路由 + 泛化会话动作路由中的 `move` body（`work_dir`）的请求/响应要点。
- Acceptance:
  - Verify: `grep -n "worktree" docs/en/guides/worktrees.md docs/zh/guides/worktrees.md docs/en/guides/web.md docs/zh/guides/web.md`；`grep -n "workspaces/{workspace_id}/worktrees" docs/en/reference/server-api-service.md docs/zh/reference/server-api-service.md`；`cd docs && bun run build`。
  - Pass: 四个文档都包含新章节/行；API 参考包含四条路由；`cd docs && bun run build` exit 0。
  - Evidence: grep 输出；docs 构建日志。
  - Report: 写“文档”小节：文件与章节、grep 结果、构建结果。

### T7.2 Changesets

- Covers: R6
- 按 `gen-changesets` 规则添加：
  - `.changeset/worktree-kap.md`（kap-server，库）
  - `.changeset/worktree-desktop-web.md`（desktop + web 产品）
  - `.changeset/tui-cron.md`（CLI 产品）
  - `.changeset/desktop-advisor-command.md`（desktop + web 产品）
  - `.changeset/tui-session-archive.md`（CLI 产品）
- 文案说明用户可见行为，不泄露内部实现；不 bump 版本。
- Acceptance:
  - Verify: `ls .changeset/*.md`；`bun run check:lint` 中的 changeset 相关检查（若有）；人工核对每个文件包含 frontmatter 与包名。
  - Pass: 五个文件存在；包名与改动匹配；没有版本 bump。
  - Evidence: `ls` 输出；每个 changeset 的包名行。
  - Report: 写“Changesets”小节：文件列表、包名、无版本变更的确认。

### T7.3 总验证

- Covers: R1, R2, R3, R4, R5, R6
- 运行完整的目标套件与仓库门禁：
  ```sh
  cd packages/kap-server && bun test --isolate --timeout 30000 --path-ignore-patterns '' test/worktrees.e2e.test.ts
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
- 手工（可选，环境可用时）：`bun run dev:server` + `bun run dev:web`，浏览器打开 git workspace，执行 `/worktree`，创建/打开/移动/删除；记录截图或命令输出。若未做，报告中明确写“未做浏览器手检”，并给出组件测试 + `build:web` 作为替代证据。
- Acceptance:
  - Verify: 上述命令；`git status --porcelain`。
  - Pass: 所有命令 exit 0；`git status --porcelain` 只包含本 spec 预期的源码/文档/schema/changeset 改动，没有 `.tmp/`、日志、截图或测试残留。
  - Evidence: 每条命令的 exit code 与关键输出；`git status --porcelain` 的完整列表；手工检查截图路径（若做了）。
  - Report: 写“总验证”小节：逐条命令/结果、未跑项与原因、工作区清洁度。
