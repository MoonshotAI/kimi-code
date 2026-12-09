# Pilot ledger (T2.2/T2.3/T2.4; Batch A is zero, pilot = Batch B top 20)

Batch A (agent-core-v2 + core) Tier A: 0. The 56 Tier A exports are in apps/kimi-code (19), apps/desktop (15), apps/vscode (1), packages/minidb (7), packages/migration-legacy (4), packages/app-client (3), packages/kap-server (3), packages/node-sdk (2), packages/app-components (1), scripts/prompt-optimizer (1).

Pre-deletion check: `git hash-object <path>` equals `git rev-parse HEAD:<path>` for all 17 files (see `pilot-hash-check.txt`); none is listed in `baseline/user-state.sha256`. Every symbol had zero references outside its own file (`git grep` excluding `specs/**`), so all 20 were deleted in T2.4.

| id | workspace | path | symbol | references | rg | tier | decision |
|---|---|---|---|---|---|---|---|
| B01 | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/client.ts | newestServer | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B02 | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | LEGACY_SERVER_MAX_VERSION | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B03 | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | DEFAULT_SERVER_ORIGIN | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B04 | apps/kimi-code | apps/kimi-code/src/constant/app.ts | KIMI_CODE_LOG_DIR_NAME | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B05 | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | nativeAssetCacheExists | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B06 | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/hover-row.ts | paintHoverRow | 0 | own-file only, confirmed | A | file deleted (T2.4) |
| B07 | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/model-selector.ts | createModelChoiceOptions | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B08 | apps/kimi-code | apps/kimi-code/src/tui/constant/rendering.ts | NOTIFY_PANEL_PAGE_LINES | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B09 | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | getColorPaletteSync | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B10 | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | isThemeName | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B11 | apps/kimi-code | apps/kimi-code/src/tui/utils/background-task-status.ts | BackgroundTaskTranscriptPhase | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B12 | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | dedupeCapabilityMarketplaceEntries | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B13 | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | installedPluginForMarketplaceEntry | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B14 | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | marketplaceEntryIdForInstalledPlugin | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B15 | apps/kimi-code | apps/kimi-code/src/tui/utils/model-switch.ts | MODEL_SWITCH_CACHE_WARNING | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B16 | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-focus.ts | isSettlingKey | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B17 | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | RunCommandAsync | 0 | own-file only, confirmed | A | deleted (T2.4); RunCommandAsyncOptions kept (used by runCommandAsync) |
| B18 | apps/kimi-code | apps/kimi-code/src/utils/model-switch-confirm-config.ts | needsModelSwitchConfirmConfigRefresh | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B19 | apps/kimi-code | apps/kimi-code/src/utils/region.ts | currentKimiManagedRuntimeAuth | 0 | own-file only, confirmed | A | deleted (T2.4) |
| B20 | packages/app-client | packages/app-client/src/client/promptPrediction.ts | PromptPredictionSuggestion | 0 | own-file only, confirmed | A | deleted (T2.4); internal PredictionSuggestion kept |

Total Tier A: 56; pilot deleted: 20 (20 symbols across 17 files, one file removed); remaining Tier A: 36 (follow-up). Recovery for every change: `git show HEAD:<path>`.

# Batch C (T2.5 follow-up): remaining 36 Tier A exports

Pre-checks: for all 36, `git hash-object <path>` equals `git rev-parse HEAD:<path>` and none is in `baseline/user-state.sha256`. `git grep` (excluding `specs/**`) showed only the declaration line before deletion. Deleted on 2026-12-08; every file is `git show HEAD:<path>` restorable.

| workspace | path | symbol | decision |
|---|---|---|---|
| apps/desktop | apps/desktop/src/backend/desktopBackend.ts | createDesktopBackendAuth | deleted; timingSafeEqual import removed |
| apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | browserAutomationGeneration | deleted; getBrowserGeneration import removed |
| apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | browserAutomationState | deleted |
| apps/desktop | apps/desktop/src/main/ipc/ipc-channels.ts | WindowsMenuPopupRequest | deleted |
| apps/desktop | apps/desktop/src/shared/action-ids.ts | ActionInvokedId | deleted |
| apps/desktop | apps/desktop/src/shared/browser-annotation.ts | isBrowserAnnotationCaptureAction | deleted |
| apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserClickCandidate | deleted |
| apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserElementsScope | deleted |
| apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserLoadState | deleted |
| apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserMouseButton | deleted |
| apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserPoint | deleted |
| apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlLabels | deleted |
| apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceOrientation | deleted |
| apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceScaleMode | deleted |
| apps/desktop | apps/desktop/src/shared/browser-overlay.ts | BrowserOverlayDialogVariant | deleted |
| apps/vscode | apps/vscode/webview-ui/src/services/config.ts | FILE_PICKER_CONFIG | deleted |
| packages/app-client | packages/app-client/src/client/sessionActions.ts | UseSessionActions | deleted |
| packages/app-client | packages/app-client/src/client/usePromptPipeline.ts | UsePromptPipeline | deleted |
| packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | MODEL_MENU_TWO_LINE_ROW_HEIGHT | deleted |
| packages/kap-server | packages/kap-server/src/lib/fileLaunch.ts | getAvailableOpenInApps | deleted with internal helper isOpenInAppAvailable, shellCommandArgs, quoteShellArg, commandExists |
| packages/kap-server | packages/kap-server/src/middleware/schema.ts | buildRouteSchema | deleted; RouteSchemaOptions kept |
| packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | findOnHosts | deleted; HostLookup kept |
| packages/migration-legacy | packages/migration-legacy/src/imported-session.ts | forgetImportedProjectIds | deleted |
| packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | OldKimiJson | deleted; schema kept (used by detect/sessions) |
| packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | OldWorkDirMeta | deleted; schema kept |
| packages/migration-legacy | packages/migration-legacy/src/paths.ts | sourceMcpOauthDir | deleted |
| packages/minidb | packages/minidb/src/codec.ts | parseBuffer | deleted; readFrameAt cascade removed |
| packages/minidb | packages/minidb/src/codec.ts | scanFrameRefsFile | deleted; scanFrameRefsFd kept |
| packages/minidb | packages/minidb/src/crc32.ts | _private | deleted |
| packages/minidb | packages/minidb/src/gen-codec.ts | readTextDictionaryImage | deleted |
| packages/minidb | packages/minidb/src/stats.ts | MiniDbStats | deleted |
| packages/minidb | packages/minidb/src/worker/text-build-core.ts | isTextBuildSegmentFile | deleted; path import removed |
| packages/minidb | packages/minidb/src/worker/text-build-core.ts | readBaseDocsImage | deleted; async variant kept |
| packages/node-sdk | packages/node-sdk/src/model-provider.ts | OAuthTokenProviderResolver | deleted; OAuthRef import removed |
| packages/node-sdk | packages/node-sdk/src/types.ts | TextPromptPart | deleted |
| scripts/prompt-optimizer | scripts/prompt-optimizer/src/benchmark/cases.ts | getCasesByCategory | deleted; getCasesBySection kept |

Total Tier A: 56; deleted: 56 (20 pilot + 36 batch C). Export surface re-checked after Batch C (see `export-surface-after-batchC.json`). Ratchet baseline lowered 40,636 -> 40,634 (downward only) because the deletions removed two frozen findings.
