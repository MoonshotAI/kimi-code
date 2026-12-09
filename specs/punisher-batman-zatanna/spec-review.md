# Spec Preflight Review

- draft sha256: 2e4c660fc1c331bfca03197c3a1668b9d8db0f2f94274d90c7446ff781c72202
- verdict: passed
- summary: The draft is ready for approval. The four gap classes map to concrete tasks, and the load-bearing repository claims hold up: the TUI/Vue command sets, the App.vue handlers, KimiWebApi/hostRouting, the worktree service and session-action dispatch, the cron/archive SDK surfaces, and the TUI session-picker tab wiring are all present as described. The remaining items are clarifications and test-coverage improvements, not approval blockers.

## Findings

- [suggestion] scope: Design 3.2 does not define what the inspect-removal/remove routes do when IWorktreeService.resolveCheckout(workspace.root) returns undefined (a non-git workspace). InspectWorktreeRemovalInput.repoRoot and RemoveWorktreeInput.repoRoot are required strings (packages/agent-core-v2/src/app/worktree/worktree.ts:64-86), so the route cannot call the service without an explicit branch, and R2's 'never INTERNAL_ERROR' would be violated. (required fix: Specify the undefined branch (for example reply VALIDATION_FAILED carrying the engine's WORKTREE_NOT_GIT_REPO message) and add a non-git inspect/remove case to T1.1.)
- [suggestion] scope: Design 3.3 says the five new hostRouting methods are routed '按现有 host 路由策略标注' but does not name the category. The repository precedent is addWorkspaceDir: 'workspace' for workspace-id-first methods and 'session' for session-id-first methods (packages/app-core/src/api/hostRouting.ts:118-158). (required fix: Name the categories explicitly: the four worktree methods 'workspace', moveSession 'session'.)
- [suggestion] scope: T5.2's Verify runs the session-picker suite but only says '以及对应的 kimi-tui 测试文件' for the host-callback tests, so that half is not a runnable check. (required fix: Name the exact file and command, for example extend apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts or add a new kimi-tui-session-archive.test.ts, in T5.2.)
- [suggestion] scope: Design 6.2 points at session-rows.ts, but the row builder is apps/kimi-code/src/tui/utils/session-picker-rows.ts, and SessionRow (apps/kimi-code/src/tui/components/dialogs/session-picker.ts:35-45) has no archived field to drive the archived tag. (required fix: Name session-picker-rows.ts and state that SessionRow gains an archived flag (or that the picker derives the tag from the active scope).)
- [suggestion] scope: Design 6.2's tabsVisible = showTabs || archivedEnabled makes the whole strip, including Cwd/Project/All, visible in non-git workspaces, while the same paragraph says Cwd/Project/All 的原有 showTabs 语义不变. (required fix: State the intended behaviour explicitly; if only Archived should appear in non-git workspaces, filter SESSION_TABS to the Archived tab when showTabs is false.)
- [suggestion] scope: Design 4.2/T3.2 justify the dispatch case by saying an omitted /cron '会落入默认 skill 分支', but handleBuiltInSlashCommand's default at apps/kimi-code/src/tui/commands/dispatch.ts:677-678 shows configUnknownSlashCommand; there is no default skill fallback. (required fix: Correct the rationale; the case is still required so /cron does not hit the unknown-command error.)
- [suggestion] scope: T3.1 and Design 4.1 name a CronTaskInfo return type that does not exist in packages/node-sdk/src/types.ts (only CronTaskSnapshot exists, and T3.1 adds prompt to it). Design 4.2 also says runCronCommand while T3.2 says handleCronCommand. (required fix: Define CronTaskInfo or make createCronTask return CronTaskSnapshot; align runCronCommand and handleCronCommand to one name.)
- [suggestion] scope: Design 3.4 creates packages/app-client/src/composables/useWorktrees.ts but does not mention adding it to packages/app-client/src/composables/index.ts; that barrel uses explicit export * lines (index.ts:1-45), so the dialog's @moonshot-ai/app-client/composables import would be missing. (required fix: Add the barrel export to T2.2.)
- [suggestion] scope: R3 requires list/create/delete to work while a turn is running, and R2 requires create failures to show the engine's actionable error, but T3.2/T2.3 contain no running-turn or create-failure test case. (required fix: Add those cases to T3.2 and T2.3: open the cron panel while a turn runs and assert no new turn starts; mock createWorktree rejection and assert the error Banner/text.)
- [suggestion] scope: R6/T7.2 restate the global '不 bump 版本' rule from AGENTS.md, and Design 8 lists risks without a rollback note. (required fix: Drop the restated rule and add one sentence that the change is additive (revert the commits or remove the dialog; no data migration).)

## Checked

- apps/desktop/src/renderer/App.vue command handling, switch, /cron, /add-dir, /export, setAdvisorConfig/openSettingsTab usage
- packages/app-core/src/lib/slashCommands.ts SLASH_COMMANDS and SLASH_COMMAND_ALIASES (clipboard→copy, reset, export, op)
- apps/kimi-code/src/tui/commands/registry.ts BUILTIN_SLASH_COMMANDS (54 commands; worktree/advisor present, cron absent)
- apps/kimi-code/src/tui/commands/dispatch.ts /advisor, /add-dir, worktree cases and the default unknown-command branch
- packages/app-core/src/api/types.ts KimiWebApi and packages/app-core/src/api/daemon/client.ts createSession (metadata.cwd) and exportSession (web_log + desktop ZIP)
- packages/app-core/src/api/hostRouting.ts ROUTES categories and the as-const satisfies Record contract
- packages/kap-server/src/middleware/defineRoute.ts, action-dispatch.ts, action-suffix.ts, and existing :: action routes
- packages/kap-server/src/routes/sessions.ts sessionActions, strict sessionActionRequestSchema, toLiveWireSession, archiveSessionAction, create route workspace/cwd rules
- packages/kap-server/src/transport/errors.ts KIMI_TO_PROTOCOL (no TURN_AGENT_BUSY/WORKTREE_*), error-codes.ts statuses
- packages/kap-server/src/openapi/transforms.ts sessionActionDocs typing and action projection
- packages/agent-core-v2/src/app/worktree/worktree.ts and worktreeService.ts (service shape, error codes, force/locked/submodule removal)
- packages/agent-core-v2/src/app/project/project.ts and sessionManager/sessionManager.ts (get, moveToWorkDir)
- packages/agent-core-v2/src/project/sessionLifecycle/sessionLifecycleService.ts assertSessionIdleForMove and archive drain, coldSessionArchive.ts setSessionArchived
- packages/agent-core-v2/src/features/cron/cronService.ts addTask (no parse), internal/cron-expr.ts, index.ts export of coldSessionArchive (no parseCronExpression export)
- packages/agent-core-v2/scripts/deep-import-baseline.txt cron-expr entry (kap-server only)
- packages/node-sdk/src/types.ts CronTaskSnapshot and ListSessionsOptions, sdk-rpc-client-v2.ts getCronTasks and listSessionsPage paging loops
- packages/kap-server/src/routes/cron.ts KAP expression parsing and prompt on the wire
- packages/kap-server/bunfig.toml e2e path ignore and the --path-ignore-patterns usage; kap-server schema:refresh and apiSurface.test.ts:13 HOST_CONTRACT.digest
- apps/kimi-code/src/tui/components/dialogs/session-picker.ts SessionsScope, SESSION_TABS, showTabs paths, onDeleteRequest; controllers/dialog-host.ts showTabs:isGitRepo; kimi-tui.ts deleteSessionFromPicker and loadSessionPickerPage; utils/session-picker-rows.ts
- apps/desktop/src/renderer/lib/settingsTabs.ts desktopBridge gating; vite.web.config.ts stubs; PanelTabs.vue web filtering; apps/desktop package.json build:web/typecheck
- packages/app-client/src/contracts.ts registries; stores/config.ts setAdvisorConfig; useKimiWebClient.ts status.modelId '—' sentinel, models, selectSession/reloadSession/working
- apps/desktop/src/renderer/components/settings/SettingsDialog.vue advisor section; WorkspaceMenu.vue isRemoteTarget; UserMenu/UserMenuWorkspaceItem; TranscriptSearch.vue; SuperAgentPanel.vue
- docs/en|zh guides/worktrees.md and web.md, reference/server-api-service.md and slash-commands.md current content
- Root package.json check:lint chain (includes check:deep-imports and check:strict-request-bodies), docs/package.json build script, DEVELOP.md test-heavy semantics
