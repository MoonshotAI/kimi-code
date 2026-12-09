# Dead-code candidate ledger (draft)

Generated from `analysis-smoke.json`: 9407 files, 36 workspaces, 2278 candidates, incomplete=false.

Tier A = unreferenced export / unused file / unused dependency; Tier B = internal-only, test-only, user-state. Tier C (protected) is excluded; wildcard exports cover 2,774 files.

Counts: Tier A 234, Tier B 2044.

`rg-own-only` means the batch `rg` found the symbol name only in its own declaration file. File and dependency rows are `pending` until their batch re-check.

| id | tier | kind | workspace | path | name | classification | rg | refs | first refs |
|---|---|---|---|---|---|---|---|---|---|
| D0001 | A | dependency | apps/desktop | apps/desktop/package.json | @electron/rebuild | unused-dependency | pending | - |  |
| D0002 | A | dependency | apps/desktop | apps/desktop/package.json | @iconify-json/material-icon-theme | unused-dependency | pending | - |  |
| D0003 | A | dependency | apps/desktop | apps/desktop/package.json | @iconify-json/ri | unused-dependency | pending | - |  |
| D0004 | A | dependency | apps/desktop | apps/desktop/package.json | @iconify-json/tabler | unused-dependency | pending | - |  |
| D0005 | A | dependency | apps/desktop | apps/desktop/package.json | @types/qrcode | unused-dependency | pending | - |  |
| D0006 | A | dependency | apps/desktop | apps/desktop/package.json | @types/semver | unused-dependency | pending | - |  |
| D0007 | A | dependency | apps/desktop | apps/desktop/package.json | @types/yauzl | unused-dependency | pending | - |  |
| D0008 | A | dependency | apps/desktop | apps/desktop/package.json | @types/yazl | unused-dependency | pending | - |  |
| D0009 | A | dependency | apps/kimi-code | apps/kimi-code/package.json | @moonshot-ai/vis-web | unused-dependency | pending | - |  |
| D0010 | A | dependency | apps/kimi-code | apps/kimi-code/package.json | @types/qrcode | unused-dependency | pending | - |  |
| D0011 | A | dependency | apps/kimi-code | apps/kimi-code/package.json | @types/semver | unused-dependency | pending | - |  |
| D0012 | A | dependency | apps/kimi-code | apps/kimi-code/package.json | @types/ws | unused-dependency | pending | - |  |
| D0013 | A | dependency | apps/kimi-code | apps/kimi-code/package.json | @types/yazl | unused-dependency | pending | - |  |
| D0014 | A | dependency | apps/vis/server | apps/vis/server/package.json | @types/yauzl | unused-dependency | pending | - |  |
| D0015 | A | dependency | apps/vis/server | apps/vis/server/package.json | @types/yazl | unused-dependency | pending | - |  |
| D0016 | A | dependency | apps/vis/web | apps/vis/web/package.json | @types/react | unused-dependency | pending | - |  |
| D0017 | A | dependency | apps/vis/web | apps/vis/web/package.json | @types/react-dom | unused-dependency | pending | - |  |
| D0018 | A | dependency | apps/vis/web | apps/vis/web/package.json | tailwindcss | unused-dependency | pending | - |  |
| D0019 | A | dependency | apps/vis | apps/vis/package.json | concurrently | unused-dependency | pending | - |  |
| D0020 | A | dependency | apps/vscode | apps/vscode/package.json | @base-ui/react | unused-dependency | pending | - |  |
| D0021 | A | dependency | apps/vscode | apps/vscode/package.json | @fontsource-variable/inter | unused-dependency | pending | - |  |
| D0022 | A | dependency | apps/vscode | apps/vscode/package.json | @radix-ui/react-accordion | unused-dependency | pending | - |  |
| D0023 | A | dependency | apps/vscode | apps/vscode/package.json | @testing-library/dom | unused-dependency | pending | - |  |
| D0024 | A | dependency | apps/vscode | apps/vscode/package.json | @testing-library/user-event | unused-dependency | pending | - |  |
| D0025 | A | dependency | apps/vscode | apps/vscode/package.json | @types/diff | unused-dependency | pending | - |  |
| D0026 | A | dependency | apps/vscode | apps/vscode/package.json | @types/jsdom | unused-dependency | pending | - |  |
| D0027 | A | dependency | apps/vscode | apps/vscode/package.json | @types/katex | unused-dependency | pending | - |  |
| D0028 | A | dependency | apps/vscode | apps/vscode/package.json | @types/react | unused-dependency | pending | - |  |
| D0029 | A | dependency | apps/vscode | apps/vscode/package.json | @types/react-dom | unused-dependency | pending | - |  |
| D0030 | A | dependency | apps/vscode | apps/vscode/package.json | @types/react-scroll-to-bottom | unused-dependency | pending | - |  |
| D0031 | A | dependency | apps/vscode | apps/vscode/package.json | @types/react-syntax-highlighter | unused-dependency | pending | - |  |
| D0032 | A | dependency | apps/vscode | apps/vscode/package.json | @types/vscode | unused-dependency | pending | - |  |
| D0033 | A | dependency | apps/vscode | apps/vscode/package.json | cmdk | unused-dependency | pending | - |  |
| D0034 | A | dependency | apps/vscode | apps/vscode/package.json | next-themes | unused-dependency | pending | - |  |
| D0035 | A | dependency | apps/vscode | apps/vscode/package.json | shadcn | unused-dependency | pending | - |  |
| D0036 | A | dependency | apps/vscode | apps/vscode/package.json | tailwindcss | unused-dependency | pending | - |  |
| D0037 | A | dependency | apps/vscode | apps/vscode/package.json | tw-animate-css | unused-dependency | pending | - |  |
| D0038 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/cross-spawn | unused-dependency | pending | - |  |
| D0039 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/js-yaml | unused-dependency | pending | - |  |
| D0040 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/picomatch | unused-dependency | pending | - |  |
| D0041 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/proper-lockfile | unused-dependency | pending | - |  |
| D0042 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/retry | unused-dependency | pending | - |  |
| D0043 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/semver | unused-dependency | pending | - |  |
| D0044 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/sinon | unused-dependency | pending | - |  |
| D0045 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/tar | unused-dependency | pending | - |  |
| D0046 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/yauzl | unused-dependency | pending | - |  |
| D0047 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | @types/yazl | unused-dependency | pending | - |  |
| D0048 | A | dependency | packages/agent-core-v2 | packages/agent-core-v2/package.json | cross-spawn | unused-dependency | pending | - |  |
| D0049 | A | dependency | packages/kap-server | packages/kap-server/package.json | @types/bcryptjs | unused-dependency | pending | - |  |
| D0050 | A | dependency | packages/kap-server | packages/kap-server/package.json | @types/proper-lockfile | unused-dependency | pending | - |  |
| D0051 | A | dependency | packages/kap-server | packages/kap-server/package.json | @types/semver | unused-dependency | pending | - |  |
| D0052 | A | dependency | packages/kap-server | packages/kap-server/package.json | @types/ws | unused-dependency | pending | - |  |
| D0053 | A | dependency | packages/klient | packages/klient/package.json | @types/ws | unused-dependency | pending | - |  |
| D0054 | A | dependency | packages/kosong | packages/kosong/package.json | zod-to-json-schema | unused-dependency | pending | - |  |
| D0055 | A | dependency | packages/node-sdk | packages/node-sdk/package.json | @moonshot-ai/kosong | unused-dependency | pending | - |  |
| D0056 | A | dependency | packages/node-sdk | packages/node-sdk/package.json | @types/yazl | unused-dependency | pending | - |  |
| D0057 | A | dependency | packages/oauth | packages/oauth/package.json | @moonshot-ai/kosong | unused-dependency | pending | - |  |
| D0058 | A | dependency | packages/oauth | packages/oauth/package.json | @types/proper-lockfile | unused-dependency | pending | - |  |
| D0059 | A | dependency | packages/pi-tui | packages/pi-tui/package.json | marked-cjk-friendly | unused-dependency | pending | - |  |
| D0060 | A | dependency | packages/product | packages/product/package.json | @types/semver | unused-dependency | pending | - |  |
| D0061 | A | dependency | packages/remote-control | packages/remote-control/package.json | @types/ws | unused-dependency | pending | - |  |
| D0062 | A | dependency | packages/testkit | packages/testkit/package.json | @types/ws | unused-dependency | pending | - |  |
| D0063 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-agent-service.ts | blockedHostBrowserGuidance | internal-only | pending | - |  |
| D0064 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-agent-service.ts | HOST_BROWSER_DEFAULT_TIMEOUT_MS | internal-only | pending | - |  |
| D0065 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-agent-service.ts | HOST_BROWSER_DIALOGS_REMINDER_VARIANT | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-dialog-reminder.test.ts |
| D0066 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-agent-service.ts | HOST_BROWSER_REMINDER_VARIANT | internal-only | pending | - |  |
| D0067 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserMessages | internal-only | pending | - |  |
| D0068 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserRun | internal-only | pending | - |  |
| D0069 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserRunRequest | internal-only | pending | - |  |
| D0070 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserRunResult | internal-only | pending | - |  |
| D0071 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserSubagent | internal-only | pending | - |  |
| D0072 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserSubagentState | internal-only | pending | - |  |
| D0073 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host-contract.ts | HostBrowserToolDefinition | internal-only | pending | - |  |
| D0074 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host.ts | DESKTOP_BROWSER_DIRECT_REMINDER | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0075 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host.ts | DESKTOP_BROWSER_DISABLED_REMINDER | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0076 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host.ts | DESKTOP_BROWSER_ENABLED_REMINDER | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0077 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-host.ts | DESKTOP_BROWSER_REMINDER_VARIANT | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0078 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-session-service.ts | historyUsedHostBrowser | internal-only | pending | - |  |
| D0079 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | describeRestrictedDesktopBrowser | internal-only | pending | - |  |
| D0080 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0081 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0082 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_BLOCKED_GUIDANCE | test-only | pending | 2 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts<br>apps/desktop/tests/backend/browser/browser-tool.test.ts |
| D0083 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_RESTRICTED_GUIDANCE | test-only | pending | 2 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts<br>apps/desktop/tests/backend/browser/browser-tool.test.ts |
| D0084 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_SUBAGENT_RUN_ERROR | internal-only | pending | - |  |
| D0085 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_TOOL_NAME | internal-only | pending | - |  |
| D0086 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DESKTOP_BROWSER_TOOL_POLICY_GUIDANCE | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-agent-tool.test.ts |
| D0087 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DesktopBrowserBridge | test-only | pending | 1 | apps/desktop/tests/backend/browser/browser-tool.test.ts |
| D0088 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DesktopBrowserToolContent | internal-only | pending | - |  |
| D0089 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DesktopBrowserToolRequest | internal-only | pending | - |  |
| D0090 | B | export | apps/desktop | apps/desktop/src/backend/browser/browser-tool.ts | DesktopBrowserToolResult | internal-only | pending | - |  |
| D0091 | B | export | apps/desktop | apps/desktop/src/backend/browser/host-client.ts | DesktopBrowserHostClientOptions | internal-only | pending | - |  |
| D0092 | B | export | apps/desktop | apps/desktop/src/backend/browser/host.ts | BrowserControlErrorCode | internal-only | pending | - |  |
| D0093 | A | export | apps/desktop | apps/desktop/src/backend/desktopBackend.ts | createDesktopBackendAuth | unreferenced | rg-own-only | - |  |
| D0094 | B | export | apps/desktop | apps/desktop/src/backend/desktopBackend.ts | DesktopBackend | test-only | pending | 1 | apps/desktop/tests/backend/server/desktopBackend.test.ts |
| D0095 | B | export | apps/desktop | apps/desktop/src/backend/desktopBackend.ts | DesktopBackendOptions | internal-only | pending | - |  |
| D0096 | B | export | apps/desktop | apps/desktop/src/backend/diagnostics/telemetry.ts | daysSince | test-only | pending | 1 | apps/desktop/tests/backend/diagnostics/telemetry.test.ts |
| D0097 | B | export | apps/desktop | apps/desktop/src/backend/diagnostics/telemetry.ts | DesktopTelemetryHandle | internal-only | pending | - |  |
| D0098 | B | export | apps/desktop | apps/desktop/src/backend/diagnostics/telemetry.ts | isTelemetryConsentEnabled | test-only | pending | 1 | apps/desktop/tests/backend/diagnostics/telemetry.test.ts |
| D0099 | B | export | apps/desktop | apps/desktop/src/main/app/deep-link.ts | DEEP_LINK_SCHEME | test-only | pending | 1 | apps/desktop/tests/main/app/deep-link.test.ts |
| D0100 | B | export | apps/desktop | apps/desktop/src/main/app/deep-link.ts | isKnownDeepLink | test-only | pending | 1 | apps/desktop/tests/main/app/deep-link.test.ts |
| D0101 | B | export | apps/desktop | apps/desktop/src/main/app/failure-dialog.ts | showFailureDialog | test-only | pending | 1 | apps/desktop/tests/main/app/failure-dialog.test.ts |
| D0102 | B | export | apps/desktop | apps/desktop/src/main/app/identity.ts | DesktopHostIdentity | internal-only | pending | - |  |
| D0103 | B | export | apps/desktop | apps/desktop/src/main/app/launch-state.ts | asLaunchRecord | test-only | pending | 1 | apps/desktop/tests/main/app/launch-state.test.ts |
| D0104 | B | export | apps/desktop | apps/desktop/src/main/app/launch-state.ts | evaluatePreviousLaunch | test-only | pending | 1 | apps/desktop/tests/main/app/launch-state.test.ts |
| D0105 | B | export | apps/desktop | apps/desktop/src/main/app/launch-state.ts | LaunchRecord | test-only | pending | 1 | apps/desktop/tests/main/app/launch-state.test.ts |
| D0106 | B | export | apps/desktop | apps/desktop/src/main/app/launch-state.ts | launchStatePath | internal-only | pending | - |  |
| D0107 | B | export | apps/desktop | apps/desktop/src/main/app/lifecycle.ts | runScreenAction | test-only | pending | 1 | apps/desktop/tests/main/app/lifecycle.test.ts |
| D0108 | B | export | apps/desktop | apps/desktop/src/main/app/permissions.ts | isTrustedPermissionOrigin | test-only | pending | 1 | apps/desktop/tests/main/app/permissions.test.ts |
| D0109 | B | export | apps/desktop | apps/desktop/src/main/app/protocol.ts | createAssetFailureReporter | test-only | pending | 1 | apps/desktop/tests/main/app/protocol.test.ts |
| D0110 | B | export | apps/desktop | apps/desktop/src/main/app/protocol.ts | handleRendererRequest | test-only | pending | 1 | apps/desktop/tests/main/app/protocol.test.ts |
| D0111 | B | export | apps/desktop | apps/desktop/src/main/app/protocol.ts | RENDERER_HOST | internal-only | pending | - |  |
| D0112 | B | export | apps/desktop | apps/desktop/src/main/app/protocol.ts | RENDERER_SCHEME | internal-only | pending | - |  |
| D0113 | B | export | apps/desktop | apps/desktop/src/main/app/quit-confirm.ts | busySessionsUrl | test-only | pending | 1 | apps/desktop/tests/main/app/quit-confirm.test.ts |
| D0114 | B | export | apps/desktop | apps/desktop/src/main/app/quit-confirm.ts | hasBusySession | test-only | pending | 1 | apps/desktop/tests/main/app/quit-confirm.test.ts |
| D0115 | B | export | apps/desktop | apps/desktop/src/main/app/quit-confirm.ts | parseRemoteControlEnabled | internal-only | pending | - |  |
| D0116 | B | export | apps/desktop | apps/desktop/src/main/app/quit-confirm.ts | quitConfirmStrings | test-only | pending | 1 | apps/desktop/tests/main/app/quit-confirm.test.ts |
| D0117 | B | export | apps/desktop | apps/desktop/src/main/app/quit-confirm.ts | remoteControlStatusUrl | test-only | pending | 1 | apps/desktop/tests/main/app/quit-confirm.test.ts |
| D0118 | B | export | apps/desktop | apps/desktop/src/main/app/screens.ts | SCREEN_ACTION_PREFIX | internal-only | pending | - |  |
| D0119 | B | export | apps/desktop | apps/desktop/src/main/app/screens.ts | ScreenLocale | internal-only | pending | - |  |
| D0120 | B | export | apps/desktop | apps/desktop/src/main/app/ui-state.ts | loadUiState | test-only | pending | 2 | apps/desktop/tests/main/app/ui-state.test.ts<br>apps/desktop/tests/main/server/session-continue.test.ts |
| D0121 | B | export | apps/desktop | apps/desktop/src/main/app/ui-state.ts | PendingSessionContinue | internal-only | pending | - |  |
| D0122 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-agent-downloads.ts | agentDownloadFallbackDirectory | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-agent-downloads.test.ts |
| D0123 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-annotations.ts | BrowserAnnotationAssetStore | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-annotations.test.ts |
| D0124 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-annotations.ts | resetBrowserAnnotationCaptures | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-annotations.test.ts |
| D0125 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | BrowserAutomationError | internal-only | pending | - |  |
| D0126 | A | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | browserAutomationGeneration | unreferenced | rg-own-only | - |  |
| D0127 | A | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | browserAutomationState | unreferenced | rg-own-only | - |  |
| D0128 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | fitPendingDialog | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-automation.test.ts |
| D0129 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | isAgentLocalFileAddress | internal-only | pending | - |  |
| D0130 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-automation.ts | isBrowserAutomationRenderer | internal-only | pending | - |  |
| D0131 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-control-ownership.ts | BrowserControlOwnershipState | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-control.test.ts |
| D0132 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-control.ts | BrowserInputScope | internal-only | pending | - |  |
| D0133 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-control.ts | performBrowserControlDownloadAction | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0134 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | browserAgentDownloadLocation | internal-only | pending | - |  |
| D0135 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | BrowserDownloadDialogStrings | internal-only | pending | - |  |
| D0136 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | BrowserDownloadOpenDeps | internal-only | pending | - |  |
| D0137 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | BrowserDownloadRetry | internal-only | pending | - |  |
| D0138 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | BrowserDownloadRetryDeps | internal-only | pending | - |  |
| D0139 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | EXECUTABLE_DOWNLOAD_EXTENSIONS | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-data.test.ts |
| D0140 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | isExecutableDownload | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-data.test.ts |
| D0141 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-data.ts | refreshBrowserDownloadFiles | test-only | pending | 2 | apps/desktop/tests/main/browser/browser-data.test.ts<br>apps/desktop/tests/main/ipc/register.test.ts |
| D0142 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BROWSER_BLOCKING_DIALOG_KINDS | internal-only | pending | - |  |
| D0143 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BrowserDialogAnswer | internal-only | pending | - |  |
| D0144 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BrowserDialogAnswerer | internal-only | pending | - |  |
| D0145 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BrowserDialogInput | internal-only | pending | - |  |
| D0146 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BrowserDialogRespondOutcome | internal-only | pending | - |  |
| D0147 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | BrowserDialogResponse | internal-only | pending | - |  |
| D0148 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-dialogs.ts | cancelBrowserDialog | test-only | pending | 3 | apps/desktop/tests/main/browser/browser-automation.test.ts<br>apps/desktop/tests/main/browser/browser-dialogs.test.ts |
| D0149 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-file-read-guard.ts | blocksFileRead | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-file-read-guard.test.ts |
| D0150 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-file-read-guard.ts | FileRequestDetails | internal-only | pending | - |  |
| D0151 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-file-read-guard.ts | withoutFileWorkers | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-file-read-guard.test.ts |
| D0152 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-link-click-script.ts | BROWSER_LINK_CLICK_MAX_AGE_MS | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-link-click-script.test.ts |
| D0153 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-local-file.ts | BrowserLocalFileError | internal-only | pending | - |  |
| D0154 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | browserModelOverlayLayout | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-overlay.test.ts |
| D0155 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | BrowserModelOverlayLayout | internal-only | pending | - |  |
| D0156 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | BrowserModelOverlayLayoutInput | internal-only | pending | - |  |
| D0157 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | BrowserOverlayPositionInput | internal-only | pending | - |  |
| D0158 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_ANCHOR_OFFSET | internal-only | pending | - |  |
| D0159 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_FLYOUT_RESERVE_BOTTOM | internal-only | pending | - |  |
| D0160 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_FLYOUT_RESERVE_TOP | internal-only | pending | - |  |
| D0161 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_FLYOUT_RESERVE_X | internal-only | pending | - |  |
| D0162 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_MAX_HEIGHT | internal-only | pending | - |  |
| D0163 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | MODEL_OVERLAY_MENU_WIDTH | internal-only | pending | - |  |
| D0164 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-overlay.ts | modelOverlayMaxHeight | internal-only | pending | - |  |
| D0165 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page-dialogs.ts | browserFileFilters | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-page-dialogs.test.ts |
| D0166 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page-dialogs.ts | BrowserPageDialogOptions | internal-only | pending | - |  |
| D0167 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | BROWSER_PAGE_SCRIPT_TIMEOUT_MS | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-page.test.ts |
| D0168 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | elementCommandCode | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-page.test.ts |
| D0169 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | elementPresentationCode | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-page.test.ts |
| D0170 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | receiptFrameCode | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-page.test.ts |
| D0171 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | ReceiptFrameRequest | internal-only | pending | - |  |
| D0172 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-page.ts | visualTargetProbeCode | test-only | pending | 2 | apps/desktop/tests/main/browser/browser-click-probe.test.ts<br>apps/desktop/tests/main/browser/browser-page.test.ts |
| D0173 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-receipt-image.ts | ReceiptRect | internal-only | pending | - |  |
| D0174 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-receipts.ts | pruneBrowserReceipts | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-receipts.test.ts |
| D0175 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-session-store.ts | SavedBrowserPage | internal-only | pending | - |  |
| D0176 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-upload-policy.ts | BrowserUploadContext | internal-only | pending | - |  |
| D0177 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-upload-policy.ts | BrowserUploadDecision | internal-only | pending | - |  |
| D0178 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-user-agent-sync.ts | BrowserUserAgentSyncOptions | internal-only | pending | - |  |
| D0179 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-user-agent.ts | browserHostArchitecture | internal-only | pending | - |  |
| D0180 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | BrowserEntrySnapshot | internal-only | pending | - |  |
| D0181 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | browserHostLayerOrder | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0182 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | browserUserAgent | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0183 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | BrowserZoomAction | internal-only | pending | - |  |
| D0184 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | grantBrowserUnload | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0185 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | isAllowedBrowserUrl | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0186 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | normalizeBrowserAddress | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0187 | B | export | apps/desktop | apps/desktop/src/main/browser/browser-view.ts | takeBrowserUnloadGrant | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-view.test.ts |
| D0188 | B | export | apps/desktop | apps/desktop/src/main/browser/downloads.ts | DownloadDeps | internal-only | pending | - |  |
| D0189 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | electronFuseBinary | test-only | pending | 1 | apps/desktop/tests/main/browser/local-pages-policy.test.ts |
| D0190 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | fileProtocolPrivilegesDisabled | test-only | pending | 1 | apps/desktop/tests/main/browser/local-pages-policy.test.ts |
| D0191 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | FUSE_READ_TIMEOUT_MS | test-only | pending | 1 | apps/desktop/tests/main/browser/local-pages-policy.test.ts |
| D0192 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | LocalPagesPolicy | internal-only | pending | - |  |
| D0193 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | LocalPagesPolicyOptions | internal-only | pending | - |  |
| D0194 | B | export | apps/desktop | apps/desktop/src/main/browser/local-pages-policy.ts | UNSAFE_LOCAL_PAGES_ENV | test-only | pending | 1 | apps/desktop/tests/main/browser/local-pages-policy.test.ts |
| D0195 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | bitmapStats | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0196 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | CaptureStats | internal-only | pending | - |  |
| D0197 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | describeDescendantProcesses | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0198 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | describeDisplay | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0199 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | gpuFeatureSummary | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0200 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | logHealth | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0201 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | logRuntimeEnvironment | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0202 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | PAGE_PROBE_SCRIPT | internal-only | pending | - |  |
| D0203 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/collector.ts | summarizeGpuInfo | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/collector.test.ts |
| D0204 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/diagnostics-export.ts | collectDiagnosticsEntries | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/diagnostics-export.test.ts |
| D0205 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/diagnostics-export.ts | DiagnosticsEntry | internal-only | pending | - |  |
| D0206 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/diagnostics-export.ts | diagnosticsFileName | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/diagnostics-export.test.ts |
| D0207 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/diagnostics-export.ts | writeDiagnosticsZip | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/diagnostics-export.test.ts |
| D0208 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/incidents.ts | incidentFileName | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/incidents.test.ts |
| D0209 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/incidents.ts | IncidentInput | internal-only | pending | - |  |
| D0210 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/incidents.ts | serializeIncident | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/incidents.test.ts |
| D0211 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | DiagnosticFile | internal-only | pending | - |  |
| D0212 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | MAX_CRASH_DUMP_BYTES | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/log-retention.test.ts |
| D0213 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | MAX_CRASH_DUMPS | internal-only | pending | - |  |
| D0214 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | MAX_INCIDENT_FILES | internal-only | pending | - |  |
| D0215 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | pruneDiagnosticFiles | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/log-retention.test.ts |
| D0216 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | RetentionLimits | internal-only | pending | - |  |
| D0217 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log-retention.ts | selectExpiredFiles | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/log-retention.test.ts |
| D0218 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | installCrashGuards | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/log.test.ts |
| D0219 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | isUndiciStreamCloseRace | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/log.test.ts |
| D0220 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | rotateLogFiles | internal-only | pending | - |  |
| D0221 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | StartupStep | internal-only | pending | - |  |
| D0222 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | UncaughtErrorNotice | test-only | pending | 1 | apps/desktop/tests/main/app/uncaught-error-notice.test.ts |
| D0223 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/log.ts | UncaughtErrorReport | internal-only | pending | - |  |
| D0224 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/renderer-log.ts | asRendererLogPayload | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/renderer-log.test.ts |
| D0225 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/renderer-log.ts | RendererLogLevel | internal-only | pending | - |  |
| D0226 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/renderer-log.ts | RendererLogPayload | internal-only | pending | - |  |
| D0227 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/renderer-log.ts | RendererLogWriter | internal-only | pending | - |  |
| D0228 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/renderer-log.ts | serializeRendererLogDetail | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/renderer-log.test.ts |
| D0229 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/startup-milestones.ts | asRendererMilestone | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/startup-milestones.test.ts |
| D0230 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/startup-milestones.ts | RendererMilestone | internal-only | pending | - |  |
| D0231 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/system-metrics.ts | ChromiumProcessMetrics | internal-only | pending | - |  |
| D0232 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/system-metrics.ts | DescendantProcessMetrics | internal-only | pending | - |  |
| D0233 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/system-metrics.ts | DesktopSystemMetricsOptions | internal-only | pending | - |  |
| D0234 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/system-metrics.ts | RendererJsHeap | internal-only | pending | - |  |
| D0235 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/system-metrics.ts | summarizeDescendantProcesses | internal-only | pending | - |  |
| D0236 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | AppCrashedEvent | internal-only | pending | - |  |
| D0237 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | AppLaunchedEvent | internal-only | pending | - |  |
| D0238 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | BrowserControlChangedEvent | internal-only | pending | - |  |
| D0239 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | BrowserMcpReconnectEvent | internal-only | pending | - |  |
| D0240 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | EmbeddedRendererLoadResultEvent | internal-only | pending | - |  |
| D0241 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | GlobalShortcutInvokedEvent | internal-only | pending | - |  |
| D0242 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | GlobalShortcutRegisterFailedEvent | internal-only | pending | - |  |
| D0243 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | MenuActionEvent | internal-only | pending | - |  |
| D0244 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | NativeIpcUsedEvent | internal-only | pending | - |  |
| D0245 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | QuitConfirmationEvent | internal-only | pending | - |  |
| D0246 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | RendererCrashedEvent | internal-only | pending | - |  |
| D0247 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | StartupFailureScreenShownEvent | internal-only | pending | - |  |
| D0248 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | StartupTimingEvent | internal-only | pending | - |  |
| D0249 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | StartupWebAssetsWaitEvent | internal-only | pending | - |  |
| D0250 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | TrayActionEvent | internal-only | pending | - |  |
| D0251 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | UpdateSessionContinueEvent | internal-only | pending | - |  |
| D0252 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/telemetry-events.ts | UpdateStatusChangedEvent | internal-only | pending | - |  |
| D0253 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/trace.ts | createTraceRecorder | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/trace.test.ts |
| D0254 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/trace.ts | traceFileName | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/trace.test.ts |
| D0255 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/trace.ts | TraceRecorder | internal-only | pending | - |  |
| D0256 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/trace.ts | TraceRecorderDeps | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/trace.test.ts |
| D0257 | B | export | apps/desktop | apps/desktop/src/main/diagnostics/trace.ts | TraceToggleResult | internal-only | pending | - |  |
| D0258 | B | export | apps/desktop | apps/desktop/src/main/ipc/bridge/systemBridge.ts | DialogOptions | internal-only | pending | - |  |
| D0259 | B | export | apps/desktop | apps/desktop/src/main/ipc/bridge/systemBridge.ts | NativeTerminalInfo | user-state | pending | 1 | apps/desktop/src/main/terminal/manager.ts |
| D0260 | B | export | apps/desktop | apps/desktop/src/main/ipc/bridge/systemBridge.ts | OpenInApp | internal-only | pending | - |  |
| D0261 | B | export | apps/desktop | apps/desktop/src/main/ipc/bridge/windowBridge.ts | LinuxNativeTitleBarResult | internal-only | pending | - |  |
| D0262 | A | export | apps/desktop | apps/desktop/src/main/ipc/ipc-channels.ts | WindowsMenuPopupRequest | unreferenced | rg-own-only | - |  |
| D0263 | B | export | apps/desktop | apps/desktop/src/main/ipc/preload.ts | KimiDesktopApi | internal-only | pending | - |  |
| D0264 | B | export | apps/desktop | apps/desktop/src/main/release/release-channel.ts | isDevCanaryOverride | test-only | pending | 1 | apps/desktop/tests/main/release/canary.test.ts |
| D0265 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | canImportStableSettings | test-only | pending | 1 | apps/desktop/tests/main/release/stable-settings-import.test.ts |
| D0266 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | consumeImportMarker | test-only | pending | 1 | apps/desktop/tests/main/release/stable-settings-import.test.ts |
| D0267 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | isStableAppRunning | test-only | pending | 1 | apps/desktop/tests/main/release/stable-settings-import.test.ts |
| D0268 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | performStableSettingsImport | test-only | pending | 1 | apps/desktop/tests/main/release/stable-settings-import.test.ts |
| D0269 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | STABLE_USERDATA_NAME | internal-only | pending | - |  |
| D0270 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | StableImportMarker | internal-only | pending | - |  |
| D0271 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | StableImportOutcome | internal-only | pending | - |  |
| D0272 | B | export | apps/desktop | apps/desktop/src/main/release/stable-settings-import.ts | StableImportPrecheck | internal-only | pending | - |  |
| D0273 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | fetchReleaseNotes | test-only | pending | 1 | apps/desktop/tests/main/release/updater.test.ts |
| D0274 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | ReleaseNotes | test-only | pending | 1 | apps/desktop/tests/main/release/updater.test.ts |
| D0275 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | startAutoUpdater | test-only | pending | 1 | apps/desktop/tests/main/release/updater.test.ts |
| D0276 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | StartAutoUpdaterDeps | internal-only | pending | - |  |
| D0277 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | updateChannelFromVersion | test-only | pending | 1 | apps/desktop/tests/main/release/updater.test.ts |
| D0278 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | UpdateController | test-only | pending | 1 | apps/desktop/tests/main/release/updater.test.ts |
| D0279 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | UpdateRestartDeps | internal-only | pending | - |  |
| D0280 | B | export | apps/desktop | apps/desktop/src/main/release/updater.ts | UpdaterLike | internal-only | pending | - |  |
| D0281 | B | export | apps/desktop | apps/desktop/src/main/screenshot/controller.ts | FrameSourceLike | test-only | pending | 1 | apps/desktop/tests/main/screenshot/controller.test.ts |
| D0282 | B | export | apps/desktop | apps/desktop/src/main/screenshot/controller.ts | matchFramesToDisplays | test-only | pending | 1 | apps/desktop/tests/main/screenshot/controller.test.ts |
| D0283 | B | export | apps/desktop | apps/desktop/src/main/screenshot/native-inspect.ts | NativeWindowInspection | internal-only | pending | - |  |
| D0284 | B | export | apps/desktop | apps/desktop/src/main/screenshot/screenshot-capture-stream.ts | StreamFrame | internal-only | pending | - |  |
| D0285 | B | export | apps/desktop | apps/desktop/src/main/screenshot/screenshot-native.ts | WindowsOverlayPlacement | internal-only | pending | - |  |
| D0286 | B | export | apps/desktop | apps/desktop/src/main/screenshot/screenshot-output.ts | pinMenu | test-only | pending | 1 | apps/desktop/tests/main/screenshot/screenshot-output-failures.test.ts |
| D0287 | B | export | apps/desktop | apps/desktop/src/main/screenshot/screenshot-source.ts | DisplaySourceLike | internal-only | pending | - |  |
| D0288 | B | export | apps/desktop | apps/desktop/src/main/screenshot/screenshot-windows.ts | candidatesByDisplay | test-only | pending | 1 | apps/desktop/tests/main/screenshot/screenshot-windows.test.ts |
| D0289 | B | export | apps/desktop | apps/desktop/src/main/server/backend-process.ts | DesktopBackendProcessOptions | internal-only | pending | - |  |
| D0290 | B | export | apps/desktop | apps/desktop/src/main/server/backend-process.ts | parseBackendReady | internal-only | pending | - |  |
| D0291 | B | export | apps/desktop | apps/desktop/src/main/server/connect-target.ts | ConnectTarget | internal-only | pending | - |  |
| D0292 | B | export | apps/desktop | apps/desktop/src/main/server/embedded-server.ts | StartDesktopServerOptions | internal-only | pending | - |  |
| D0293 | B | export | apps/desktop | apps/desktop/src/main/server/feedback-proxy.ts | FeedbackProxyResolutionError | test-only | pending | 1 | apps/desktop/tests/main/server/feedback-proxy.test.ts |
| D0294 | B | export | apps/desktop | apps/desktop/src/main/server/feedback-proxy.ts | proxyChainFromPacResult | test-only | pending | 1 | apps/desktop/tests/main/server/feedback-proxy.test.ts |
| D0295 | B | export | apps/desktop | apps/desktop/src/main/server/feedback-proxy.ts | proxyUrlFromPacResult | test-only | pending | 1 | apps/desktop/tests/main/server/feedback-proxy.test.ts |
| D0296 | B | export | apps/desktop | apps/desktop/src/main/server/region.ts | parseServerRegionEnvelope | test-only | pending | 1 | apps/desktop/tests/main/server/region.test.ts |
| D0297 | B | export | apps/desktop | apps/desktop/src/main/server/region.ts | SERVER_REGION_PROFILES | internal-only | pending | - |  |
| D0298 | B | export | apps/desktop | apps/desktop/src/main/server/region.ts | ServerRegion | internal-only | pending | - |  |
| D0299 | B | export | apps/desktop | apps/desktop/src/main/server/remote-control-restore.ts | shouldRestoreRemoteControl | test-only | pending | 1 | apps/desktop/tests/main/server/remote-control-restore.test.ts |
| D0300 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | BrowserContextInfo | internal-only | pending | - |  |
| D0301 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | browserMenuTemplate | test-only | pending | 1 | apps/desktop/tests/main/shell/context-menu.test.ts |
| D0302 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | EditableContextInfo | test-only | pending | 1 | apps/desktop/tests/main/shell/context-menu.test.ts |
| D0303 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | editableMenuTemplate | test-only | pending | 1 | apps/desktop/tests/main/shell/context-menu.test.ts |
| D0304 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | selectionMenuTemplate | test-only | pending | 1 | apps/desktop/tests/main/shell/context-menu.test.ts |
| D0305 | B | export | apps/desktop | apps/desktop/src/main/shell/context-menu.ts | selectionPreview | test-only | pending | 1 | apps/desktop/tests/main/shell/context-menu.test.ts |
| D0306 | B | export | apps/desktop | apps/desktop/src/main/shell/dock-icon.ts | DockIconEnv | internal-only | pending | - |  |
| D0307 | B | export | apps/desktop | apps/desktop/src/main/shell/external-links.ts | decideNavigation | test-only | pending | 1 | apps/desktop/tests/main/shell/external-links.test.ts |
| D0308 | B | export | apps/desktop | apps/desktop/src/main/shell/external-links.ts | decideWindowOpen | test-only | pending | 1 | apps/desktop/tests/main/shell/external-links.test.ts |
| D0309 | B | export | apps/desktop | apps/desktop/src/main/shell/external-links.ts | isServerApiUrl | test-only | pending | 1 | apps/desktop/tests/main/shell/external-links.test.ts |
| D0310 | B | export | apps/desktop | apps/desktop/src/main/shell/external-links.ts | LinkAction | internal-only | pending | - |  |
| D0311 | B | export | apps/desktop | apps/desktop/src/main/shell/external-links.ts | ServerRequestTarget | internal-only | pending | - |  |
| D0312 | B | export | apps/desktop | apps/desktop/src/main/shell/jump-list.ts | buildJumpListCategories | test-only | pending | 1 | apps/desktop/tests/main/shell/jump-list.test.ts |
| D0313 | B | export | apps/desktop | apps/desktop/src/main/shell/jump-list.ts | filterRemovedJumpListWorkspaces | test-only | pending | 1 | apps/desktop/tests/main/shell/jump-list.test.ts |
| D0314 | B | export | apps/desktop | apps/desktop/src/main/shell/jump-list.ts | LaunchAction | internal-only | pending | - |  |
| D0315 | B | export | apps/desktop | apps/desktop/src/main/shell/menu.ts | MenuSuspension | internal-only | pending | - |  |
| D0316 | B | export | apps/desktop | apps/desktop/src/main/shell/menu.ts | menuTemplate | test-only | pending | 2 | apps/desktop/tests/main/shell/menu-external-link-failures.test.ts<br>apps/desktop/tests/main/shell/menu.test.ts |
| D0317 | B | export | apps/desktop | apps/desktop/src/main/shell/menu.ts | normalizeMenuPopupPoint | test-only | pending | 1 | apps/desktop/tests/main/shell/menu.test.ts |
| D0318 | B | export | apps/desktop | apps/desktop/src/main/shell/menu.ts | windowsMenuTemplate | test-only | pending | 1 | apps/desktop/tests/main/shell/menu.test.ts |
| D0319 | B | export | apps/desktop | apps/desktop/src/main/shell/shortcuts.ts | GlobalShortcutAction | internal-only | pending | - |  |
| D0320 | B | export | apps/desktop | apps/desktop/src/main/shell/taskbar.ts | badgePixels | test-only | pending | 1 | apps/desktop/tests/main/shell/taskbar.test.ts |
| D0321 | B | export | apps/desktop | apps/desktop/src/main/shell/taskbar.ts | badgeText | test-only | pending | 1 | apps/desktop/tests/main/shell/taskbar.test.ts |
| D0322 | B | export | apps/desktop | apps/desktop/src/main/shell/taskbar.ts | createTaskbarAttention | test-only | pending | 1 | apps/desktop/tests/main/shell/taskbar.test.ts |
| D0323 | B | export | apps/desktop | apps/desktop/src/main/shell/taskbar.ts | TaskbarAttentionController | internal-only | pending | - |  |
| D0324 | B | export | apps/desktop | apps/desktop/src/main/shell/taskbar.ts | TaskbarWindowLike | test-only | pending | 1 | apps/desktop/tests/main/shell/taskbar.test.ts |
| D0325 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | dockBadgeText | test-only | pending | 1 | apps/desktop/tests/main/shell/tray.test.ts |
| D0326 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | TrayActions | internal-only | pending | - |  |
| D0327 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | trayAttentionItemLabel | test-only | pending | 1 | apps/desktop/tests/main/shell/tray.test.ts |
| D0328 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | trayAttentionSummary | test-only | pending | 1 | apps/desktop/tests/main/shell/tray.test.ts |
| D0329 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | trayAttentionTitle | test-only | pending | 1 | apps/desktop/tests/main/shell/tray.test.ts |
| D0330 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | TrayIconEnv | internal-only | pending | - |  |
| D0331 | B | export | apps/desktop | apps/desktop/src/main/shell/tray.ts | trayIconPath | test-only | pending | 1 | apps/desktop/tests/main/shell/tray.test.ts |
| D0332 | B | export | apps/desktop | apps/desktop/src/main/system/open-in.ts | OpenInAppInfo | internal-only | pending | - |  |
| D0333 | B | export | apps/desktop | apps/desktop/src/main/system/open-in.ts | OpenInDetectDeps | internal-only | pending | - |  |
| D0334 | B | export | apps/desktop | apps/desktop/src/main/system/open-in.ts | OpenInRunDeps | internal-only | pending | - |  |
| D0335 | B | export | apps/desktop | apps/desktop/src/main/system/prevent-lid-sleep.ts | parseWindowsLidActions | test-only | pending | 1 | apps/desktop/tests/main/system/prevent-lid-sleep.test.ts |
| D0336 | B | export | apps/desktop | apps/desktop/src/main/system/provider-models-fetch.ts | ProviderModelsFetchRequest | internal-only | pending | - |  |
| D0337 | B | export | apps/desktop | apps/desktop/src/main/system/shell-env.ts | mergeShellEnv | test-only | pending | 1 | apps/desktop/tests/main/system/shell-env.test.ts |
| D0338 | B | export | apps/desktop | apps/desktop/src/main/system/shell-env.ts | parseShellEnvDump | test-only | pending | 1 | apps/desktop/tests/main/system/shell-env.test.ts |
| D0339 | B | export | apps/desktop | apps/desktop/src/main/system/win-registry.ts | buildRegQueryCommand | test-only | pending | 1 | apps/desktop/tests/main/system/win-registry.test.ts |
| D0340 | B | export | apps/desktop | apps/desktop/src/main/system/win-registry.ts | createRegQuery | test-only | pending | 1 | apps/desktop/tests/main/system/win-registry.test.ts |
| D0341 | B | export | apps/desktop | apps/desktop/src/main/system/win-registry.ts | parseRegOutput | test-only | pending | 1 | apps/desktop/tests/main/system/win-registry.test.ts |
| D0342 | B | export | apps/desktop | apps/desktop/src/main/system/windows-lid-state.ts | LidActions | test-only | pending | 1 | apps/desktop/tests/main/system/windows-lid-integration.test.ts |
| D0343 | B | export | apps/desktop | apps/desktop/src/main/system/windows-lid-state.ts | WindowsLidState | test-only | pending | 2 | apps/desktop/tests/main/system/windows-lid-integration.test.ts<br>apps/desktop/tests/main/system/windows-lid-state.test.ts |
| D0344 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | createTerminalManager | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0345 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | defaultShellEnv | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0346 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | MAX_TERMINALS | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0347 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | PtyProcess | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0348 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | resolveSshExecutable | user-state | pending | 2 | .upstream/PLAYBOOK.md<br>apps/desktop/tests/main/terminal/manager.test.ts |
| D0349 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | SpawnPty | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0350 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | TerminalManager | internal-only | pending | - |  |
| D0351 | B | export | apps/desktop | apps/desktop/src/main/terminal/manager.ts | TerminalManagerDeps | user-state | pending | 1 | apps/desktop/tests/main/terminal/manager.test.ts |
| D0352 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | parseUnixProcesses | test-only | pending | 1 | apps/desktop/tests/main/terminal/processes.test.ts |
| D0353 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | parseUnixProcessMemory | test-only | pending | 1 | apps/desktop/tests/main/terminal/processes.test.ts |
| D0354 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | parseWindowsProcesses | test-only | pending | 1 | apps/desktop/tests/main/terminal/processes.test.ts |
| D0355 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | ProcessEntry | user-state | pending | 1 | apps/desktop/src/main/terminal/manager.ts |
| D0356 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | readTerminalProcesses | user-state | pending | 1 | apps/desktop/src/main/terminal/manager.ts |
| D0357 | B | export | apps/desktop | apps/desktop/src/main/terminal/processes.ts | terminalActivityOf | user-state | pending | 2 | apps/desktop/src/main/terminal/manager.ts<br>apps/desktop/tests/main/terminal/processes.test.ts |
| D0358 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | applyTitleBarOverlay | internal-only | pending | - |  |
| D0359 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | clampBoundsToWorkArea | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0360 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | createMainWindow | internal-only | pending | - |  |
| D0361 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | drainLaunchActions | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0362 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | focusMainRendererOnWindowFocus | internal-only | pending | - |  |
| D0363 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | installWindowsSessionEndWatch | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0364 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | isAppRendererUrl | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0365 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | isMarkedQuitting | test-only | pending | 2 | apps/desktop/tests/main/app/lifecycle.test.ts<br>apps/desktop/tests/main/window/main-window.test.ts |
| D0366 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | looksMaximizedBounds | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0367 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | shouldHideOnClose | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0368 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | shouldPersistBounds | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0369 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | titleBarWindowOptions | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0370 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | vibrancyWindowOptions | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0371 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | windowsAppDetails | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0372 | B | export | apps/desktop | apps/desktop/src/main/window/main-window.ts | windowsWindowOptions | test-only | pending | 1 | apps/desktop/tests/main/window/main-window.test.ts |
| D0373 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | BOOT_STALL_MS | test-only | pending | 1 | apps/desktop/tests/main/window/white-screen-watchdog.test.ts |
| D0374 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | groupStacks | test-only | pending | 1 | apps/desktop/tests/main/window/white-screen-watchdog.test.ts |
| D0375 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | MAX_STACK_SAMPLES | test-only | pending | 1 | apps/desktop/tests/main/window/white-screen-watchdog.test.ts |
| D0376 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | MOUNT_STALL_MS | test-only | pending | 1 | apps/desktop/tests/main/window/white-screen-watchdog.test.ts |
| D0377 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | STACK_SAMPLE_INTERVAL_MS | test-only | pending | 1 | apps/desktop/tests/main/window/white-screen-watchdog.test.ts |
| D0378 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | WatchdogOptions | internal-only | pending | - |  |
| D0379 | B | export | apps/desktop | apps/desktop/src/main/window/white-screen-watchdog.ts | WatchedContents | internal-only | pending | - |  |
| D0380 | B | export | apps/desktop | apps/desktop/src/main/window/window-corners.ts | CornerRadii | internal-only | pending | - |  |
| D0381 | B | export | apps/desktop | apps/desktop/src/main/window/window-corners.ts | WindowCornerState | internal-only | pending | - |  |
| D0382 | B | export | apps/desktop | apps/desktop/src/main/window/window-corners.ts | WindowEdgeGeometry | internal-only | pending | - |  |
| D0383 | B | export | apps/desktop | apps/desktop/src/renderer/api/config.ts | EMBEDDED_UI_PREFERENCES_KEY | test-only | pending | 1 | apps/desktop/src/renderer/api/config.test.ts |
| D0384 | B | export | apps/desktop | apps/desktop/src/renderer/api/config.ts | KimiApiConfig | internal-only | pending | - |  |
| D0385 | B | export | apps/desktop | apps/desktop/src/renderer/components/panel/panelAdapters.ts | PanelAdapterClient | internal-only | pending | - |  |
| D0386 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useDesktopFeedback.ts | FEEDBACK_FORM_STALE_MS | test-only | pending | 1 | apps/desktop/tests/renderer/useDesktopFeedback.test.ts |
| D0387 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useDesktopFeedback.ts | FeedbackRating | internal-only | pending | - |  |
| D0388 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useDesktopFeedback.ts | ReplyFeedbackCloseReason | internal-only | pending | - |  |
| D0389 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useFullscreen.ts | createFullscreenTracker | test-only | pending | 1 | apps/desktop/src/renderer/composables/useFullscreen.test.ts |
| D0390 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useJumpList.ts | createJumpListReporter | test-only | pending | 1 | apps/desktop/tests/renderer/useJumpList.test.ts |
| D0391 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useJumpList.ts | createLaunchActionRouter | test-only | pending | 1 | apps/desktop/tests/renderer/useJumpList.test.ts |
| D0392 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useJumpList.ts | jumpListEntriesEqual | test-only | pending | 1 | apps/desktop/tests/renderer/useJumpList.test.ts |
| D0393 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useJumpList.ts | JumpListWorkspaceEntry | test-only | pending | 1 | apps/desktop/tests/renderer/useJumpList.test.ts |
| D0394 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useNativeTerminal.ts | canUseNativeTerminal | test-only | pending | 1 | apps/desktop/tests/renderer/useNativeTerminal.test.ts |
| D0395 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useNativeTerminal.ts | createNativeTerminalStore | test-only | pending | 1 | apps/desktop/tests/renderer/useNativeTerminal.test.ts |
| D0396 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useNativeTerminal.ts | MAX_TERMINAL_SESSIONS | test-only | pending | 1 | apps/desktop/tests/renderer/useNativeTerminal.test.ts |
| D0397 | B | export | apps/desktop | apps/desktop/src/renderer/composables/usePanelExpandedEscape.ts | PanelExpandedEscapeOptions | internal-only | pending | - |  |
| D0398 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useQuitConfirm.ts | createQuitConfirmHandler | test-only | pending | 1 | apps/desktop/tests/renderer/useQuitConfirm.test.ts |
| D0399 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useRemoteControl.ts | alreadyRunningHolder | test-only | pending | 1 | apps/desktop/tests/renderer/remoteControl.test.ts |
| D0400 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useRemoteControl.ts | RemoteControlApi | test-only | pending | 1 | apps/desktop/tests/renderer/remoteControl.test.ts |
| D0401 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useSessionInfoLayout.ts | SESSION_INFO_MIN_CONVERSATION_WIDTH | internal-only | pending | - |  |
| D0402 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useSessionInfoLayout.ts | SESSION_INFO_SIDEBAR_THRESHOLD | internal-only | pending | - |  |
| D0403 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useSessionInfoLayout.ts | SESSION_INFO_SIDEBAR_WIDTH | internal-only | pending | - |  |
| D0404 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useSessionInfoLayout.ts | sessionInfoModeForWidth | test-only | pending | 1 | apps/desktop/tests/renderer/sessionInfoLayout.test.ts |
| D0405 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useShortcuts.ts | ShortcutOverrides | internal-only | pending | - |  |
| D0406 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useShortcuts.ts | ShortcutTooltip | internal-only | pending | - |  |
| D0407 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTerminalSelectionQuote.ts | TerminalSelectionQuote | internal-only | pending | - |  |
| D0408 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTerminalSelectionQuote.ts | TerminalSelectionQuoteOptions | internal-only | pending | - |  |
| D0409 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTerminalSelectionQuote.ts | XtermSelectionSource | internal-only | pending | - |  |
| D0410 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTranscriptScroll.ts | TranscriptScrollBindingOptions | internal-only | pending | - |  |
| D0411 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | buildTrayAttention | test-only | pending | 1 | apps/desktop/tests/renderer/useTrayAttention.test.ts |
| D0412 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | createTrayAttentionReporter | test-only | pending | 1 | apps/desktop/tests/renderer/useTrayAttention.test.ts |
| D0413 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | createTrayLocaleSync | test-only | pending | 1 | apps/desktop/tests/renderer/useTrayAttention.test.ts |
| D0414 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | createTraySessionSelector | test-only | pending | 1 | apps/desktop/tests/renderer/useTrayAttention.test.ts |
| D0415 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | TrayAttentionCounts | test-only | pending | 1 | apps/desktop/tests/renderer/useTrayAttention.test.ts |
| D0416 | B | export | apps/desktop | apps/desktop/src/renderer/composables/useTrayAttention.ts | trayAttentionEqual | internal-only | pending | - |  |
| D0417 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserAddressSuggestions.ts | collapseBrowserSuggestionUrl | test-only | pending | 1 | apps/desktop/tests/renderer/browser-address-suggestions.test.ts |
| D0418 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserAddressSuggestions.ts | normalizeBrowserSuggestionUrl | test-only | pending | 1 | apps/desktop/tests/renderer/browser-address-suggestions.test.ts |
| D0419 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserControlPresentation.ts | browserControlDialogLabels | test-only | pending | 1 | apps/desktop/tests/renderer/browser-control-dialogs.test.ts |
| D0420 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | aggregateBrowserDownloadProgress | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0421 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BROWSER_DOWNLOAD_RETENTION_MS | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0422 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BrowserDownloadAggregate | internal-only | pending | - |  |
| D0423 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BrowserDownloadEndTimes | internal-only | pending | - |  |
| D0424 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BrowserDownloadIndicator | internal-only | pending | - |  |
| D0425 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BrowserDownloadsStore | internal-only | pending | - |  |
| D0426 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | BrowserDownloadTranslate | internal-only | pending | - |  |
| D0427 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | downloadActivityAt | internal-only | pending | - |  |
| D0428 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | downloadProgressStatus | internal-only | pending | - |  |
| D0429 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | downloadStateLabel | internal-only | pending | - |  |
| D0430 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | finishedBrowserDownloads | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0431 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | hasUnseenBrowserDownloads | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0432 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | isDownloadInProgress | internal-only | pending | - |  |
| D0433 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | nextBrowserDownloadExpiry | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0434 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | recentBrowserDownloads | test-only | pending | 1 | apps/desktop/tests/renderer/browser-download-indicator.test.ts |
| D0435 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserDownloads.ts | startedBrowserDownloads | internal-only | pending | - |  |
| D0436 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserExecutionReadiness.ts | BrowserCommandGateOptions | internal-only | pending | - |  |
| D0437 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserExecutionReadiness.ts | BrowserCommandSession | internal-only | pending | - |  |
| D0438 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserOverlayDialog.ts | BrowserOverlayDialogHandle | internal-only | pending | - |  |
| D0439 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserOverlayMenu.ts | BrowserOverlayMenuHandle | internal-only | pending | - |  |
| D0440 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserOverlayMenu.ts | toPlainModelMenuPayload | internal-only | pending | - |  |
| D0441 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserPageDialogs.ts | activeBrowserPageDialog | test-only | pending | 1 | apps/desktop/tests/renderer/browser-page-dialog-agent.test.ts |
| D0442 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserPageDialogs.ts | browserPageDialogContent | test-only | pending | 1 | apps/desktop/tests/renderer/browser-page-dialog-agent.test.ts |
| D0443 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserSeeThrough.ts | BROWSER_SEE_THROUGH_CLASS | internal-only | pending | - |  |
| D0444 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserSeeThrough.ts | BrowserSeeThroughHole | internal-only | pending | - |  |
| D0445 | B | export | apps/desktop | apps/desktop/src/renderer/lib/browserTextHighlight.ts | BrowserTextSegment | internal-only | pending | - |  |
| D0446 | B | export | apps/desktop | apps/desktop/src/renderer/lib/desktopFailureToasts.ts | desktopFailureNotice | test-only | pending | 1 | apps/desktop/tests/renderer/desktopFailureToasts.test.ts |
| D0447 | B | export | apps/desktop | apps/desktop/src/renderer/lib/dockIconChoice.ts | loadDockIconChoice | internal-only | pending | - |  |
| D0448 | B | export | apps/desktop | apps/desktop/src/renderer/lib/feedbackTelemetry.ts | FeedbackClientFailure | internal-only | pending | - |  |
| D0449 | B | export | apps/desktop | apps/desktop/src/renderer/lib/forcedUpgrade.ts | desktopMinimumVersion | test-only | pending | 1 | apps/desktop/tests/renderer/forced-upgrade.test.ts |
| D0450 | B | export | apps/desktop | apps/desktop/src/renderer/lib/forcedUpgrade.ts | ForcedUpgradeErrorStage | internal-only | pending | - |  |
| D0451 | B | export | apps/desktop | apps/desktop/src/renderer/lib/forcedUpgrade.ts | ForcedUpgradePhase | internal-only | pending | - |  |
| D0452 | B | export | apps/desktop | apps/desktop/src/renderer/lib/forcedUpgrade.ts | isForcedUpgradeRequired | test-only | pending | 1 | apps/desktop/tests/renderer/forced-upgrade.test.ts |
| D0453 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | HARDCODED_BINDINGS | internal-only | pending | - |  |
| D0454 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | HARDCODED_FIND_BINDINGS | internal-only | pending | - |  |
| D0455 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | isAltGrShapedBinding | test-only | pending | 1 | apps/desktop/tests/renderer/keymap.test.ts |
| D0456 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | normalizeEventKey | test-only | pending | 1 | apps/desktop/tests/renderer/keymap.test.ts |
| D0457 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | parseBinding | test-only | pending | 2 | apps/desktop/tests/main/shell/menu.test.ts<br>apps/desktop/tests/renderer/keymap.test.ts |
| D0458 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | ParsedBinding | internal-only | pending | - |  |
| D0459 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | RESERVED_BROWSER_BINDINGS | test-only | pending | 1 | apps/desktop/tests/renderer/keymap.test.ts |
| D0460 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | RESERVED_NATIVE_BINDINGS | test-only | pending | 1 | apps/desktop/tests/renderer/keymap.test.ts |
| D0461 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | serializeBinding | test-only | pending | 2 | apps/desktop/tests/main/shell/menu.test.ts<br>apps/desktop/tests/renderer/keymap.test.ts |
| D0462 | B | export | apps/desktop | apps/desktop/src/renderer/lib/keymap.ts | ShortcutKeyEvent | internal-only | pending | - |  |
| D0463 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | isLocalHtmlContextCurrent | test-only | pending | 1 | apps/desktop/tests/renderer/local-html-files.test.ts |
| D0464 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | LocalHtmlContext | test-only | pending | 1 | apps/desktop/tests/renderer/local-html-files.test.ts |
| D0465 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | LocalHtmlOpener | internal-only | pending | - |  |
| D0466 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | LocalHtmlOpenerOptions | internal-only | pending | - |  |
| D0467 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | LocalHtmlOpenResult | internal-only | pending | - |  |
| D0468 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | localHtmlPathTarget | test-only | pending | 1 | apps/desktop/tests/renderer/local-html-files.test.ts |
| D0469 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | LocalPagesCapability | internal-only | pending | - |  |
| D0470 | B | export | apps/desktop | apps/desktop/src/renderer/lib/localHtmlFiles.ts | openLocalHtmlFileUrl | test-only | pending | 1 | apps/desktop/tests/renderer/local-html-files.test.ts |
| D0471 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeBrowser.ts | NativeBrowserAutomationBridge | internal-only | pending | - |  |
| D0472 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeBrowser.ts | NativeBrowserBridge | internal-only | pending | - |  |
| D0473 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeOpenIn.ts | DirectoryOpenAppId | internal-only | pending | - |  |
| D0474 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeOpenIn.ts | OpenInAppOption | internal-only | pending | - |  |
| D0475 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeWorkspacePicker.ts | PickDirectoryResult | internal-only | pending | - |  |
| D0476 | B | export | apps/desktop | apps/desktop/src/renderer/lib/nativeWorkspacePicker.ts | pickWorkspaceDirectory | test-only | pending | 1 | apps/desktop/src/renderer/lib/nativeWorkspacePicker.test.ts |
| D0477 | B | export | apps/desktop | apps/desktop/src/renderer/lib/panelLauncher.ts | panelLauncherShortcutKeys | test-only | pending | 1 | apps/desktop/tests/renderer/panel-launcher.test.ts |
| D0478 | B | export | apps/desktop | apps/desktop/src/renderer/lib/panelTabContextMenu.ts | PanelTabContextItem | internal-only | pending | - |  |
| D0479 | B | export | apps/desktop | apps/desktop/src/renderer/lib/runtimeEnvironment.ts | RuntimeEnvironmentBridge | internal-only | pending | - |  |
| D0480 | B | export | apps/desktop | apps/desktop/src/renderer/lib/settingsTabs.ts | SETTINGS_TABS | test-only | pending | 1 | apps/desktop/tests/renderer/settings-tabs.test.ts |
| D0481 | B | export | apps/desktop | apps/desktop/src/renderer/lib/settingsTabs.ts | SettingsTabDef | internal-only | pending | - |  |
| D0482 | B | export | apps/desktop | apps/desktop/src/renderer/lib/sideChatFocus.ts | SideChatFocusArm | internal-only | pending | - |  |
| D0483 | B | export | apps/desktop | apps/desktop/src/renderer/lib/sideChatFocus.ts | SideChatFocusOptions | internal-only | pending | - |  |
| D0484 | B | export | apps/desktop | apps/desktop/src/renderer/lib/startupMilestones.ts | StartupMilestone | internal-only | pending | - |  |
| D0485 | B | export | apps/desktop | apps/desktop/src/renderer/lib/terminalCloseGuard.ts | ClosingTerminalTab | internal-only | pending | - |  |
| D0486 | B | export | apps/desktop | apps/desktop/src/renderer/lib/terminalTabDropTarget.ts | TerminalTabDropTarget | internal-only | pending | - |  |
| D0487 | B | export | apps/desktop | apps/desktop/src/renderer/screenshot/editor.ts | AnnotationSnapshot | internal-only | pending | - |  |
| D0488 | B | export | apps/desktop | apps/desktop/src/renderer/screenshot/loupe.ts | LOUPE_ZOOM | internal-only | pending | - |  |
| D0489 | B | export | apps/desktop | apps/desktop/src/renderer/screenshot/types.ts | ScreenshotOutputPayload | internal-only | pending | - |  |
| D0490 | B | export | apps/desktop | apps/desktop/src/renderer/screenshot/types.ts | ScreenshotOutputResult | internal-only | pending | - |  |
| D0491 | A | export | apps/desktop | apps/desktop/src/shared/action-ids.ts | ActionInvokedId | unreferenced | rg-own-only | - |  |
| D0492 | B | export | apps/desktop | apps/desktop/src/shared/action-ids.ts | APP_ACTION_IDS | internal-only | pending | - |  |
| D0493 | B | export | apps/desktop | apps/desktop/src/shared/browser-annotation-details.ts | BrowserAnnotationDetailLabelsSchema | internal-only | pending | - |  |
| D0494 | B | export | apps/desktop | apps/desktop/src/shared/browser-annotation.ts | BrowserAnnotationCaptureActionSchema | internal-only | pending | - |  |
| D0495 | B | export | apps/desktop | apps/desktop/src/shared/browser-annotation.ts | BrowserAnnotationPickOptionsSchema | internal-only | pending | - |  |
| D0496 | B | export | apps/desktop | apps/desktop/src/shared/browser-annotation.ts | BrowserAnnotationPickRequestSchema | internal-only | pending | - |  |
| D0497 | A | export | apps/desktop | apps/desktop/src/shared/browser-annotation.ts | isBrowserAnnotationCaptureAction | unreferenced | rg-own-only | - |  |
| D0498 | B | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BROWSER_DRAG_PATH_MAX_POINTS | internal-only | pending | - |  |
| D0499 | A | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserClickCandidate | unreferenced | rg-own-only | - |  |
| D0500 | B | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserElementBounds | internal-only | pending | - |  |
| D0501 | B | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserElementSnapshotItem | internal-only | pending | - |  |
| D0502 | A | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserElementsScope | unreferenced | rg-own-only | - |  |
| D0503 | A | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserLoadState | unreferenced | rg-own-only | - |  |
| D0504 | A | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserMouseButton | unreferenced | rg-own-only | - |  |
| D0505 | B | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | browserOperationParameters | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-automation-protocol.test.ts |
| D0506 | A | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserPoint | unreferenced | rg-own-only | - |  |
| D0507 | B | export | apps/desktop | apps/desktop/src/shared/browser-automation.ts | BrowserRunRequestOptions | internal-only | pending | - |  |
| D0508 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlConfigSchema | internal-only | pending | - |  |
| D0509 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlDialogLabelsSchema | internal-only | pending | - |  |
| D0510 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlDownloadAction | internal-only | pending | - |  |
| D0511 | A | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlLabels | unreferenced | rg-own-only | - |  |
| D0512 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlLabelsSchema | internal-only | pending | - |  |
| D0513 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlOwnershipSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0514 | B | export | apps/desktop | apps/desktop/src/shared/browser-control.ts | BrowserControlPresentationSchema | internal-only | pending | - |  |
| D0515 | B | export | apps/desktop | apps/desktop/src/shared/browser-data-records.ts | BrowserDownloadRecordSchema | internal-only | pending | - |  |
| D0516 | B | export | apps/desktop | apps/desktop/src/shared/browser-data-records.ts | BrowserDownloadResumeSchema | internal-only | pending | - |  |
| D0517 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserAgentDownloadLocationSchema | internal-only | pending | - |  |
| D0518 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDataSnapshotSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0519 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadActionSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0520 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadIdSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0521 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadItemSchema | internal-only | pending | - |  |
| D0522 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadItemsSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0523 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadsAccessSchema | internal-only | pending | - |  |
| D0524 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserDownloadsWatchSchema | test-only | pending | 1 | apps/desktop/tests/main/browser/browser-aot.test.ts |
| D0525 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserPreferencesPatchSchema | test-only | pending | 2 | apps/desktop/tests/main/browser/browser-aot.test.ts<br>apps/desktop/tests/main/browser/browser-user-agent.test.ts |
| D0526 | B | export | apps/desktop | apps/desktop/src/shared/browser-data.ts | BrowserPreferencesSchema | internal-only | pending | - |  |
| D0527 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceModeUpdateSchema | internal-only | pending | - |  |
| D0528 | A | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceOrientation | unreferenced | rg-own-only | - |  |
| D0529 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceOrientationSchema | internal-only | pending | - |  |
| D0530 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceProfileIdSchema | internal-only | pending | - |  |
| D0531 | A | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceScaleMode | unreferenced | rg-own-only | - |  |
| D0532 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceScaleModeSchema | internal-only | pending | - |  |
| D0533 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceUserAgentMetadata | internal-only | pending | - |  |
| D0534 | B | export | apps/desktop | apps/desktop/src/shared/browser-device.ts | BrowserDeviceViewRect | internal-only | pending | - |  |
| D0535 | B | export | apps/desktop | apps/desktop/src/shared/browser-dialogs.ts | BROWSER_PAGE_DIALOG_KINDS | internal-only | pending | - |  |
| D0536 | B | export | apps/desktop | apps/desktop/src/shared/browser-dialogs.ts | BrowserDialogRecordSchema | internal-only | pending | - |  |
| D0537 | B | export | apps/desktop | apps/desktop/src/shared/browser-dialogs.ts | BrowserPageDialogSchema | internal-only | pending | - |  |
| D0538 | B | export | apps/desktop | apps/desktop/src/shared/browser-download-status.ts | DownloadTimeUnit | internal-only | pending | - |  |
| D0539 | B | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | asBrowserOverlayAnchor | internal-only | pending | - |  |
| D0540 | B | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | asBrowserOverlayDialogConfig | internal-only | pending | - |  |
| D0541 | B | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | BrowserOverlayDialogConfig | internal-only | pending | - |  |
| D0542 | B | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | BrowserOverlayDialogRequestSchema | internal-only | pending | - |  |
| D0543 | A | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | BrowserOverlayDialogVariant | unreferenced | rg-own-only | - |  |
| D0544 | B | export | apps/desktop | apps/desktop/src/shared/browser-overlay.ts | BrowserOverlayMenuRequestSchema | internal-only | pending | - |  |
| D0545 | B | export | apps/desktop | apps/desktop/src/shared/browser-panel-state.ts | BrowserPanelSessionsSchema | internal-only | pending | - |  |
| D0546 | B | export | apps/desktop | apps/desktop/src/shared/browser-search.ts | BrowserAddressKind | internal-only | pending | - |  |
| D0547 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserPermissionRequestSchema | internal-only | pending | - |  |
| D0548 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSiteAutoplayUpdateSchema | internal-only | pending | - |  |
| D0549 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSiteInfoSchema | internal-only | pending | - |  |
| D0550 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSitePermissionSchema | internal-only | pending | - |  |
| D0551 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSitePermissionUpdateSchema | internal-only | pending | - |  |
| D0552 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSiteRecordSchema | internal-only | pending | - |  |
| D0553 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSiteSettingSchema | internal-only | pending | - |  |
| D0554 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSiteSoundUpdateSchema | internal-only | pending | - |  |
| D0555 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSystemPermissionStates | internal-only | pending | - |  |
| D0556 | B | export | apps/desktop | apps/desktop/src/shared/browser-sites.ts | BrowserSystemPermissionStatesSchema | internal-only | pending | - |  |
| D0557 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | browserClientHintHeaders | internal-only | pending | - |  |
| D0558 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserRequestHeadersInput | internal-only | pending | - |  |
| D0559 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentBrand | internal-only | pending | - |  |
| D0560 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentMetadata | internal-only | pending | - |  |
| D0561 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentPreset | internal-only | pending | - |  |
| D0562 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentPresetNameError | internal-only | pending | - |  |
| D0563 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentPresetNameSchema | internal-only | pending | - |  |
| D0564 | B | export | apps/desktop | apps/desktop/src/shared/browser-user-agent.ts | BrowserUserAgentSavedPresetSchema | internal-only | pending | - |  |
| D0565 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BROWSER_STATE_FAVICON_MAX | internal-only | pending | - |  |
| D0566 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserBoundsRequestSchema | internal-only | pending | - |  |
| D0567 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserCloneRequestSchema | internal-only | pending | - |  |
| D0568 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserFindRequestSchema | internal-only | pending | - |  |
| D0569 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserFocusEmulationRequestSchema | internal-only | pending | - |  |
| D0570 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserNavigateRequestSchema | internal-only | pending | - |  |
| D0571 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserOcclusionRequestSchema | internal-only | pending | - |  |
| D0572 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserStateEventSchema | internal-only | pending | - |  |
| D0573 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserStateSchema | internal-only | pending | - |  |
| D0574 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserTabCommandSchema | internal-only | pending | - |  |
| D0575 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserVisibilityRequestSchema | internal-only | pending | - |  |
| D0576 | B | export | apps/desktop | apps/desktop/src/shared/browser.ts | BrowserZoomRequestSchema | internal-only | pending | - |  |
| D0577 | B | export | apps/desktop | apps/desktop/src/shared/error-signature.ts | fnv1a | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/error-signature.test.ts |
| D0578 | B | export | apps/desktop | apps/desktop/src/shared/error-signature.ts | normalizeErrorMessage | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/error-signature.test.ts |
| D0579 | B | export | apps/desktop | apps/desktop/src/shared/error-signature.ts | topStackFrame | test-only | pending | 1 | apps/desktop/tests/main/diagnostics/error-signature.test.ts |
| D0580 | B | export | apps/desktop | apps/desktop/src/shared/quit-confirm.ts | UpdateRestartMessageCopy | internal-only | pending | - |  |
| D0581 | B | export | apps/desktop | apps/desktop/src/shared/terminal-activity.ts | TerminalProcessInfo | internal-only | pending | - |  |
| D0582 | B | export | apps/kimi-code | apps/kimi-code/src/cli/agent-selection.ts | resolveAgentProfileSelection | user-state | pending | 2 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D0583 | B | export | apps/kimi-code | apps/kimi-code/src/cli/build-info.ts | KimiBuildInfo | internal-only | pending | - |  |
| D0584 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | CodeShimHandler | internal-only | pending | - |  |
| D0585 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | ExecServerCommandHandler | internal-only | pending | - |  |
| D0586 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | MainCommandHandler | internal-only | pending | - |  |
| D0587 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | MigrateCommandHandler | internal-only | pending | - |  |
| D0588 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | PluginNodeRunnerHandler | internal-only | pending | - |  |
| D0589 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | UpdateDownloadHandler | internal-only | pending | - |  |
| D0590 | B | export | apps/kimi-code | apps/kimi-code/src/cli/commands.ts | UpgradeCommandHandler | internal-only | pending | - |  |
| D0591 | B | export | apps/kimi-code | apps/kimi-code/src/cli/goal-prompt.ts | GOAL_EXIT_CODES | test-only | pending | 1 | apps/kimi-code/test/cli/goal-prompt.test.ts |
| D0592 | B | export | apps/kimi-code | apps/kimi-code/src/cli/goal-prompt.ts | GoalSummary | internal-only | pending | - |  |
| D0593 | B | export | apps/kimi-code | apps/kimi-code/src/cli/headless-exit.ts | drainStdio | test-only | pending | 1 | apps/kimi-code/test/cli/headless-exit.test.ts |
| D0594 | B | export | apps/kimi-code | apps/kimi-code/src/cli/headless-exit.ts | ExitableProcess | internal-only | pending | - |  |
| D0595 | B | export | apps/kimi-code | apps/kimi-code/src/cli/headless-exit.ts | scheduleHeadlessForceExit | test-only | pending | 1 | apps/kimi-code/test/cli/headless-exit.test.ts |
| D0596 | B | export | apps/kimi-code | apps/kimi-code/src/cli/main.ts | handleMainCommand | test-only | pending | 1 | apps/kimi-code/test/cli/main.test.ts |
| D0597 | B | export | apps/kimi-code | apps/kimi-code/src/cli/main.ts | handleUpgradeCommand | test-only | pending | 1 | apps/kimi-code/test/cli/main.test.ts |
| D0598 | B | export | apps/kimi-code | apps/kimi-code/src/cli/main.ts | MainCommandOutcome | internal-only | pending | - |  |
| D0599 | B | export | apps/kimi-code | apps/kimi-code/src/cli/main.ts | WorkerInstallDescriptor | test-only | pending | 1 | apps/kimi-code/test/cli/main.test.ts |
| D0600 | B | export | apps/kimi-code | apps/kimi-code/src/cli/main.ts | workerInstallWarnings | test-only | pending | 1 | apps/kimi-code/test/cli/main.test.ts |
| D0601 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | createMsys2PromptDeps | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0602 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | detectMsys2Bash | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0603 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | hasPrompted | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0604 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | installMsys2 | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0605 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | InstallMsys2Result | internal-only | pending | - |  |
| D0606 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | markPrompted | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0607 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | MSYS2_BASH_CANDIDATES | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0608 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | MSYS2_PROMPT_MARKER | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0609 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | Msys2PromptDeps | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0610 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | promptMarkerPath | test-only | pending | 1 | apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0611 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | setUserShellPath | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0612 | B | export | apps/kimi-code | apps/kimi-code/src/cli/msys2-prompt.ts | shouldPromptMsys2 | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/cli/msys2-prompt.test.ts |
| D0613 | B | export | apps/kimi-code | apps/kimi-code/src/cli/options.ts | OUTPUT_FORMAT_ENV | test-only | pending | 1 | apps/kimi-code/test/cli/options.test.ts |
| D0614 | B | export | apps/kimi-code | apps/kimi-code/src/cli/options.ts | UIMode | internal-only | pending | - |  |
| D0615 | B | export | apps/kimi-code | apps/kimi-code/src/cli/options.ts | ValidatedOptions | internal-only | pending | - |  |
| D0616 | B | export | apps/kimi-code | apps/kimi-code/src/cli/plugin-node-runner.ts | PluginNodeRunnerProbe | internal-only | pending | - |  |
| D0617 | B | export | apps/kimi-code | apps/kimi-code/src/cli/run-prompt.ts | PromptClock | internal-only | pending | - |  |
| D0618 | B | export | apps/kimi-code | apps/kimi-code/src/cli/run-prompt.ts | PromptProcess | internal-only | pending | - |  |
| D0619 | B | export | apps/kimi-code | apps/kimi-code/src/cli/run-prompt.ts | signalExitCode | test-only | pending | 1 | apps/kimi-code/test/cli/run-prompt.test.ts |
| D0620 | B | export | apps/kimi-code | apps/kimi-code/src/cli/run-shell.ts | RunShellChildProcess | test-only | pending | 1 | apps/kimi-code/test/cli/run-shell.test.ts |
| D0621 | B | export | apps/kimi-code | apps/kimi-code/src/cli/startup-error.ts | StartupErrorFormatOptions | internal-only | pending | - |  |
| D0622 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/app.ts | AppCommandDeps | internal-only | pending | - |  |
| D0623 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/confirm.ts | ConfirmPromptIo | internal-only | pending | - |  |
| D0624 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/doctor.ts | DoctorDeps | test-only | pending | 1 | apps/kimi-code/test/cli/doctor.test.ts |
| D0625 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/doctor.ts | DoctorOptions | internal-only | pending | - |  |
| D0626 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/export.ts | ExportDeps | test-only | pending | 2 | apps/kimi-code/test/cli/confirm.test.ts<br>apps/kimi-code/test/cli/export.test.ts |
| D0627 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/export.ts | ExportOptions | internal-only | pending | - |  |
| D0628 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/export.ts | PreviousSessionSummary | internal-only | pending | - |  |
| D0629 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/fork.ts | ForkDeps | internal-only | pending | - |  |
| D0630 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/fork.ts | ForkedSessionResult | internal-only | pending | - |  |
| D0631 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/fork.ts | ForkOptions | internal-only | pending | - |  |
| D0632 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/install-desktop.ts | InstallDesktopDeps | internal-only | pending | - |  |
| D0633 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/login-flow.ts | runAntigravitySyncFlow | internal-only | pending | - |  |
| D0634 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/login-flow.ts | runGoogleLoginFlow | internal-only | pending | - |  |
| D0635 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/session.ts | handleSessionList | test-only | pending | 1 | apps/kimi-code/test/cli/session.test.ts |
| D0636 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/session.ts | SessionListDeps | test-only | pending | 1 | apps/kimi-code/test/cli/session.test.ts |
| D0637 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/session.ts | SessionListOptions | internal-only | pending | - |  |
| D0638 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/shells.ts | ShellsDeps | internal-only | pending | - |  |
| D0639 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/shells.ts | ShellsDownloadOptions | internal-only | pending | - |  |
| D0640 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/shells.ts | ShellsProvisionOptions | internal-only | pending | - |  |
| D0641 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/shells.ts | ShellsStatusOptions | internal-only | pending | - |  |
| D0642 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/client.ts | isLoopbackOrigin | internal-only | pending | - |  |
| D0643 | A | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/client.ts | newestServer | unreferenced | rg-own-only | - |  |
| D0644 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/client.ts | SuperAgentSetupProblem | internal-only | pending | - |  |
| D0645 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/command.ts | applySuperAgentServerEnv | test-only | pending | 1 | apps/kimi-code/test/cli/superagent.test.ts |
| D0646 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/command.ts | LogsOptions | internal-only | pending | - |  |
| D0647 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/command.ts | StartOptions | internal-only | pending | - |  |
| D0648 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/command.ts | StopOptions | internal-only | pending | - |  |
| D0649 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | clearDaemonRecord | internal-only | pending | - |  |
| D0650 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | daemonLockPath | internal-only | pending | - |  |
| D0651 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | daemonLogPath | internal-only | pending | - |  |
| D0652 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | daemonPidPath | internal-only | pending | - |  |
| D0653 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | DaemonStartTimeoutError | test-only | pending | 1 | apps/kimi-code/test/cli/superagent.test.ts |
| D0654 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | daemonWebArgs | test-only | pending | 1 | apps/kimi-code/test/cli/superagent.test.ts |
| D0655 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | openSuperAgentDaemonLog | test-only | pending | 1 | apps/kimi-code/test/cli/daemon-log-cap.test.ts |
| D0656 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | readDaemonRecord | internal-only | pending | - |  |
| D0657 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | readLogTail | test-only | pending | 1 | apps/kimi-code/test/cli/superagent.test.ts |
| D0658 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | spawnSuperAgentDaemon | internal-only | pending | - |  |
| D0659 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | SUPERAGENT_LOG_MAX_BYTES | internal-only | pending | - |  |
| D0660 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | superAgentDaemonDir | internal-only | pending | - |  |
| D0661 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | WaitForSuperAgentInput | internal-only | pending | - |  |
| D0662 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/daemon.ts | writeDaemonRecord | internal-only | pending | - |  |
| D0663 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | dispatchSuperAgentHostMethod | internal-only | pending | - |  |
| D0664 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | errorFor | internal-only | pending | - |  |
| D0665 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | feishuConnectConfig | internal-only | pending | - |  |
| D0666 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | intakeFeishuEvent | test-only | pending | 1 | apps/kimi-code/test/cli/superagent-host.test.ts |
| D0667 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | openSuperAgentHostSession | internal-only | pending | - |  |
| D0668 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | responseFor | internal-only | pending | - |  |
| D0669 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | serveSuperAgentHost | internal-only | pending | - |  |
| D0670 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | SUPERAGENT_HOST_SHUTDOWN | internal-only | pending | - |  |
| D0671 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | SuperAgentHostIO | internal-only | pending | - |  |
| D0672 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | SuperAgentHostRequest | internal-only | pending | - |  |
| D0673 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | SuperAgentHostResponse | internal-only | pending | - |  |
| D0674 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/superagent/host.ts | SuperAgentHostSession | internal-only | pending | - |  |
| D0675 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/update-download.ts | createDownloadProgress | test-only | pending | 1 | apps/kimi-code/test/cli/update-download.test.ts |
| D0676 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/update-download.ts | UpdateDownloadDeps | internal-only | pending | - |  |
| D0677 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/upgrade.ts | UpgradeDeps | internal-only | pending | - |  |
| D0678 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/vis.ts | handleVis | test-only | pending | 1 | apps/kimi-code/test/cli/vis.test.ts |
| D0679 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/vis.ts | parsePortOption | test-only | pending | 1 | apps/kimi-code/test/cli/vis.test.ts |
| D0680 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/vis.ts | StartVisServerArgs | internal-only | pending | - |  |
| D0681 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/vis.ts | VisDeps | test-only | pending | 1 | apps/kimi-code/test/cli/vis.test.ts |
| D0682 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/vis.ts | VisOptions | internal-only | pending | - |  |
| D0683 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/access-urls.ts | AccessUrlLine | internal-only | pending | - |  |
| D0684 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | daemonSocketPath | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0685 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | enforceLogSizeCap | test-only | pending | 1 | apps/kimi-code/test/cli/daemon-log-cap.test.ts |
| D0686 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | EnsureDaemonDeps | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0687 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | LOG_CAP_POLL_MS | internal-only | pending | - |  |
| D0688 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | rotateDaemonLog | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0689 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/ensure-daemon.ts | watchLogSize | test-only | pending | 1 | apps/kimi-code/test/cli/daemon-log-cap.test.ts |
| D0690 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | confirmServerViaApi | internal-only | pending | - |  |
| D0691 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | deprecatedKillNotice | user-state | pending | 2 | apps/kimi-code/src/i18n/locales/en.ts<br>apps/kimi-code/src/i18n/locales/zh.ts |
| D0692 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | handleLegacyKillCommand | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0693 | A | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | LEGACY_SERVER_MAX_VERSION | unreferenced | rg-own-only | - |  |
| D0694 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | LegacyKillDeps | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0695 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | legacyLockPath | internal-only | pending | - |  |
| D0696 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | LegacyServerLock | internal-only | pending | - |  |
| D0697 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | readLegacyLock | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0698 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/legacy-kill.ts | requestShutdownViaApi | internal-only | pending | - |  |
| D0699 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/networks.ts | filterDisplayAddresses | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0700 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/remote-control.ts | RemoteControlOutputOptions | internal-only | pending | - |  |
| D0701 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | buildWebUrl | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0702 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | ForegroundControls | internal-only | pending | - |  |
| D0703 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | ForegroundIO | test-only | pending | 1 | apps/kimi-code/test/cli/web/web-shutdown.test.ts |
| D0704 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | ForegroundProcess | internal-only | pending | - |  |
| D0705 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | formatJsonBootLine | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0706 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | reportStartupFailure | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0707 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | resolveServerWebAssetsDir | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0708 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | runShutdownSteps | test-only | pending | 1 | apps/kimi-code/test/cli/web/web-shutdown.test.ts |
| D0709 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | serverWebAssetsDir | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0710 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | shutdownExitCode | test-only | pending | 1 | apps/kimi-code/test/cli/web/web-shutdown.test.ts |
| D0711 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | ShutdownStep | internal-only | pending | - |  |
| D0712 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | StartForegroundHooks | internal-only | pending | - |  |
| D0713 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/run.ts | WebCommandDeps | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0714 | A | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | DEFAULT_SERVER_ORIGIN | unreferenced | rg-own-only | - |  |
| D0715 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | LOCAL_SERVER_HOST | internal-only | pending | - |  |
| D0716 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | parseAllowedHostArgs | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0717 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | parseLogLevel | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0718 | B | export | apps/kimi-code | apps/kimi-code/src/cli/sub/web/shared.ts | resolveServerToken | test-only | pending | 1 | apps/kimi-code/test/cli/web/web.test.ts |
| D0719 | B | export | apps/kimi-code | apps/kimi-code/src/cli/telemetry.ts | InitializeCliTelemetryOptions | internal-only | pending | - |  |
| D0720 | B | export | apps/kimi-code | apps/kimi-code/src/cli/telemetry.ts | InitializeServerTelemetryOptions | internal-only | pending | - |  |
| D0721 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/cdn.ts | fetchLatestFromCdn | test-only | pending | 1 | apps/kimi-code/test/cli/update/cdn.test.ts |
| D0722 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/cdn.ts | FetchLatestResult | internal-only | pending | - |  |
| D0723 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/cdn.ts | fetchLatestVersionFromCdn | test-only | pending | 1 | apps/kimi-code/test/cli/update/cdn.test.ts |
| D0724 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/forced-prompt.ts | ForcedUpgradePromptAction | internal-only | pending | - |  |
| D0725 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/forced-prompt.ts | ForcedUpgradePromptOptions | internal-only | pending | - |  |
| D0726 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/forced-prompt.ts | remainingSkipSeconds | test-only | pending | 1 | apps/kimi-code/test/cli/update/prompt.test.ts |
| D0727 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/forced.ts | ForcedUpgradePreflightResult | internal-only | pending | - |  |
| D0728 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/forced.ts | RunForcedUpgradePreflightOptions | internal-only | pending | - |  |
| D0729 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/install-lock.ts | UpdateInstallLockRequest | internal-only | pending | - |  |
| D0730 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-manifest.ts | nativeManifestUrl | test-only | pending | 2 | apps/kimi-code/test/cli/update/native-manifest.test.ts<br>apps/kimi-code/test/cli/update/native-stage.test.ts |
| D0731 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-manifest.ts | NativePlatformEntry | internal-only | pending | - |  |
| D0732 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-manifest.ts | NativeReleaseManifest | internal-only | pending | - |  |
| D0733 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-manifest.ts | NativeReleaseManifestSchema | internal-only | pending | - |  |
| D0734 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-stage.ts | StageNativeUpdateOptions | internal-only | pending | - |  |
| D0735 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-stage.ts | StageNativeUpdateResult | internal-only | pending | - |  |
| D0736 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-stage.ts | StageNativeUpdateStatus | internal-only | pending | - |  |
| D0737 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-swap.ts | NativeSwapDeps | test-only | pending | 1 | apps/kimi-code/test/cli/update/native-swap.test.ts |
| D0738 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-swap.ts | SpawnedChild | internal-only | pending | - |  |
| D0739 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/native-swap.ts | SwapMutexHandle | internal-only | pending | - |  |
| D0740 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/preflight.ts | decideUpdateAction | internal-only | pending | - |  |
| D0741 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/preflight.ts | RunUpdatePreflightOptions | internal-only | pending | - |  |
| D0742 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/preflight.ts | spawnForSource | internal-only | pending | - |  |
| D0743 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/prompt.ts | createInstallPromptChoices | test-only | pending | 1 | apps/kimi-code/test/cli/update/prompt.test.ts |
| D0744 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/prompt.ts | getDefaultInstallPromptSelection | test-only | pending | 1 | apps/kimi-code/test/cli/update/prompt.test.ts |
| D0745 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/prompt.ts | InstallPromptChoice | internal-only | pending | - |  |
| D0746 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/prompt.ts | moveInstallPromptSelection | test-only | pending | 1 | apps/kimi-code/test/cli/update/prompt.test.ts |
| D0747 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/refresh.ts | RefreshUpdateCacheDeps | internal-only | pending | - |  |
| D0748 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/refresh.ts | RefreshUpdateCacheOptions | internal-only | pending | - |  |
| D0749 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/rollout.ts | isRolloutEligible | test-only | pending | 1 | apps/kimi-code/test/cli/update/rollout.test.ts |
| D0750 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/rollout.ts | PassiveUpdateReason | internal-only | pending | - |  |
| D0751 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/rollout.ts | rolloutDelaySeconds | test-only | pending | 1 | apps/kimi-code/test/cli/update/rollout.test.ts |
| D0752 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/select.ts | UPDATE_CHANNEL_ENV | internal-only | pending | - |  |
| D0753 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/source.ts | BunRuntimeView | test-only | pending | 1 | apps/kimi-code/test/cli/update/source.test.ts |
| D0754 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/source.ts | classifyByPathHeuristic | test-only | pending | 1 | apps/kimi-code/test/cli/update/source.test.ts |
| D0755 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/source.ts | classifyInstallSource | test-only | pending | 1 | apps/kimi-code/test/cli/update/source.test.ts |
| D0756 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/source.ts | DetectInstallSourceDeps | test-only | pending | 1 | apps/kimi-code/test/cli/update/source.test.ts |
| D0757 | B | export | apps/kimi-code | apps/kimi-code/src/cli/update/source.ts | NativeInstallDetection | test-only | pending | 1 | apps/kimi-code/test/cli/update-download.test.ts |
| D0758 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | applyPrintBackgroundPolicy | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0759 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | createPrintTurnEndings | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0760 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | formatTrustGatedMcpWarning | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0761 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | listTrustGatedMcpServers | internal-only | pending | - |  |
| D0762 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | PrintBackgroundPolicyInput | internal-only | pending | - |  |
| D0763 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | PrintSteeredTurnFailedError | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0764 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | PrintTurnEnding | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0765 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/run-v2-print.ts | PrintTurnEndings | test-only | pending | 1 | apps/kimi-code/test/cli/run-v2-print.test.ts |
| D0766 | B | export | apps/kimi-code | apps/kimi-code/src/cli/v2/snapshot.ts | SnapshotCommandDeps | test-only | pending | 1 | apps/kimi-code/test/cli/snapshot.test.ts |
| D0767 | B | export | apps/kimi-code | apps/kimi-code/src/cli/worktree.ts | LaunchWorktreeRequest | internal-only | pending | - |  |
| D0768 | B | export | apps/kimi-code | apps/kimi-code/src/cli/worktree.ts | PreparedLaunchWorktree | internal-only | pending | - |  |
| D0769 | B | export | apps/kimi-code | apps/kimi-code/src/cli/worktree.ts | WorktreeLaunchClient | internal-only | pending | - |  |
| D0770 | A | export | apps/kimi-code | apps/kimi-code/src/constant/app.ts | KIMI_CODE_LOG_DIR_NAME | unreferenced | rg-own-only | - |  |
| D0771 | B | export | apps/kimi-code | apps/kimi-code/src/constant/app.ts | TUI_HOST_UI_CAPABILITIES | user-state | pending | 1 | apps/kimi-code/src/cli/run-shell.ts |
| D0772 | B | export | apps/kimi-code | apps/kimi-code/src/constant/region-urls.ts | kimiCodeInstallPs1Url | internal-only | pending | - |  |
| D0773 | B | export | apps/kimi-code | apps/kimi-code/src/constant/region-urls.ts | kimiCodeInstallShUrl | internal-only | pending | - |  |
| D0774 | B | export | apps/kimi-code | apps/kimi-code/src/i18n/index.ts | CreateI18nOptions | internal-only | pending | - |  |
| D0775 | B | export | apps/kimi-code | apps/kimi-code/src/i18n/index.ts | translateBatch | test-only | pending | 1 | apps/kimi-code/test/i18n/module-level-guard.test.ts |
| D0776 | B | export | apps/kimi-code | apps/kimi-code/src/i18n/locales/types.ts | LocaleMessages | user-state | pending | 1 | apps/kimi-code/src/i18n/locales/zh.ts |
| D0777 | B | export | apps/kimi-code | apps/kimi-code/src/native/asset-utils.ts | readFileSha256 | internal-only | pending | - |  |
| D0778 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | CleanupOptions | internal-only | pending | - |  |
| D0779 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | CleanupResult | internal-only | pending | - |  |
| D0780 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | cleanupStaleNativeCache | test-only | pending | 1 | apps/kimi-code/test/native/cache-gc.test.ts |
| D0781 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | getNativeAssetCacheRoot | internal-only | pending | - |  |
| D0782 | A | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | nativeAssetCacheExists | unreferenced | rg-own-only | - |  |
| D0783 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | NativeAssetFile | internal-only | pending | - |  |
| D0784 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | NativeAssetManifest | test-only | pending | 1 | apps/kimi-code/test/native/native-assets.test.ts |
| D0785 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | NativeAssetPackage | internal-only | pending | - |  |
| D0786 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | NativeRuntimeAssetFile | internal-only | pending | - |  |
| D0787 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-assets.ts | validateNativeAssetManifest | test-only | pending | 1 | apps/kimi-code/test/native/native-assets.test.ts |
| D0788 | B | export | apps/kimi-code | apps/kimi-code/src/native/native-require.ts | createNativePackageRequire | internal-only | pending | - |  |
| D0789 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | getEmbeddedWebAssetManifest | internal-only | pending | - |  |
| D0790 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | getWebAssetCacheRoot | test-only | pending | 1 | apps/kimi-code/test/native/web-assets.test.ts |
| D0791 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | WebAssetFile | internal-only | pending | - |  |
| D0792 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | WebAssetManifest | test-only | pending | 1 | apps/kimi-code/test/native/web-assets.test.ts |
| D0793 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | WebAssetOptions | internal-only | pending | - |  |
| D0794 | B | export | apps/kimi-code | apps/kimi-code/src/native/web-assets.ts | WebAssetSource | test-only | pending | 1 | apps/kimi-code/test/native/web-assets.test.ts |
| D0795 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/audience.ts | BannerUserInfoFetcher | test-only | pending | 1 | apps/kimi-code/test/tui/banner/audience.test.ts |
| D0796 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/audience.ts | resolveBannerAudienceContext | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/banner/audience.test.ts |
| D0797 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/audience.ts | ResolveBannerAudienceOptions | internal-only | pending | - |  |
| D0798 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-config.ts | BannerConfig | internal-only | pending | - |  |
| D0799 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-config.ts | BannerConfigFetchOptions | internal-only | pending | - |  |
| D0800 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | BannerProvider | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/kimi-tui-startup.test.ts |
| D0801 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | BannerProviderLoadOptions | internal-only | pending | - |  |
| D0802 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | currentBannerSystem | internal-only | pending | - |  |
| D0803 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | DEFAULT_COOLDOWN_TTL_HOURS | internal-only | pending | - |  |
| D0804 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | selectBannerState | test-only | pending | 1 | apps/kimi-code/test/tui/banner/banner-provider.test.ts |
| D0805 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | SelectBannerStateArgs | internal-only | pending | - |  |
| D0806 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | selectDisplayableBanner | test-only | pending | 1 | apps/kimi-code/test/tui/banner/banner-provider.test.ts |
| D0807 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | SelectDisplayableBannerArgs | internal-only | pending | - |  |
| D0808 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/banner-provider.ts | shouldDisplayBanner | test-only | pending | 1 | apps/kimi-code/test/tui/banner/banner-provider.test.ts |
| D0809 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/state.ts | BannerDisplayRecord | internal-only | pending | - |  |
| D0810 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/state.ts | emptyBannerDisplayState | test-only | pending | 1 | apps/kimi-code/test/tui/banner/state.test.ts |
| D0811 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/state.ts | readBannerDisplayState | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/banner/state.test.ts |
| D0812 | B | export | apps/kimi-code | apps/kimi-code/src/tui/banner/state.ts | writeBannerDisplayState | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/banner/state.test.ts |
| D0813 | B | export | apps/kimi-code | apps/kimi-code/src/tui/commands/index.ts | promptFeedbackInput | user-state | pending | 4 | apps/kimi-code/src/tui/commands/info.ts<br>apps/kimi-code/src/tui/commands/prompts.ts |
| D0814 | B | export | apps/kimi-code | apps/kimi-code/src/tui/commands/index.ts | promptModelSelectionForCatalog | user-state | pending | 1 | apps/kimi-code/src/tui/commands/prompts.ts |
| D0815 | B | export | apps/kimi-code | apps/kimi-code/src/tui/commands/index.ts | runModelSelector | user-state | pending | 3 | apps/kimi-code/src/tui/commands/prompts.ts<br>apps/kimi-code/test/tui/kimi-tui-message-flow-helpers.ts |
| D0816 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/banner.ts | BannerComponent | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/chrome/banner.test.ts |
| D0817 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/device-code-box.ts | DeviceCodeBoxComponent | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/chrome/device-code-box.test.ts |
| D0818 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/device-code-box.ts | DeviceCodeBoxParams | internal-only | pending | - |  |
| D0819 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/dock-section.ts | createInteractiveChildView | internal-only | pending | - |  |
| D0820 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/dock-section.ts | mouseTarget | user-state | pending | 1 | apps/kimi-code/src/tui/components/panes/btw-panel.ts |
| D0821 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/dock-section.ts | OverflowScrollView | user-state | pending | 2 | apps/kimi-code/src/tui/components/panes/btw-panel.ts<br>apps/kimi-code/test/tui/components/chrome/dock-section.test.ts |
| D0822 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/dock-section.ts | OverflowScrollViewOptions | internal-only | pending | - |  |
| D0823 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/footer.ts | FooterGitBinding | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D0824 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/footer.ts | formatFooterGitBadge | test-only | pending | 1 | apps/kimi-code/test/tui/components/panels/footer-context.test.ts |
| D0825 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/footer.ts | ToolOutputExpandHint | internal-only | pending | - |  |
| D0826 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/notify-panel.ts | NotifyChannelView | internal-only | pending | - |  |
| D0827 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/notify-panel.ts | TerminalRowsProvider | internal-only | pending | - |  |
| D0828 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/panel-frame.ts | PanelFrameOptions | internal-only | pending | - |  |
| D0829 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/panel-frame.ts | PanelPaint | internal-only | pending | - |  |
| D0830 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/prompt-optimizer-activity-line.ts | HelperActivityCopy | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/draft-review-activity.ts<br>apps/kimi-code/src/tui/controllers/helper-activity.ts |
| D0831 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/prompt-optimizer-activity-line.ts | HelperActivityLine | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/helper-activity.ts |
| D0832 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/prompt-optimizer-activity-line.ts | HelperActivityPhase | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/helper-activity.ts |
| D0833 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/budget.ts | STATUS_SURFACE_MIN_REGION_ROWS | test-only | pending | 1 | apps/kimi-code/test/tui/components/panels/status-surface-budget.test.ts |
| D0834 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/budget.ts | SurfaceBudget | internal-only | pending | - |  |
| D0835 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/index.ts | StatusSurfaceOptions | internal-only | pending | - |  |
| D0836 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | COLUMN_GAP | internal-only | pending | - |  |
| D0837 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | MIN_COLUMN_WIDTH | internal-only | pending | - |  |
| D0838 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | MIN_SPLIT_WIDTH | test-only | pending | 1 | apps/kimi-code/test/tui/components/panels/status-surface-layout.test.ts |
| D0839 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | splitColumns | test-only | pending | 1 | apps/kimi-code/test/tui/components/panels/status-surface-layout.test.ts |
| D0840 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | SURFACE_FRAME_ROWS | internal-only | pending | - |  |
| D0841 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | SURFACE_INSET | test-only | pending | 2 | apps/kimi-code/test/tui/components/panels/status-surface-approval.test.ts<br>apps/kimi-code/test/tui/components/panels/status-surface-layout.test.ts |
| D0842 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/layout.ts | SURFACE_SIDE_PADDING | test-only | pending | 3 | apps/kimi-code/test/tui/components/panels/status-surface-approval.test.ts<br>apps/kimi-code/test/tui/components/panels/status-surface-layout.test.ts |
| D0843 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/status-surface/regions/superagent-region.ts | SuperAgentRegionStatus | internal-only | pending | - |  |
| D0844 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/chrome/working-tips.ts | currentWorkingTip | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/streaming-ui.ts<br>apps/kimi-code/test/tui/working-tips.test.ts |
| D0845 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/agent-activity-viewer.ts | AgentActivityViewerProps | internal-only | pending | - |  |
| D0846 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/api-key-input-dialog.ts | ApiKeyInputDialogComponent | user-state | pending | 2 | apps/kimi-code/src/tui/commands/prompts.ts<br>apps/kimi-code/test/tui/components/dialogs/api-key-input-dialog.test.ts |
| D0847 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/api-key-input-dialog.ts | ApiKeyInputResult | user-state | pending | 1 | apps/kimi-code/src/tui/commands/prompts.ts |
| D0848 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/approval-panel.ts | ApprovalPanelOptions | internal-only | pending | - |  |
| D0849 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/approval-preview.ts | ApprovalPreviewViewerProps | internal-only | pending | - |  |
| D0850 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/background-tasks-mini.ts | BackgroundTasksMiniProps | internal-only | pending | - |  |
| D0851 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/cache-hint-dialog.ts | CacheHintDialogOptions | internal-only | pending | - |  |
| D0852 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/choice-picker.ts | ChoicePickerOptions | internal-only | pending | - |  |
| D0853 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/choice-picker.ts | ChoicePreview | internal-only | pending | - |  |
| D0854 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/choice-picker.ts | PreviewChoicePickerOptions | internal-only | pending | - |  |
| D0855 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/coding-plan-config.ts | CodingPlanConfigComponent | test-only | pending | 1 | apps/kimi-code/test/tui/components/dialogs/coding-plan-config.test.ts |
| D0856 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/coding-plan-config.ts | CodingPlanConfigOptions | internal-only | pending | - |  |
| D0857 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/editor-selector.ts | EditorSelectorOptions | internal-only | pending | - |  |
| D0858 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/effort-selector.ts | EffortSelectorOptions | internal-only | pending | - |  |
| D0859 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/experiments-selector.ts | ExperimentsSelectorOptions | internal-only | pending | - |  |
| D0860 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/feedback-input-dialog.ts | FeedbackInputDialogComponent | user-state | pending | 2 | apps/kimi-code/src/tui/commands/prompts.ts<br>apps/kimi-code/test/tui/components/dialogs/feedback-input-dialog.test.ts |
| D0861 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/feedback-input-dialog.ts | FeedbackInputDialogResult | user-state | pending | 2 | apps/kimi-code/src/tui/commands/prompts.ts<br>apps/kimi-code/test/tui/components/dialogs/feedback-input-dialog.test.ts |
| D0862 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/follow-up-behavior-selector.ts | FollowUpBehaviorSelectorOptions | internal-only | pending | - |  |
| D0863 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/framed-scroll-viewer.ts | ActionHintState | internal-only | pending | - |  |
| D0864 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/framed-scroll-viewer.ts | formatActionHint | internal-only | pending | - |  |
| D0865 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/framed-scroll-viewer.ts | FramedScrollViewerOptions | internal-only | pending | - |  |
| D0866 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/goal-queue-manager.ts | GoalQueueEditDialogOptions | internal-only | pending | - |  |
| D0867 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/goal-queue-manager.ts | GoalQueueManagerOptions | internal-only | pending | - |  |
| D0868 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/goal-start-permission-prompt.ts | goalManualOptions | internal-only | pending | - |  |
| D0869 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/goal-start-permission-prompt.ts | GoalStartPermissionPromptOptions | internal-only | pending | - |  |
| D0870 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/goal-start-permission-prompt.ts | goalYoloOptions | internal-only | pending | - |  |
| D0871 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/hello-world-start-permission-prompt.ts | HelloWorldStartPermissionPromptOptions | internal-only | pending | - |  |
| D0872 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/help-panel.ts | HelpPanelCommand | internal-only | pending | - |  |
| D0873 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/help-panel.ts | HelpPanelOptions | internal-only | pending | - |  |
| D0874 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/help-panel.ts | KeyboardShortcut | internal-only | pending | - |  |
| D0875 | A | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/hover-row.ts | paintHoverRow | unreferenced | rg-own-only | - |  |
| D0876 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/locale-selector.ts | LocaleSelectorOptions | internal-only | pending | - |  |
| D0877 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/mermaid-preference-selector.ts | MermaidPreferenceSelectorOptions | internal-only | pending | - |  |
| D0878 | A | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/model-selector.ts | createModelChoiceOptions | unreferenced | rg-own-only | - |  |
| D0879 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/model-switch-confirm-dialog.ts | ModelSwitchConfirmDialogOptions | internal-only | pending | - |  |
| D0880 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/msys2-prompt.ts | Msys2PromptChoice | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D0881 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/msys2-prompt.ts | Msys2PromptComponent | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D0882 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/msys2-prompt.ts | Msys2PromptOptions | internal-only | pending | - |  |
| D0883 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/permission-selector.ts | PermissionSelectorOptions | internal-only | pending | - |  |
| D0884 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/platform-selector.ts | PlatformSelectorComponent | user-state | pending | 1 | apps/kimi-code/src/tui/commands/prompts.ts |
| D0885 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/platform-selector.ts | PlatformSelectorOptions | internal-only | pending | - |  |
| D0886 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/plugins-selector.ts | PluginInstallTrustConfirmOptions | internal-only | pending | - |  |
| D0887 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/plugins-selector.ts | PluginMcpSelectorOptions | internal-only | pending | - |  |
| D0888 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/plugins-selector.ts | PluginRemoveConfirmOptions | internal-only | pending | - |  |
| D0889 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/plugins-selector.ts | PluginsPanelOptions | internal-only | pending | - |  |
| D0890 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/prompt-optimize-panel.ts | hangIndentFor | internal-only | pending | - |  |
| D0891 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/prompt-optimize-panel.ts | PromptOptimizePanelOptions | internal-only | pending | - |  |
| D0892 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/prompt-optimize-panel.ts | wrapRenderedRow | internal-only | pending | - |  |
| D0893 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/prompt-optimizer-settings.ts | PromptOptimizerSettingsOptions | internal-only | pending | - |  |
| D0894 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/provider-form-dialog.ts | ProviderFormDialogResult | test-only | pending | 1 | apps/kimi-code/test/tui/components/dialogs/provider-form-dialog.test.ts |
| D0895 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/provider-form-dialog.ts | ProviderFormInitial | test-only | pending | 1 | apps/kimi-code/test/tui/components/dialogs/provider-form-dialog.test.ts |
| D0896 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/question-dialog.ts | QuestionDialogOptions | internal-only | pending | - |  |
| D0897 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/settings-selector.ts | CopyOnSelectSelectorOptions | internal-only | pending | - |  |
| D0898 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/settings-selector.ts | ScrollSpeedSelectorOptions | internal-only | pending | - |  |
| D0899 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/settings-selector.ts | SettingsSelectorOptions | internal-only | pending | - |  |
| D0900 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/settings-selector.ts | TranscriptSettingSelectorOptions | internal-only | pending | - |  |
| D0901 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/settings-selector.ts | WHEEL_SCROLL_PRESETS | internal-only | pending | - |  |
| D0902 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/start-permission-prompt.ts | StartPermissionChoice | internal-only | pending | - |  |
| D0903 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/start-permission-prompt.ts | StartPermissionPromptOptions | internal-only | pending | - |  |
| D0904 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-attention-dialog.ts | SuperAgentAttentionDialogComponent | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/dialogs/superagent-attention-dialog.test.ts |
| D0905 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-attention-dialog.ts | SuperAgentAttentionDialogProps | internal-only | pending | - |  |
| D0906 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-panel.ts | SuperAgentAdmissionCellName | internal-only | pending | - |  |
| D0907 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-panel.ts | SuperAgentPolicyActorRow | internal-only | pending | - |  |
| D0908 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-panel.ts | SuperAgentPolicyAdmissionRow | internal-only | pending | - |  |
| D0909 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-panel.ts | SuperAgentPolicyRuleRow | internal-only | pending | - |  |
| D0910 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/superagent-panel.ts | SuperAgentSetupProblemRow | internal-only | pending | - |  |
| D0911 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/survey-preference-selector.ts | SurveyPreferenceSelectorOptions | internal-only | pending | - |  |
| D0912 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/swarm-start-permission-prompt.ts | SwarmStartPermissionPromptOptions | internal-only | pending | - |  |
| D0913 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/tabbed-model-selector.ts | TabbedModelSelectorOptions | internal-only | pending | - |  |
| D0914 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/task-output-viewer.ts | STATUS_LABEL | internal-only | pending | - |  |
| D0915 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/task-output-viewer.ts | TaskOutputViewerProps | internal-only | pending | - |  |
| D0916 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/theme-selector.ts | ThemeSelectorOptions | internal-only | pending | - |  |
| D0917 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/trust-prompt.ts | TrustPromptChoice | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/dialogs/trust-prompt.test.ts |
| D0918 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/trust-prompt.ts | TrustPromptOptions | internal-only | pending | - |  |
| D0919 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/tui-mode-selector.ts | TuiModeSelectorOptions | internal-only | pending | - |  |
| D0920 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/undo-selector.ts | UndoSelectorOptions | test-only | pending | 1 | apps/kimi-code/test/tui/commands/undo.test.ts |
| D0921 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/update-preference-selector.ts | UpdatePreferenceSelectorOptions | internal-only | pending | - |  |
| D0922 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/workspace-selector.ts | WorkspaceSelectorOptions | internal-only | pending | - |  |
| D0923 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/worktree-form.ts | WorktreeFormOptions | internal-only | pending | - |  |
| D0924 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/worktree-panel.ts | suggestWorktreeName | test-only | pending | 1 | apps/kimi-code/test/tui/components/dialogs/worktree-panel.test.ts |
| D0925 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/worktree-panel.ts | WorktreePanelOptions | internal-only | pending | - |  |
| D0926 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/custom-editor.ts | highlightFirstSlashToken | test-only | pending | 1 | apps/kimi-code/test/tui/components/editor/slash-highlight.test.ts |
| D0927 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/custom-editor.ts | highlightInlineSkillTokens | test-only | pending | 1 | apps/kimi-code/test/tui/components/editor/slash-highlight.test.ts |
| D0928 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/custom-editor.ts | injectPromptSymbol | test-only | pending | 1 | apps/kimi-code/test/tui/components/editor/prompt-symbol.test.ts |
| D0929 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/file-mention-provider.ts | extractInlineSkillPrefix | internal-only | pending | - |  |
| D0930 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/file-mention-provider.ts | FileMentionProvider | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/editor/custom-editor.test.ts |
| D0931 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/file-mention-provider.ts | RemoteMentionCandidate | internal-only | pending | - |  |
| D0932 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/file-mention-provider.ts | RemoteMentionSuggest | internal-only | pending | - |  |
| D0933 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/editor/file-mention-provider.ts | SlashAutocompleteCommand | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D0934 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/markdown/mermaid-art.ts | MermaidDrawResult | internal-only | pending | - |  |
| D0935 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/code-highlight.ts | codeLineCount | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/media/code-highlight.test.ts |
| D0936 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/code-highlight.ts | highlightLines | user-state | pending | 3 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/media/code-highlight.test.ts |
| D0937 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/code-highlight.ts | HighlightWindowResult | internal-only | pending | - |  |
| D0938 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/diff-preview.ts | ClusteredDiffOptions | internal-only | pending | - |  |
| D0939 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/diff-preview.ts | DiffLine | internal-only | pending | - |  |
| D0940 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/diff-preview.ts | DiffLineKind | internal-only | pending | - |  |
| D0941 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/media/inline-image.ts | InlineImageOptions | internal-only | pending | - |  |
| D0942 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress-estimator.ts | AgentSwarmProgressEstimateInput | internal-only | pending | - |  |
| D0943 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress-estimator.ts | AgentSwarmProgressEstimatorOptions | internal-only | pending | - |  |
| D0944 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmDescriptionFromArgs | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts<br>apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0945 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmGridHeightForTerminalRows | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts<br>apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0946 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | AgentSwarmGridLayout | internal-only | pending | - |  |
| D0947 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | AgentSwarmGridLayoutInput | internal-only | pending | - |  |
| D0948 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmItemsFromArgs | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0949 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmPartialItemsCountFromArguments | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0950 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmPartialItemsFromArguments | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0951 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | AgentSwarmProgressOptions | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0952 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | AgentSwarmResultSummary | internal-only | pending | - |  |
| D0953 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | agentSwarmResultSummaryFromOutput | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0954 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/agent-swarm-progress.ts | calculateAgentSwarmGridLayout | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/agent-swarm-progress.test.ts |
| D0955 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/goal-markers.ts | GoalMarkerComponent | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/goal-markers.test.ts |
| D0956 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/goal-panel.ts | buildGoalReportLines | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/goal-panel.test.ts |
| D0957 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/goal-panel.ts | goalPanelTitle | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/goal-panel.test.ts |
| D0958 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/hello-world-markers.ts | HelloWorldStageMarkerComponent | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D0959 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/mcp-status-panel.ts | buildMcpStatusReportLines | user-state | pending | 2 | apps/kimi-code/src/tui/commands/info.ts<br>apps/kimi-code/test/tui/components/messages/mcp-status-panel.test.ts |
| D0960 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/mcp-status-panel.ts | McpStatusReportOptions | internal-only | pending | - |  |
| D0961 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/plan-box.ts | PlanBoxComponent | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/panels/plan-box.test.ts |
| D0962 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/plan-box.ts | PlanBoxOptions | internal-only | pending | - |  |
| D0963 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/plugins-status-panel.ts | PluginsInfoPanelInput | internal-only | pending | - |  |
| D0964 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/plugins-status-panel.ts | PluginsListPanelInput | internal-only | pending | - |  |
| D0965 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/shell-execution.ts | ShellExecutionComponent | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/shell-execution.test.ts |
| D0966 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/shell-execution.ts | ShellExecutionOptions | internal-only | pending | - |  |
| D0967 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/shell-execution.ts | shellExecutionResultRenderer | user-state | pending | 3 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D0968 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/status-panel.ts | buildStatusReportLines | user-state | pending | 2 | apps/kimi-code/src/tui/commands/info.ts<br>apps/kimi-code/test/tui/components/messages/status-panel.test.ts |
| D0969 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/status-panel.ts | StatusReportOptions | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/status-panel.test.ts |
| D0970 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/thinking.ts | FinishedThinkingForm | internal-only | pending | - |  |
| D0971 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/thinking.ts | ThinkingRenderMode | internal-only | pending | - |  |
| D0972 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-call.ts | extractPartialStringField | internal-only | pending | - |  |
| D0973 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-call.ts | KeyArgument | internal-only | pending | - |  |
| D0974 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/advisor.ts | buildAdvisorHeader | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/tool-renderers/advisor.test.ts |
| D0975 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/chip.ts | EditStats | internal-only | pending | - |  |
| D0976 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/chip.ts | formatEditChip | internal-only | pending | - |  |
| D0977 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/chip.ts | formatWriteChip | internal-only | pending | - |  |
| D0978 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/chip.ts | WriteStats | internal-only | pending | - |  |
| D0979 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/goal.ts | buildGoalToolHeader | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0980 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/goal.ts | goalSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D0981 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/goal.ts | isGoalToolName | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0982 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/goal.ts | parseGoalToolOutput | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0983 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/grep-output.ts | GlobStats | internal-only | pending | - |  |
| D0984 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/grep-output.ts | GrepEntry | internal-only | pending | - |  |
| D0985 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/grep-output.ts | grepMode | internal-only | pending | - |  |
| D0986 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/grep-output.ts | GrepStats | internal-only | pending | - |  |
| D0987 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/media.ts | readMediaSummary | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts<br>apps/kimi-code/test/tui/components/messages/tool-renderers/media.test.ts |
| D0988 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/media.ts | ReadMediaSummary | internal-only | pending | - |  |
| D0989 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/outcome.ts | outcomeLine | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0990 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | classifyPreflightFailure | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0991 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | isPreflightFailureOutput | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0992 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | PreflightFailure | internal-only | pending | - |  |
| D0993 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | PreflightFailureKind | internal-only | pending | - |  |
| D0994 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | PreflightFinding | internal-only | pending | - |  |
| D0995 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | preflightResultRenderer | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D0996 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/preflight.ts | preflightTitle | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D0997 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts | isGenericToolResult | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/tool-renderers/registry.test.ts |
| D0998 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | fetchSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D0999 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | fileChangeSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1000 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | globSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1001 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | grepSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1002 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | readSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1003 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | thinkSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1004 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/summary.ts | webSearchSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1005 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | formatHiddenCounts | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/tool-renderers/todo.test.ts |
| D1006 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | isTodoListRead | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1007 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | selectVisibleTodos | test-only | pending | 1 | apps/kimi-code/test/tui/components/messages/tool-renderers/todo.test.ts |
| D1008 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | TodoCardBody | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1009 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | todoCardHidesItems | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1010 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | todoListFromResult | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1011 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/todo.ts | VisibleTodos | internal-only | pending | - |  |
| D1012 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/truncated.ts | trimTrailingEmptyLines | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1013 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/wait-for.ts | buildWaitForHeader | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1014 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/tool-renderers/wait-for.ts | waitForSummary | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts |
| D1015 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/transcript-container.ts | TranscriptGroupingHost | internal-only | pending | - |  |
| D1016 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/transcript-group.ts | TranscriptGroupModel | internal-only | pending | - |  |
| D1017 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/transcript-group.ts | TranscriptRowInteraction | internal-only | pending | - |  |
| D1018 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/truncated-header-line.ts | HeaderFlex | internal-only | pending | - |  |
| D1019 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/truncated-header-line.ts | HeaderSegments | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/truncated-header-line.test.ts |
| D1020 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/usage-panel.ts | buildUsageReportLines | user-state | pending | 2 | apps/kimi-code/src/tui/commands/info.ts<br>apps/kimi-code/test/tui/components/messages/usage-panel.test.ts |
| D1021 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/usage-panel.ts | ManagedUsageReportLineOptions | internal-only | pending | - |  |
| D1022 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/usage-panel.ts | UsageReportOptions | internal-only | pending | - |  |
| D1023 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/messages/worktree-progress.ts | WorktreeStepStatus | internal-only | pending | - |  |
| D1024 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/panes/activity-pane.ts | ActivityPaneOptions | internal-only | pending | - |  |
| D1025 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/panes/btw-panel.ts | BtwPanelOptions | internal-only | pending | - |  |
| D1026 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/panes/queue-pane.ts | QueuePaneComponent | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/components/panes/queue-pane.test.ts |
| D1027 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/panes/queue-pane.ts | QueuePaneOptions | internal-only | pending | - |  |
| D1028 | B | export | apps/kimi-code | apps/kimi-code/src/tui/components/panes/survey-panel.ts | SurveyPanelPhase | internal-only | pending | - |  |
| D1029 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | AnimationFrameRateResolution | internal-only | pending | - |  |
| D1030 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | DEFAULT_NOTIFICATIONS_CONFIG | internal-only | pending | - |  |
| D1031 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | DEFAULT_STATUS_LINE_CONFIG | internal-only | pending | - |  |
| D1032 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | DEFAULT_UPGRADE_PREFERENCES | internal-only | pending | - |  |
| D1033 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | DEFAULT_WHEEL_SCROLL_LINES | test-only | pending | 1 | apps/kimi-code/test/tui/config.test.ts |
| D1034 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | detectTuiModeFallback | test-only | pending | 1 | apps/kimi-code/test/tui/config.test.ts |
| D1035 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | getInvalidTuiConfigMessage | test-only | pending | 1 | apps/kimi-code/test/tui/config.test.ts |
| D1036 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | MarkdownConfigSchema | internal-only | pending | - |  |
| D1037 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | normalizeTuiConfig | test-only | pending | 1 | apps/kimi-code/test/tui/config.test.ts |
| D1038 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | NotificationConditionSchema | internal-only | pending | - |  |
| D1039 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | NotificationsConfigSchema | internal-only | pending | - |  |
| D1040 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | removeLegacySurveySetting | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/commands/survey-preferences.test.ts |
| D1041 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | resolveAnimationFrameRate | user-state | pending | 2 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/test/tui/config.test.ts |
| D1042 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | STATUS_LINE_ITEMS | internal-only | pending | - |  |
| D1043 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | StatusLineConfigSchema | internal-only | pending | - |  |
| D1044 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | StatusLineFileConfigSchema | internal-only | pending | - |  |
| D1045 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | StatusLineItem | internal-only | pending | - |  |
| D1046 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | ThinkingDisplaySchema | internal-only | pending | - |  |
| D1047 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | ToolCallDensityRule | internal-only | pending | - |  |
| D1048 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | ToolCallDensitySchema | internal-only | pending | - |  |
| D1049 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TranscriptConfigSchema | internal-only | pending | - |  |
| D1050 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiConfigFileSchema | internal-only | pending | - |  |
| D1051 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiConfigFileShape | internal-only | pending | - |  |
| D1052 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiConfigParseError | user-state | pending | 4 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/test/cli/run-shell.test.ts |
| D1053 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiConfigSchema | internal-only | pending | - |  |
| D1054 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiModeFallbackReason | internal-only | pending | - |  |
| D1055 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiModeSchema | internal-only | pending | - |  |
| D1056 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | TuiThemeSchema | internal-only | pending | - |  |
| D1057 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | UpgradePreferencesSchema | internal-only | pending | - |  |
| D1058 | B | export | apps/kimi-code | apps/kimi-code/src/tui/config.ts | WheelScrollLinesSchema | internal-only | pending | - |  |
| D1059 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | feedbackIdLine | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1060 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | feedbackSessionLine | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1061 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusCancelled | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1062 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusCodebaseTruncated | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1063 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusFallback | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1064 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusNetworkError | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1065 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusNotSignedIn | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1066 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusRemoteCodebaseUnsupported | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1067 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusSubmitting | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1068 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusSuccess | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1069 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | getFeedbackStatusUploadFailed | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1070 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/feedback.ts | withFeedbackVersionPrefix | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1071 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/kimi-tui.ts | getSessionlessStartupNotice | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1072 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/kimi-tui.ts | getShuttingDownHint | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/kimi-tui-startup.test.ts |
| D1073 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/kimi-tui.ts | getWorkspaceDirsUnavailableNotice | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1074 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/kimi-tui.ts | isManagedUsageProvider | user-state | pending | 1 | apps/kimi-code/src/tui/commands/info.ts |
| D1075 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/kimi-tui.ts | MAX_AUTO_TITLE_ATTEMPTS | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1076 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/rendering.ts | COMMAND_PREVIEW_LINES | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/tool-call.test.ts |
| D1077 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/rendering.ts | MAX_SUB_TOOL_ACTIVITIES | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/tool-call.test.ts |
| D1078 | A | export | apps/kimi-code | apps/kimi-code/src/tui/constant/rendering.ts | NOTIFY_PANEL_PAGE_LINES | unreferenced | rg-own-only | - |  |
| D1079 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/streaming.ts | STREAMING_UI_FLUSH_MS | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/btw-panel.ts<br>apps/kimi-code/src/tui/controllers/streaming-ui.ts |
| D1080 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/symbols.ts | NOTIFY_USER_MARK | user-state | pending | 2 | apps/kimi-code/src/tui/components/messages/tool-call.ts<br>apps/kimi-code/test/tui/components/messages/tool-call.test.ts |
| D1081 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/symbols.ts | NOTIFY_USER_MARK_FOREGROUND | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1082 | B | export | apps/kimi-code | apps/kimi-code/src/tui/constant/terminal.ts | MAX_TERMINAL_TITLE_LENGTH | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1083 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/activity-pane.ts | ActivityPaneController | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/helper-activity.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1084 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/activity-pane.ts | ActivityPaneHost | internal-only | pending | - |  |
| D1085 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/auth-flow.ts | AuthFlowHost | test-only | pending | 2 | apps/kimi-code/test/tui/commands/workspace.test.ts<br>apps/kimi-code/test/tui/controllers/auth-flow.test.ts |
| D1086 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/auth-flow.ts | WorkspaceSwitchSummary | internal-only | pending | - |  |
| D1087 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/background-tasks-mini.ts | BackgroundTasksMiniController | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1088 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/background-tasks-mini.ts | BackgroundTasksMiniHost | internal-only | pending | - |  |
| D1089 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/btw-panel.ts | BtwPanelHost | internal-only | pending | - |  |
| D1090 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/cache-hint-controller.ts | CacheHintClock | internal-only | pending | - |  |
| D1091 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/cache-hint-controller.ts | CacheHintHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/cache-hint-controller.test.ts |
| D1092 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/cache-hint-controller.ts | StepCacheBreak | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1093 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/clipboard-image-hint.ts | ClipboardImageHintController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/clipboard-image-hint.test.ts |
| D1094 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/clipboard-image-hint.ts | ClipboardImageHintDeps | internal-only | pending | - |  |
| D1095 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/clipboard-image-hint.ts | ClipboardImageHintHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/clipboard-image-hint.test.ts |
| D1096 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/dialog-host.ts | DialogHost | test-only | pending | 2 | apps/kimi-code/test/tui/fullscreen-dialog-mouse.test.ts<br>apps/kimi-code/test/tui/fullscreen-layout.test.ts |
| D1097 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/dialog-host.ts | DialogHostController | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/fullscreen-dialog-mouse.test.ts |
| D1098 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/draft-review-activity.ts | DraftReviewActivityController | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1099 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | ActiveExclusiveMode | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1100 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | EditorKeyboardHost | test-only | pending | 2 | apps/kimi-code/test/tui/controllers/editor-keyboard-image-paste.test.ts<br>apps/kimi-code/test/tui/controllers/editor-keyboard.test.ts |
| D1101 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | KeyboardClock | internal-only | pending | - |  |
| D1102 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | nextReviewMode | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/editor-keyboard.test.ts |
| D1103 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | ReviewCycleMode | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1104 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | reviewCycleState | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/editor-keyboard.test.ts |
| D1105 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/editor-keyboard.ts | ReviewCycleState | internal-only | pending | - |  |
| D1106 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/helper-activity.ts | HelperActivityController | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/draft-review-activity.ts<br>apps/kimi-code/src/tui/controllers/prompt-optimizer-activity.ts |
| D1107 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/helper-activity.ts | HelperActivityHost | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/draft-review-activity.ts<br>apps/kimi-code/src/tui/controllers/prompt-optimizer-activity.ts |
| D1108 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/message-dispatch.ts | MessageDispatchController | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1109 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/message-dispatch.ts | MessageDispatchHost | internal-only | pending | - |  |
| D1110 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/message-dispatch.ts | SendMessageOptions | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1111 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/model-migration.ts | maybeShowModelMigrationPrompt | internal-only | pending | - |  |
| D1112 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/notify.ts | NotifyController | user-state | pending | 5 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/test/tui/controllers/notify.test.ts |
| D1113 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/plugin-update-notifier.ts | isPluginMcpToolName | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1114 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/plugin-update-notifier.ts | PluginUpdateNotifier | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/test/tui/controllers/plugin-update-notifier.test.ts |
| D1115 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/plugin-update-notifier.ts | PluginUpdateNotifierDeps | internal-only | pending | - |  |
| D1116 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/plugin-update-notifier.ts | PluginUpdateNotifierSession | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/plugin-update-notifier.test.ts |
| D1117 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | hasResumableTranscriptContent | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/program-resume.test.ts |
| D1118 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeClearOptions | internal-only | pending | - |  |
| D1119 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/program-resume.test.ts |
| D1120 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeControllerOptions | internal-only | pending | - |  |
| D1121 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeState | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/program-resume.test.ts |
| D1122 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeTerminal | internal-only | pending | - |  |
| D1123 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-resume.ts | ProgramResumeTranscriptEntry | internal-only | pending | - |  |
| D1124 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-status.ts | ProgramStatusController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/program-status.test.ts |
| D1125 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-status.ts | ProgramStatusInteraction | internal-only | pending | - |  |
| D1126 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-status.ts | ProgramStatusState | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/program-status.test.ts |
| D1127 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-status.ts | ProgramStatusSubagentStart | internal-only | pending | - |  |
| D1128 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/program-status.ts | ProgramStatusTerminal | internal-only | pending | - |  |
| D1129 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/prompt-optimizer-activity.ts | PromptOptimizerActivityHost | internal-only | pending | - |  |
| D1130 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/prompt-optimizer.ts | droppedMediaPlaceholders | internal-only | pending | - |  |
| D1131 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/prompt-optimizer.ts | PromptOptimizerHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/prompt-optimizer.test.ts |
| D1132 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/prompt-prediction.ts | PromptPredictionHost | internal-only | pending | - |  |
| D1133 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/session-event-handler.ts | SessionEventHost | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts<br>apps/kimi-code/test/tui/controllers/session-event-handler-plugin-updates.test.ts |
| D1134 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/session-event-handler.ts | SessionEventTimers | internal-only | pending | - |  |
| D1135 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/session-occupancy.ts | SessionOccupancyHost | internal-only | pending | - |  |
| D1136 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/session-replay.ts | SessionReplayHost | internal-only | pending | - |  |
| D1137 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/session-replay.ts | SessionReplayRenderer | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/kimi-tui-message-flow-helpers.ts |
| D1138 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/staging-leases.ts | StagingLeaseEffects | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/staging-leases.test.ts |
| D1139 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/staging-leases.ts | StagingLeaseOrigin | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/staging-leases.test.ts |
| D1140 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/streaming-ui.ts | StreamingUIHost | user-state | pending | 1 | apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts |
| D1141 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/streaming-ui.ts | StreamingUITimingOptions | internal-only | pending | - |  |
| D1142 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-activity-store.ts | MAX_SUBAGENT_ACTIVITY_RECORDS | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/subagent-activity-store.test.ts |
| D1143 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-activity-store.ts | SubagentActivitySpawn | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/subagent-activity-store.test.ts |
| D1144 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-activity-store.ts | SubagentStepActivity | internal-only | pending | - |  |
| D1145 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts | SubAgentEventHandlerDependencies | internal-only | pending | - |  |
| D1146 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts | SubagentInfo | internal-only | pending | - |  |
| D1147 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts | SubagentLifecycleEvent | user-state | pending | 2 | apps/kimi-code/test/tui/controllers/session-event-handler-background-task.test.ts<br>apps/kimi-code/test/tui/controllers/subagent-event-handler.test.ts |
| D1148 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-daemon.ts | resolveEmbeddedSuperAgentHostBinary | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/superagent-daemon.test.ts |
| D1149 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-daemon.ts | resolveSuperAgentHostBinary | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/superagent-daemon.test.ts |
| D1150 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-daemon.ts | superAgentHostEndpoint | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/superagent-daemon.test.ts |
| D1151 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-daemon.ts | superAgentHostKeyFile | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/superagent-daemon.test.ts |
| D1152 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-runtime.ts | SuperAgentRuntimeHost | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/superagent-daemon.test.ts |
| D1153 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-runtime.ts | SuperAgentRuntimeHostOptions | internal-only | pending | - |  |
| D1154 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-watch.ts | SuperAgentAttentionOutcome | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/superagent-watch.test.ts |
| D1155 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-watch.ts | SuperAgentWatchController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/superagent-watch.test.ts |
| D1156 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/superagent-watch.ts | SuperAgentWatchOptions | internal-only | pending | - |  |
| D1157 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/survey-controller.ts | SurveyControllerDeps | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/survey-controller.test.ts |
| D1158 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/survey-controller.ts | SurveyHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/survey-controller.test.ts |
| D1159 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/tasks-browser.ts | TasksBrowserHost | internal-only | pending | - |  |
| D1160 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/transcript-renderer.ts | TranscriptRendererController | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/streaming-ui.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1161 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/transcript-renderer.ts | TranscriptRenderHost | internal-only | pending | - |  |
| D1162 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/tui-mode-prompt.ts | decideTuiModePrompt | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/tui-mode-prompt.test.ts |
| D1163 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/tui-mode-prompt.ts | TuiModePromptController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/tui-mode-prompt.test.ts |
| D1164 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/tui-mode-prompt.ts | TuiModePromptDecision | internal-only | pending | - |  |
| D1165 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/tui-mode-prompt.ts | TuiModePromptOptions | internal-only | pending | - |  |
| D1166 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-creation.ts | WorktreeCreationHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/worktree-creation.test.ts |
| D1167 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-creation.ts | WorktreeCreationOptions | internal-only | pending | - |  |
| D1168 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-creation.ts | WorktreeCreationRequest | internal-only | pending | - |  |
| D1169 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-exit.ts | formatWorktreeExit | user-state | pending | 2 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/test/tui/controllers/worktree-exit.test.ts |
| D1170 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-exit.ts | WorktreeExitController | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/worktree-exit.test.ts |
| D1171 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-exit.ts | WorktreeExitHost | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/worktree-exit.test.ts |
| D1172 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-exit.ts | WorktreeExitOutcome | test-only | pending | 1 | apps/kimi-code/test/tui/controllers/worktree-exit.test.ts |
| D1173 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-panel.ts | WorktreePanelController | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1174 | B | export | apps/kimi-code | apps/kimi-code/src/tui/controllers/worktree-panel.ts | WorktreePanelHost | internal-only | pending | - |  |
| D1175 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | DANCE_FLOW_MS | test-only | pending | 1 | apps/kimi-code/test/tui/easter-eggs/dance.test.ts |
| D1176 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | DANCE_FRAME_MS | test-only | pending | 1 | apps/kimi-code/test/tui/easter-eggs/dance.test.ts |
| D1177 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | DanceTimers | test-only | pending | 1 | apps/kimi-code/test/tui/easter-eggs/dance.test.ts |
| D1178 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | installRainbowDance | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/easter-eggs/dance.test.ts |
| D1179 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | RainbowDance | test-only | pending | 1 | apps/kimi-code/test/tui/easter-eggs/dance.test.ts |
| D1180 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | RainbowDanceController | test-only | pending | 2 | apps/kimi-code/test/tui/components/chrome/footer.test.ts<br>apps/kimi-code/test/tui/components/chrome/welcome.test.ts |
| D1181 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | RainbowDanceView | internal-only | pending | - |  |
| D1182 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | setRainbowDance | test-only | pending | 3 | apps/kimi-code/test/tui/components/chrome/footer.test.ts<br>apps/kimi-code/test/tui/components/chrome/welcome.test.ts |
| D1183 | B | export | apps/kimi-code | apps/kimi-code/src/tui/easter-eggs/dance.ts | SYSTEM_DANCE_TIMERS | internal-only | pending | - |  |
| D1184 | B | export | apps/kimi-code | apps/kimi-code/src/tui/index.ts | KimiTUIStartupInput | user-state | pending | 9 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/activity-pane.test.ts |
| D1185 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/approval/handler.ts | createApprovalRequestHandler | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/reverse-rpc/approval.test.ts |
| D1186 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/base-controller.ts | ReverseRpcUIHooks | internal-only | pending | - |  |
| D1187 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/index.ts | registerReverseRPCHandlers | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/reverse-rpc/index.test.ts |
| D1188 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/index.ts | ReverseRPCUIHooks | internal-only | pending | - |  |
| D1189 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/modal-coordinator.ts | ReverseRpcModalOwner | internal-only | pending | - |  |
| D1190 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/modal-coordinator.ts | ReverseRpcModalUIHooks | internal-only | pending | - |  |
| D1191 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/question/handler.ts | adaptQuestionAnswers | internal-only | pending | - |  |
| D1192 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/question/handler.ts | adaptQuestionRequest | internal-only | pending | - |  |
| D1193 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/question/handler.ts | createQuestionAskHandler | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/reverse-rpc/question.test.ts |
| D1194 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | BackgroundTaskDisplayBlock | internal-only | pending | - |  |
| D1195 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | BriefDisplayBlock | test-only | pending | 1 | packages/kosong/test/fixtures/simple-toolset.ts |
| D1196 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | FileOpDisplayBlock | internal-only | pending | - |  |
| D1197 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | InvocationDisplayBlock | internal-only | pending | - |  |
| D1198 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | QuestionPanelItem | internal-only | pending | - |  |
| D1199 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | SearchDisplayBlock | internal-only | pending | - |  |
| D1200 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | ShellDisplayBlock | internal-only | pending | - |  |
| D1201 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | TodoDisplayBlock | internal-only | pending | - |  |
| D1202 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | TodoDisplayItem | internal-only | pending | - |  |
| D1203 | B | export | apps/kimi-code | apps/kimi-code/src/tui/reverse-rpc/types.ts | UrlFetchDisplayBlock | internal-only | pending | - |  |
| D1204 | B | export | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | BuiltInTheme | internal-only | pending | - |  |
| D1205 | B | export | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | getColorPalette | user-state | pending | 3 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1206 | A | export | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | getColorPaletteSync | unreferenced | rg-own-only | - |  |
| D1207 | A | export | apps/kimi-code | apps/kimi-code/src/tui/theme/index.ts | isThemeName | unreferenced | rg-own-only | - |  |
| D1208 | B | export | apps/kimi-code | apps/kimi-code/src/tui/theme/terminal-background.ts | themeFromHexChannels | internal-only | pending | - |  |
| D1209 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | ActiveTuiRenderer | test-only | pending | 1 | apps/kimi-code/test/tui/tui-renderer.test.ts |
| D1210 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | createInteractiveTui | internal-only | pending | - |  |
| D1211 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | InteractiveTuiOptions | internal-only | pending | - |  |
| D1212 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | SwitchModeHooks | internal-only | pending | - |  |
| D1213 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | TuiModeSwitchBlockReason | internal-only | pending | - |  |
| D1214 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | TuiRendererFactory | test-only | pending | 1 | apps/kimi-code/test/tui/tui-renderer.test.ts |
| D1215 | B | export | apps/kimi-code | apps/kimi-code/src/tui/tui-renderer.ts | TuiRendererSessionOptions | internal-only | pending | - |  |
| D1216 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/background-task-status.ts | BackgroundTaskTranscriptPhase | unreferenced | rg-own-only | - |  |
| D1217 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/background-task.ts | TaskDetailSection | internal-only | pending | - |  |
| D1218 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/background-task.ts | taskElapsedLabel | internal-only | pending | - |  |
| D1219 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/background-task.ts | TaskStatusToken | internal-only | pending | - |  |
| D1220 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/business-membership.ts | fallbackBusinessWorkspaceName | internal-only | pending | - |  |
| D1221 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/business-membership.ts | RevokedWorkspaceHost | internal-only | pending | - |  |
| D1222 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/business-membership.ts | RevokedWorkspaceLookupHost | internal-only | pending | - |  |
| D1223 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/cache-hint.ts | CacheHintInput | internal-only | pending | - |  |
| D1224 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/cache-hint.ts | CacheHintSkipReason | internal-only | pending | - |  |
| D1225 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | capabilityIdForMarketplaceEntry | internal-only | pending | - |  |
| D1226 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | dedupeCapabilityMarketplaceEntries | unreferenced | rg-own-only | - |  |
| D1227 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | installedPluginForMarketplaceEntry | unreferenced | rg-own-only | - |  |
| D1228 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | marketplaceEntryIdForInstalledPlugin | unreferenced | rg-own-only | - |  |
| D1229 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/component-capabilities.ts | HasRowDetail | internal-only | pending | - |  |
| D1230 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/component-capabilities.ts | HasStatusMarker | internal-only | pending | - |  |
| D1231 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/component-capabilities.ts | HidesContent | internal-only | pending | - |  |
| D1232 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/component-capabilities.ts | OmitsExpandHint | internal-only | pending | - |  |
| D1233 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/dead-terminal.ts | isDeadTerminalError | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/dead-terminal.test.ts |
| D1234 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/error-display.ts | localizedErrorAction | test-only | pending | 1 | apps/kimi-code/test/tui/utils/error-display.test.ts |
| D1235 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/error-display.ts | localizedErrorTitle | test-only | pending | 1 | apps/kimi-code/test/tui/utils/error-display.test.ts |
| D1236 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/export-markdown.ts | BuildExportMarkdownInput | internal-only | pending | - |  |
| D1237 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/export-markdown.ts | extractToolCallHint | test-only | pending | 1 | apps/kimi-code/test/tui/export-markdown.test.ts |
| D1238 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/export-markdown.ts | formatContentPartMd | test-only | pending | 1 | apps/kimi-code/test/tui/export-markdown.test.ts |
| D1239 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/export-markdown.ts | formatToolCallMd | test-only | pending | 1 | apps/kimi-code/test/tui/export-markdown.test.ts |
| D1240 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/foreground-task.ts | pickForegroundTasks | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/foreground-task.test.ts |
| D1241 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/goal-completion.ts | buildGoalCompletionMessageFromStats | internal-only | pending | - |  |
| D1242 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/group-view.ts | fitRunningTail | test-only | pending | 1 | apps/kimi-code/test/tui/utils/transcript-projection.test.ts |
| D1243 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/group-view.ts | GroupTitleView | internal-only | pending | - |  |
| D1244 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/group-view.ts | RunningKind | internal-only | pending | - |  |
| D1245 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/group-view.ts | TailView | internal-only | pending | - |  |
| D1246 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/group-view.ts | TOOL_KINDS | internal-only | pending | - |  |
| D1247 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/hook-result-format.ts | formatHookResultMarkdown | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1248 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-attachment-store.ts | formatDocumentPlaceholder | internal-only | pending | - |  |
| D1249 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-attachment-store.ts | formatPlaceholder | test-only | pending | 1 | apps/kimi-code/test/tui/input/image-attachment-store.test.ts |
| D1250 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-attachment-store.ts | formatVideoPlaceholder | test-only | pending | 1 | apps/kimi-code/test/tui/input/image-attachment-store.test.ts |
| D1251 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-attachment-store.ts | ImageAttachmentOriginal | internal-only | pending | - |  |
| D1252 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | ImageResendSnapshot | internal-only | pending | - |  |
| D1253 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | makeExtractionResendable | internal-only | pending | - |  |
| D1254 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | MediaReferenceStyle | internal-only | pending | - |  |
| D1255 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | MediaTagRewriteResult | internal-only | pending | - |  |
| D1256 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | originalsDirForSession | internal-only | pending | - |  |
| D1257 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | PathDocumentIngester | internal-only | pending | - |  |
| D1258 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | PathImageIngester | internal-only | pending | - |  |
| D1259 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/image-placeholder.ts | persistOriginalImageSync | internal-only | pending | - |  |
| D1260 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/inline-skill-tokens.ts | ExtractInlineSkillActivationsOptions | internal-only | pending | - |  |
| D1261 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/inline-skill-tokens.ts | FindInlineSkillTokensOptions | internal-only | pending | - |  |
| D1262 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/inline-skill-tokens.ts | InlineSkillToken | internal-only | pending | - |  |
| D1263 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/input-latency.ts | installInputLatencyProbe | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1264 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/input-latency.ts | LatencySample | internal-only | pending | - |  |
| D1265 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/input-latency.ts | LatencyStats | test-only | pending | 1 | apps/kimi-code/test/tui/utils/input-latency.test.ts |
| D1266 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-oauth.ts | McpOAuthAuthorizationUrlOpener | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/test/tui/utils/mcp-oauth.test.ts |
| D1267 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-oauth.ts | OpenUrl | test-only | pending | 1 | apps/kimi-code/test/tui/utils/mcp-oauth.test.ts |
| D1268 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-oauth.ts | parseMcpOAuthAuthorizationUrlUpdate | test-only | pending | 1 | apps/kimi-code/test/tui/utils/mcp-oauth.test.ts |
| D1269 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-server-status.ts | formatMcpStartupStatusSummary | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1270 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-server-status.ts | MCP_STARTUP_STATUS_ROW_LIMIT | internal-only | pending | - |  |
| D1271 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-server-status.ts | mcpServerStatusKey | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1272 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-server-status.ts | McpServerStatusSnapshot | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1273 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mcp-server-status.ts | selectMcpStartupStatusRows | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1274 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/media-url.ts | MediaUrlKind | internal-only | pending | - |  |
| D1275 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/media-url.ts | summarizeDataUrl | test-only | pending | 1 | apps/kimi-code/test/tui/media-url.test.ts |
| D1276 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/message-replay.ts | ReplayBackgroundProjection | internal-only | pending | - |  |
| D1277 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/model-switch.ts | MODEL_SWITCH_CACHE_WARNING | unreferenced | rg-own-only | - |  |
| D1278 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mouse.ts | ListMouseRouterOptions | internal-only | pending | - |  |
| D1279 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/mouse.ts | ScrollStep | internal-only | pending | - |  |
| D1280 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/object-patch.ts | hasPatchChanges | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1281 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/screen-takeover.ts | hasActiveScreenTakeover | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/screen-takeover.test.ts |
| D1282 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/searchable-list.ts | SearchableListOptions | test-only | pending | 1 | apps/kimi-code/test/tui/utils/searchable-list.test.ts |
| D1283 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/searchable-list.ts | SearchableListView | internal-only | pending | - |  |
| D1284 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-location.ts | missingWorkdirNotice | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1285 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-location.ts | planResume | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-location.test.ts |
| D1286 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-location.ts | sessionLocationTags | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-location.test.ts |
| D1287 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-location.ts | switchedNotice | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1288 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-picker-rows.ts | sessionRowsForPicker | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-picker-rows.test.ts |
| D1289 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | accumulateStepCompleted | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/session-stats.bench.ts |
| D1290 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | accumulateToolDuration | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1291 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | buildSessionStatGroups | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1292 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | buildSessionStatSegments | test-only | pending | 1 | apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1293 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | bumpTurnCount | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1294 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | createEmptySessionStats | user-state | pending | 14 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/commands/find.test.ts |
| D1295 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | firstTokenAverageMs | user-state | pending | 3 | apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts<br>apps/kimi-code/test/tui/session-stats.bench.ts |
| D1296 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | formatCacheHitRate | test-only | pending | 1 | apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1297 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | formatStatDuration | user-state | pending | 2 | apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts<br>apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1298 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | hasSessionReadout | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/session-stats.test.ts |
| D1299 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | SessionStatSources | internal-only | pending | - |  |
| D1300 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/session-stats.ts | SessionStatsSegment | internal-only | pending | - |  |
| D1301 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/startup.ts | combineStartupNotice | user-state | pending | 2 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1302 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/startup.ts | isOAuthLoginRequiredError | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1303 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/status-line-command.ts | runStatusLineCommand | test-only | pending | 1 | apps/kimi-code/test/tui/components/chrome/footer-status-line.test.ts |
| D1304 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/status-line-command.ts | STATUS_LINE_COMMAND_TIMEOUT_MS | internal-only | pending | - |  |
| D1305 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/status-line-command.ts | STATUS_LINE_MAX_CAPTURE_BYTES | test-only | pending | 1 | apps/kimi-code/test/tui/components/chrome/footer-status-line.test.ts |
| D1306 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/status-line-command.ts | STATUS_LINE_RERUN_INTERVAL_MS | internal-only | pending | - |  |
| D1307 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/steer-delivery.ts | isTurnPromptEvent | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1308 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/steer-delivery.ts | isTurnSteerEvent | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1309 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/steer-delivery.ts | isUserSteerOrigin | user-state | pending | 1 | apps/kimi-code/src/tui/controllers/session-event-handler.ts |
| D1310 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/survey-policy.ts | SurveyUiVetoInput | test-only | pending | 1 | apps/kimi-code/test/tui/utils/survey-policy.test.ts |
| D1311 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/survey-policy.ts | SurveyUiVetoReason | test-only | pending | 1 | apps/kimi-code/test/tui/utils/survey-policy.test.ts |
| D1312 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tab-strip.ts | LayoutStyledTabStripOptions | internal-only | pending | - |  |
| D1313 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tab-strip.ts | RenderTabStripOptions | internal-only | pending | - |  |
| D1314 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tab-strip.ts | TabStripLayout | internal-only | pending | - |  |
| D1315 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-focus.ts | handleTerminalFocusInput | test-only | pending | 1 | apps/kimi-code/test/tui/terminal-focus.test.ts |
| D1316 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-focus.ts | installTerminalFocusTracking | user-state | pending | 4 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/controllers/clipboard-image-hint.test.ts |
| D1317 | A | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-focus.ts | isSettlingKey | unreferenced | rg-own-only | - |  |
| D1318 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-notification.ts | BuildOptions | internal-only | pending | - |  |
| D1319 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-notification.ts | EmitOptions | internal-only | pending | - |  |
| D1320 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-notification.ts | emitTerminalNotification | test-only | pending | 1 | apps/kimi-code/test/tui/terminal-notification.test.ts |
| D1321 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-notification.ts | formatNotification | test-only | pending | 1 | apps/kimi-code/test/tui/terminal-notification.test.ts |
| D1322 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-notification.ts | TerminalNotification | internal-only | pending | - |  |
| D1323 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-theme.ts | createTerminalThemeInputState | test-only | pending | 1 | apps/kimi-code/test/tui/terminal-theme.test.ts |
| D1324 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-theme.ts | handleTerminalThemeInput | test-only | pending | 1 | apps/kimi-code/test/tui/terminal-theme.test.ts |
| D1325 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-theme.ts | installTerminalThemeTracking | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/terminal-theme.test.ts |
| D1326 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-theme.ts | TerminalThemeInputResult | internal-only | pending | - |  |
| D1327 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/terminal-theme.ts | TerminalThemeInputState | internal-only | pending | - |  |
| D1328 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tip-rotation.ts | buildWeightedTips | test-only | pending | 1 | apps/kimi-code/test/tui/components/panels/footer-context.test.ts |
| D1329 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tmux-keyboard.ts | detectTmuxKeyboardWarning | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/tmux-keyboard.test.ts |
| D1330 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tmux-keyboard.ts | tmuxExtendedKeysFormatXtermWarning | test-only | pending | 1 | apps/kimi-code/test/tui/tmux-keyboard.test.ts |
| D1331 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tmux-keyboard.ts | tmuxExtendedKeysOffWarning | test-only | pending | 1 | apps/kimi-code/test/tui/tmux-keyboard.test.ts |
| D1332 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tmux-keyboard.ts | TmuxOptionReader | test-only | pending | 1 | apps/kimi-code/test/tui/tmux-keyboard.test.ts |
| D1333 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | accumulateStep | test-only | pending | 1 | apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1334 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | EMPTY_TOKEN_SPEED_TOTALS | test-only | pending | 1 | apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1335 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | measureStep | test-only | pending | 2 | apps/kimi-code/test/tui/utils/token-speed-accuracy.test.ts<br>apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1336 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | StepMeasurement | internal-only | pending | - |  |
| D1337 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | stepTokensPerSecond | test-only | pending | 1 | apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1338 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | TokenSpeedReadout | internal-only | pending | - |  |
| D1339 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | TokenSpeedSampler | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1340 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | TokenSpeedTotals | internal-only | pending | - |  |
| D1341 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/token-speed.ts | tokensPerSecond | test-only | pending | 1 | apps/kimi-code/test/tui/utils/token-speed.test.ts |
| D1342 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tool-call-format.ts | formatSubagentContextTokens | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1343 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tool-call-format.ts | formatSubagentTokens | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1344 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tool-call-format.ts | tailNonEmptyLines | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1345 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tool-call-format.ts | tailPreviewText | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1346 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/tool-call-format.ts | tailSourceLines | user-state | pending | 1 | apps/kimi-code/src/tui/components/messages/tool-call.ts |
| D1347 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | BoundaryRole | internal-only | pending | - |  |
| D1348 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | BoundaryTranscriptItem | internal-only | pending | - |  |
| D1349 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | combineOutcomes | internal-only | pending | - |  |
| D1350 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | FoldTraits | internal-only | pending | - |  |
| D1351 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | ItemLabel | internal-only | pending | - |  |
| D1352 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | ItemStat | internal-only | pending | - |  |
| D1353 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | OutcomeCounts | internal-only | pending | - |  |
| D1354 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-items.ts | TransparentTranscriptItem | internal-only | pending | - |  |
| D1355 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-projection.ts | FoldRule | internal-only | pending | - |  |
| D1356 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-projection.ts | RowProjection | internal-only | pending | - |  |
| D1357 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-projection.ts | SingleProjection | internal-only | pending | - |  |
| D1358 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/transcript-window.ts | readEnvInt | test-only | pending | 1 | apps/kimi-code/test/tui/utils/transcript-window.test.ts |
| D1359 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/turn-timeline.ts | CallPhase | internal-only | pending | - |  |
| D1360 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/turn-timeline.ts | CallSettle | internal-only | pending | - |  |
| D1361 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/turn-timeline.ts | TextMark | internal-only | pending | - |  |
| D1362 | B | export | apps/kimi-code | apps/kimi-code/src/tui/utils/turn-timeline.ts | ThinkingFacts | test-only | pending | 1 | apps/kimi-code/test/tui/utils/transcript-projection.test.ts |
| D1363 | B | export | apps/kimi-code | apps/kimi-code/src/utils/cache-hint-config.ts | CacheHintConfigFetchOptions | internal-only | pending | - |  |
| D1364 | B | export | apps/kimi-code | apps/kimi-code/src/utils/catalog-fetch.ts | FetchCatalogOrBuiltInOptions | internal-only | pending | - |  |
| D1365 | B | export | apps/kimi-code | apps/kimi-code/src/utils/catalog-fetch.ts | FetchCatalogOrBuiltInResult | internal-only | pending | - |  |
| D1366 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | CommandChild | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-common.test.ts |
| D1367 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | CommandSpawn | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-common.test.ts |
| D1368 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | CommandSpawnOptions | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-common.test.ts |
| D1369 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | CommandTimerHandle | internal-only | pending | - |  |
| D1370 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | CommandTimers | internal-only | pending | - |  |
| D1371 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | DEFAULT_MAX_BUFFER_BYTES | internal-only | pending | - |  |
| D1372 | A | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | RunCommandAsync | unreferenced | rg-own-only | - |  |
| D1373 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | RunCommandAsyncOptions | internal-only | pending | - |  |
| D1374 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | SYSTEM_COMMAND_SPAWN | internal-only | pending | - |  |
| D1375 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-common.ts | SYSTEM_COMMAND_TIMERS | internal-only | pending | - |  |
| D1376 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-image.ts | ClipboardImage | internal-only | pending | - |  |
| D1377 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-image.ts | ClipboardMedia | internal-only | pending | - |  |
| D1378 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-native.ts | ClipboardNativeDeps | internal-only | pending | - |  |
| D1379 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-native.ts | createClipboardNativeDeps | internal-only | pending | - |  |
| D1380 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-native.ts | loadClipboardModule | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-native.test.ts |
| D1381 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-osc52.ts | buildClipboardOSC52 | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-text.test.ts |
| D1382 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-osc52.ts | Osc52Sink | internal-only | pending | - |  |
| D1383 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | CLIPBOARD_COMMAND_TIMEOUT_MS | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-text.test.ts |
| D1384 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | ClipboardChild | internal-only | pending | - |  |
| D1385 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | ClipboardCommand | internal-only | pending | - |  |
| D1386 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | ClipboardCopyMethod | internal-only | pending | - |  |
| D1387 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | ClipboardSpawn | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-text.test.ts |
| D1388 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | ClipboardWritePlan | internal-only | pending | - |  |
| D1389 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | CopyTextDeps | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-text.test.ts |
| D1390 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | createCopyTextDeps | internal-only | pending | - |  |
| D1391 | B | export | apps/kimi-code | apps/kimi-code/src/utils/clipboard/clipboard-text.ts | planClipboardWrite | test-only | pending | 1 | apps/kimi-code/test/utils/clipboard/clipboard-text.test.ts |
| D1392 | B | export | apps/kimi-code | apps/kimi-code/src/utils/effort-switch-config.ts | DEFAULT_EFFORT_SWITCH_CONFIG | internal-only | pending | - |  |
| D1393 | B | export | apps/kimi-code | apps/kimi-code/src/utils/effort-switch-config.ts | EffortSwitchRule | internal-only | pending | - |  |
| D1394 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | FormatGitBadgeOptions | internal-only | pending | - |  |
| D1395 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | GitCommandOptions | internal-only | pending | - |  |
| D1396 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | GitCommandResult | internal-only | pending | - |  |
| D1397 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | GitStatusCacheOptions | internal-only | pending | - |  |
| D1398 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | GitStatusDeps | internal-only | pending | - |  |
| D1399 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | GitWatchHandle | internal-only | pending | - |  |
| D1400 | B | export | apps/kimi-code | apps/kimi-code/src/utils/git/git-status.ts | PullRequestInfo | internal-only | pending | - |  |
| D1401 | B | export | apps/kimi-code | apps/kimi-code/src/utils/history/input-history.ts | appendInputHistory | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/utils/history/input-history.test.ts |
| D1402 | B | export | apps/kimi-code | apps/kimi-code/src/utils/history/input-history.ts | inputHistoryEntryEquals | user-state | pending | 1 | apps/kimi-code/src/tui/kimi-tui.ts |
| D1403 | B | export | apps/kimi-code | apps/kimi-code/src/utils/history/input-history.ts | InputHistorySkillActivation | internal-only | pending | - |  |
| D1404 | B | export | apps/kimi-code | apps/kimi-code/src/utils/history/input-history.ts | InputHistorySkillOccurrence | internal-only | pending | - |  |
| D1405 | B | export | apps/kimi-code | apps/kimi-code/src/utils/history/input-history.ts | loadInputHistory | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts |
| D1406 | B | export | apps/kimi-code | apps/kimi-code/src/utils/image/image-mime.ts | ImageMeta | internal-only | pending | - |  |
| D1407 | B | export | apps/kimi-code | apps/kimi-code/src/utils/image/image-mime.ts | SupportedImageMime | internal-only | pending | - |  |
| D1408 | B | export | apps/kimi-code | apps/kimi-code/src/utils/model-switch-confirm-config.ts | DEFAULT_MODEL_SWITCH_CONFIRM_CONFIG | internal-only | pending | - |  |
| D1409 | A | export | apps/kimi-code | apps/kimi-code/src/utils/model-switch-confirm-config.ts | needsModelSwitchConfirmConfigRefresh | unreferenced | rg-own-only | - |  |
| D1410 | B | export | apps/kimi-code | apps/kimi-code/src/utils/paths.ts | getInputHistoryFile | user-state | pending | 3 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/kimi-tui-message-flow.test.ts |
| D1411 | B | export | apps/kimi-code | apps/kimi-code/src/utils/persistence.ts | JsonlLimits | internal-only | pending | - |  |
| D1412 | B | export | apps/kimi-code | apps/kimi-code/src/utils/plugin-marketplace.ts | LoadPluginMarketplaceOptions | internal-only | pending | - |  |
| D1413 | B | export | apps/kimi-code | apps/kimi-code/src/utils/plugin-update-notice-state.ts | emptyPluginUpdateNoticeState | internal-only | pending | - |  |
| D1414 | B | export | apps/kimi-code | apps/kimi-code/src/utils/plugin-update-notice-state.ts | PluginUpdateNoticeState | internal-only | pending | - |  |
| D1415 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/external-editor.ts | EditInExternalEditorDeps | internal-only | pending | - |  |
| D1416 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | createFdDetectDeps | internal-only | pending | - |  |
| D1417 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | detectFdPath | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/utils/process/fd-detect.test.ts |
| D1418 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | FdDetectDeps | test-only | pending | 1 | apps/kimi-code/test/utils/process/fd-detect.test.ts |
| D1419 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | FdSpawnResult | internal-only | pending | - |  |
| D1420 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | FdSpawnSync | test-only | pending | 1 | apps/kimi-code/test/utils/process/fd-detect.test.ts |
| D1421 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/fd-detect.ts | getFdAssetName | test-only | pending | 2 | apps/kimi-code/test/e2e/tui/support/terminal-session.ts<br>apps/kimi-code/test/utils/process/fd-detect.test.ts |
| D1422 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/resolve-command.ts | ResolveCommandDeps | internal-only | pending | - |  |
| D1423 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/stdin.ts | createStdinLineReader | test-only | pending | 1 | apps/kimi-code/test/utils/process/stdin.test.ts |
| D1424 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/stdin.ts | StdinDeps | internal-only | pending | - |  |
| D1425 | B | export | apps/kimi-code | apps/kimi-code/src/utils/process/stdin.ts | StdinSource | test-only | pending | 1 | apps/kimi-code/test/utils/process/stdin.test.ts |
| D1426 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-form.ts | badKeyValueEntry | test-only | pending | 1 | apps/kimi-code/test/utils/provider-form.test.ts |
| D1427 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-form.ts | DEFAULT_MODEL_CAPABILITIES | internal-only | pending | - |  |
| D1428 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-form.ts | EMPTY_EFFORT_LADDER | test-only | pending | 1 | apps/kimi-code/test/utils/provider-form.test.ts |
| D1429 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-form.ts | parseKeyValueList | test-only | pending | 1 | apps/kimi-code/test/utils/provider-form.test.ts |
| D1430 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-form.ts | PlanEditWriteOptions | internal-only | pending | - |  |
| D1431 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-managed.ts | ManagedProviderRecord | internal-only | pending | - |  |
| D1432 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-write.ts | ProviderWrite | internal-only | pending | - |  |
| D1433 | B | export | apps/kimi-code | apps/kimi-code/src/utils/provider-write.ts | ProviderWriteHarness | internal-only | pending | - |  |
| D1434 | B | export | apps/kimi-code | apps/kimi-code/src/utils/readonly-bash.ts | READONLY_BASH_PARSE_BUDGET | internal-only | pending | - |  |
| D1435 | B | export | apps/kimi-code | apps/kimi-code/src/utils/recommended-effort-config.ts | getRecommendedEffortConfig | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/utils/recommended-effort-config.test.ts |
| D1436 | B | export | apps/kimi-code | apps/kimi-code/src/utils/recommended-effort-config.ts | RecommendedEffortEntry | internal-only | pending | - |  |
| D1437 | B | export | apps/kimi-code | apps/kimi-code/src/utils/recommended-effort-state-store.ts | RecommendedEffortState | internal-only | pending | - |  |
| D1438 | B | export | apps/kimi-code | apps/kimi-code/src/utils/recommended-effort.ts | applyRecommendedEffort | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/utils/recommended-effort.test.ts |
| D1439 | B | export | apps/kimi-code | apps/kimi-code/src/utils/recommended-effort.ts | ApplyRecommendedEffortDeps | internal-only | pending | - |  |
| D1440 | A | export | apps/kimi-code | apps/kimi-code/src/utils/region.ts | currentKimiManagedRuntimeAuth | unreferenced | rg-own-only | - |  |
| D1441 | B | export | apps/kimi-code | apps/kimi-code/src/utils/region.ts | PersistedKimiOAuthRef | internal-only | pending | - |  |
| D1442 | B | export | apps/kimi-code | apps/kimi-code/src/utils/remote-control-qr.ts | renderTerminalQr | test-only | pending | 2 | apps/kimi-code/test/tui/commands/web.test.ts<br>apps/kimi-code/test/utils/remote-control-qr.test.ts |
| D1443 | B | export | apps/kimi-code | apps/kimi-code/src/utils/session-directory.ts | ResumeElsewhereHint | internal-only | pending | - |  |
| D1444 | B | export | apps/kimi-code | apps/kimi-code/src/utils/startup-trace.ts | defaultStartupTraceLogPath | test-only | pending | 1 | apps/kimi-code/test/utils/startup-trace.test.ts |
| D1445 | B | export | apps/kimi-code | apps/kimi-code/src/utils/survey-setting.ts | migrateLegacySurveySetting | user-state | pending | 2 | apps/kimi-code/src/tui/kimi-tui.ts<br>apps/kimi-code/test/tui/commands/survey-preferences.test.ts |
| D1446 | B | export | apps/kimi-code | apps/kimi-code/src/utils/survey-setting.ts | SurveySettingMigrationAction | internal-only | pending | - |  |
| D1447 | B | export | apps/kimi-code | apps/kimi-code/src/utils/survey-setting.ts | SurveySettingMigrationDeps | internal-only | pending | - |  |
| D1448 | B | export | apps/kimi-code | apps/kimi-code/src/utils/survey-setting.ts | SurveySettingMigrationOutcome | internal-only | pending | - |  |
| D1449 | B | export | apps/kimi-code | apps/kimi-code/src/utils/terminal-restore.ts | restoreTerminalModes | user-state | pending | 3 | apps/kimi-code/src/cli/run-shell.ts<br>apps/kimi-code/src/tui/kimi-tui.ts |
| D1450 | B | export | apps/kimi-code | apps/kimi-code/src/utils/usage/debug-timing.ts | formatStepDebugTiming | user-state | pending | 2 | apps/kimi-code/src/tui/controllers/session-event-handler.ts<br>apps/kimi-code/test/utils/usage/debug-timing.test.ts |
| D1451 | B | export | apps/kimi-code | apps/kimi-code/src/utils/usage/debug-timing.ts | StepTimingInput | internal-only | pending | - |  |
| D1452 | B | export | apps/kimi-code | apps/kimi-code/src/utils/usage/usage-format.ts | MonthlyUsageBreakdown | internal-only | pending | - |  |
| D1453 | B | export | apps/vis | apps/vis/server/src/app.ts | CreateAppOptions | internal-only | pending | - |  |
| D1454 | B | export | apps/vis | apps/vis/server/src/lib/blob-resolver.ts | resolveBlobRefUrl | test-only | pending | 1 | apps/vis/server/test/lib/blob-resolver.test.ts |
| D1455 | B | export | apps/vis | apps/vis/server/src/lib/import-store.ts | importedRootOf | internal-only | pending | - |  |
| D1456 | B | export | apps/vis | apps/vis/server/src/lib/log-reader.ts | LogReadResult | internal-only | pending | - |  |
| D1457 | B | export | apps/vis | apps/vis/server/src/lib/log-reader.ts | parseLogLine | test-only | pending | 1 | apps/vis/server/test/lib/log-reader.test.ts |
| D1458 | B | export | apps/vis | apps/vis/server/src/lib/reveal.ts | RevealCommand | internal-only | pending | - |  |
| D1459 | B | export | apps/vis | apps/vis/server/src/lib/reveal.ts | revealCommandFor | test-only | pending | 1 | apps/vis/server/test/lib/reveal.test.ts |
| D1460 | B | export | apps/vis | apps/vis/server/src/lib/task-store.ts | TaskOutputMetadata | internal-only | pending | - |  |
| D1461 | B | export | apps/vis | apps/vis/server/src/lib/task-store.ts | TaskOutputWindow | internal-only | pending | - |  |
| D1462 | B | export | apps/vis | apps/vis/server/src/lib/wire-reader.ts | WireReadResult | internal-only | pending | - |  |
| D1463 | B | export | apps/vis | apps/vis/server/src/lib/zip-import.ts | ExtractOptions | internal-only | pending | - |  |
| D1464 | B | export | apps/vis | apps/vis/server/src/lib/zip-import.ts | resolveSafeTarget | test-only | pending | 1 | apps/vis/server/test/lib/import-store.test.ts |
| D1465 | B | export | apps/vis | apps/vis/server/src/startup-banner.ts | StartupBannerOptions | internal-only | pending | - |  |
| D1466 | B | export | apps/vis | apps/vis/web/src/components/layout/TabBar.tsx | TabSpec | internal-only | pending | - |  |
| D1467 | B | export | apps/vis | apps/vis/web/src/components/shared/ZipDropOverlay.tsx | isZipFile | test-only | pending | 1 | apps/vis/web/test/zip-drop.test.ts |
| D1468 | B | export | apps/vis | apps/vis/web/src/components/wire/renderers.tsx | WIRE_RENDERERS | test-only | pending | 1 | apps/vis/web/test/renderers.test.ts |
| D1469 | B | export | apps/vis | apps/vis/web/src/components/wire/renderers.tsx | WireRenderer | internal-only | pending | - |  |
| D1470 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | AnalysisSummary | internal-only | pending | - |  |
| D1471 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | CacheStats | internal-only | pending | - |  |
| D1472 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | ConfigChange | internal-only | pending | - |  |
| D1473 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | ContentSummary | internal-only | pending | - |  |
| D1474 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | ContextPoint | internal-only | pending | - |  |
| D1475 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | IdleGap | internal-only | pending | - |  |
| D1476 | B | export | apps/vis | apps/vis/web/src/lib/analysis.ts | ToolStat | internal-only | pending | - |  |
| D1477 | B | export | apps/vis | apps/vis/web/src/lib/issues.ts | IssueKind | internal-only | pending | - |  |
| D1478 | B | export | apps/vis | apps/vis/web/src/lib/recordGuards.ts | ApprovalResultView | internal-only | pending | - |  |
| D1479 | B | export | apps/vis | apps/vis/web/src/lib/recordGuards.ts | ToolResultView | internal-only | pending | - |  |
| D1480 | B | export | apps/vscode | apps/vscode/src/extension.ts | provideBaselineContent | test-only | pending | 1 | apps/vscode/test/review-hardening.test.ts |
| D1481 | B | export | apps/vscode | apps/vscode/src/handlers/config.handler.ts | toWebviewConfig | internal-only | pending | - |  |
| D1482 | B | export | apps/vscode | apps/vscode/src/handlers/slash-command.ts | HostSlashCommand | internal-only | pending | - |  |
| D1483 | B | export | apps/vscode | apps/vscode/src/KimiWebviewProvider.ts | getNonce | test-only | pending | 1 | apps/vscode/test/review-hardening.test.ts |
| D1484 | B | export | apps/vscode | apps/vscode/src/managers/baseline.manager.ts | BaselineError | internal-only | pending | - |  |
| D1485 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | AdaptedToolCallPartEvent | internal-only | pending | - |  |
| D1486 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | AdaptedUIStreamEvent | internal-only | pending | - |  |
| D1487 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | AdapterTokenUsage | internal-only | pending | - |  |
| D1488 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | AdaptSdkEventOptions | internal-only | pending | - |  |
| D1489 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | EventAdapterResult | internal-only | pending | - |  |
| D1490 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | SubagentParent | internal-only | pending | - |  |
| D1491 | B | export | apps/vscode | apps/vscode/src/runtime/event-adapter.ts | TurnOutcomeEvent | internal-only | pending | - |  |
| D1492 | B | export | apps/vscode | apps/vscode/src/runtime/kimi-runtime.ts | BusinessMembershipRevocationOptions | internal-only | pending | - |  |
| D1493 | B | export | apps/vscode | apps/vscode/src/runtime/kimi-runtime.ts | KimiRuntimeOptions | internal-only | pending | - |  |
| D1494 | B | export | apps/vscode | apps/vscode/src/runtime/kimi-runtime.ts | OpenSessionOptions | test-only | pending | 1 | apps/vscode/test/kimi-runtime.test.ts |
| D1495 | B | export | apps/vscode | apps/vscode/src/runtime/legacy-approval.ts | LEGACY_APPROVAL_METADATA_KEY | internal-only | pending | - |  |
| D1496 | B | export | apps/vscode | apps/vscode/src/runtime/model-catalog-refresh.ts | ModelCatalogRefreshOptions | internal-only | pending | - |  |
| D1497 | B | export | apps/vscode | apps/vscode/src/runtime/reverse-rpc.ts | ReverseRpcEvent | internal-only | pending | - |  |
| D1498 | B | export | apps/vscode | apps/vscode/src/runtime/session-runtime.ts | PromptResult | internal-only | pending | - |  |
| D1499 | B | export | apps/vscode | apps/vscode/src/runtime/session-runtime.ts | SessionRuntimeOptions | internal-only | pending | - |  |
| D1500 | B | export | apps/vscode | apps/vscode/src/runtime/session-runtime.ts | toSdkPromptInput | internal-only | pending | - |  |
| D1501 | B | export | apps/vscode | apps/vscode/src/telemetry.ts | ExtensionTelemetryOptions | internal-only | pending | - |  |
| D1502 | B | export | apps/vscode | apps/vscode/src/utils/region.ts | ExtensionRegionOptions | internal-only | pending | - |  |
| D1503 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/DisplayBlocks.tsx | BriefBlockView | internal-only | pending | - |  |
| D1504 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/DisplayBlocks.tsx | DiffBlockView | internal-only | pending | - |  |
| D1505 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/DisplayBlocks.tsx | DisplayBlockView | internal-only | pending | - |  |
| D1506 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/DisplayBlocks.tsx | ShellBlockView | internal-only | pending | - |  |
| D1507 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/DisplayBlocks.tsx | TodoBlockView | internal-only | pending | - |  |
| D1508 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/MediaPreviewModal.tsx | ImagePlaceholder | internal-only | pending | - |  |
| D1509 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/MediaPreviewModal.tsx | StreamImagePreviewProps | internal-only | pending | - |  |
| D1510 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/alert-dialog.tsx | AlertDialogMedia | internal-only | pending | - |  |
| D1511 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/alert-dialog.tsx | AlertDialogOverlay | internal-only | pending | - |  |
| D1512 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/alert-dialog.tsx | AlertDialogPortal | internal-only | pending | - |  |
| D1513 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/alert-dialog.tsx | AlertDialogTrigger | internal-only | pending | - |  |
| D1514 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/badge.tsx | badgeVariants | internal-only | pending | - |  |
| D1515 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/button.tsx | buttonVariants | internal-only | pending | - |  |
| D1516 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dialog.tsx | DialogClose | internal-only | pending | - |  |
| D1517 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dialog.tsx | DialogOverlay | internal-only | pending | - |  |
| D1518 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dialog.tsx | DialogPortal | internal-only | pending | - |  |
| D1519 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dialog.tsx | DialogTrigger | internal-only | pending | - |  |
| D1520 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuCheckboxItem | internal-only | pending | - |  |
| D1521 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuGroup | internal-only | pending | - |  |
| D1522 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuPortal | internal-only | pending | - |  |
| D1523 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuRadioGroup | internal-only | pending | - |  |
| D1524 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuRadioItem | internal-only | pending | - |  |
| D1525 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuShortcut | internal-only | pending | - |  |
| D1526 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuSub | internal-only | pending | - |  |
| D1527 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuSubContent | internal-only | pending | - |  |
| D1528 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | DropdownMenuSubTrigger | internal-only | pending | - |  |
| D1529 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/popover.tsx | PopoverAnchor | internal-only | pending | - |  |
| D1530 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/popover.tsx | PopoverDescription | internal-only | pending | - |  |
| D1531 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/popover.tsx | PopoverHeader | internal-only | pending | - |  |
| D1532 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/popover.tsx | PopoverTitle | internal-only | pending | - |  |
| D1533 | B | export | apps/vscode | apps/vscode/webview-ui/src/components/ui/tooltip.tsx | TooltipProvider | internal-only | pending | - |  |
| D1534 | B | export | apps/vscode | apps/vscode/webview-ui/src/hooks/useAppInit.ts | AppInitState | internal-only | pending | - |  |
| D1535 | B | export | apps/vscode | apps/vscode/webview-ui/src/hooks/useAppInit.ts | AppStatus | test-only | pending | 1 | apps/vscode/test/app-init.test.ts |
| D1536 | B | export | apps/vscode | apps/vscode/webview-ui/src/hooks/useAppInit.ts | AppViewResolution | internal-only | pending | - |  |
| D1537 | B | export | apps/vscode | apps/vscode/webview-ui/src/hooks/useAppInit.ts | ConfigErrorStatus | internal-only | pending | - |  |
| D1538 | B | export | apps/vscode | apps/vscode/webview-ui/src/hooks/useWelcomeHint.tsx | WelcomeHint | internal-only | pending | - |  |
| D1539 | B | export | apps/vscode | apps/vscode/webview-ui/src/lib/media-utils.ts | getDataUriByteSize | internal-only | pending | - |  |
| D1540 | B | export | apps/vscode | apps/vscode/webview-ui/src/lib/media-utils.ts | MediaType | internal-only | pending | - |  |
| D1541 | B | export | apps/vscode | apps/vscode/webview-ui/src/lib/media-utils.ts | MediaValidationError | internal-only | pending | - |  |
| D1542 | A | export | apps/vscode | apps/vscode/webview-ui/src/services/config.ts | FILE_PICKER_CONFIG | unreferenced | rg-own-only | - |  |
| D1543 | B | export | packages/acp-server | packages/acp-server/src/live-output.ts | LIVE_OUTPUT_INTERVAL_MS | test-only | pending | 1 | packages/acp-server/test/live-output.test.ts |
| D1544 | B | export | packages/acp-server | packages/acp-server/src/live-output.ts | LIVE_OUTPUT_MAX_CHARS | test-only | pending | 1 | packages/acp-server/test/live-output.test.ts |
| D1545 | B | export | packages/acp-server | packages/acp-server/src/version.ts | AcpVersionSpec | internal-only | pending | - |  |
| D1546 | B | export | packages/acp-server | packages/acp-server/src/version.ts | CURRENT_VERSION | test-only | pending | 2 | apps/kimi-code/test/cli/update/native-swap.test.ts<br>packages/acp-server/test/initialize.test.ts |
| D1547 | B | export | packages/acp-server | packages/acp-server/src/version.ts | MIN_PROTOCOL_VERSION | test-only | pending | 1 | packages/acp-server/test/initialize.test.ts |
| D1548 | B | export | packages/app-client | packages/app-client/src/client/boot.ts | UseWorkspaceBoot | test-only | pending | 1 | packages/app-client/test/workspace-boot.test.ts |
| D1549 | B | export | packages/app-client | packages/app-client/src/client/boot.ts | WorkspaceBootDeps | test-only | pending | 1 | packages/app-client/test/workspace-boot.test.ts |
| D1550 | B | export | packages/app-client | packages/app-client/src/client/draftPromotion.ts | DraftPromotion | internal-only | pending | - |  |
| D1551 | A | export | packages/app-client | packages/app-client/src/client/promptPrediction.ts | PromptPredictionSuggestion | unreferenced | rg-own-only | - |  |
| D1552 | B | export | packages/app-client | packages/app-client/src/client/sendFailure.ts | SendFailureNotifierDeps | internal-only | pending | - |  |
| D1553 | B | export | packages/app-client | packages/app-client/src/client/sessionActions.ts | CompactRequestResult | internal-only | pending | - |  |
| D1554 | B | export | packages/app-client | packages/app-client/src/client/sessionActions.ts | SessionActionsDeps | internal-only | pending | - |  |
| D1555 | A | export | packages/app-client | packages/app-client/src/client/sessionActions.ts | UseSessionActions | unreferenced | rg-own-only | - |  |
| D1556 | B | export | packages/app-client | packages/app-client/src/client/sessionOccupancy.ts | confirmSessionOccupied | test-only | pending | 1 | packages/app-client/test/send-failure.test.ts |
| D1557 | B | export | packages/app-client | packages/app-client/src/client/sessionRoute.ts | SessionRouteDeps | internal-only | pending | - |  |
| D1558 | B | export | packages/app-client | packages/app-client/src/client/sessionSelection.ts | SessionSelectionDeps | internal-only | pending | - |  |
| D1559 | B | export | packages/app-client | packages/app-client/src/client/usePromptPipeline.ts | PromptPipelineDeps | internal-only | pending | - |  |
| D1560 | A | export | packages/app-client | packages/app-client/src/client/usePromptPipeline.ts | UsePromptPipeline | unreferenced | rg-own-only | - |  |
| D1561 | B | export | packages/app-client | packages/app-client/src/client/useTaskOutputStream.ts | UseTaskOutputStream | internal-only | pending | - |  |
| D1562 | B | export | packages/app-client | packages/app-client/src/lib/perfTracking.ts | SessionOpenBaseline | test-only | pending | 1 | packages/app-client/test/perf-tracking.test.ts |
| D1563 | B | export | packages/app-client | packages/app-client/src/panel/panelPersistence.ts | StoredPanelTab | internal-only | pending | - |  |
| D1564 | B | export | packages/app-components | packages/app-components/src/chat/retryPresentation.ts | cleanRetryErrorMessage | test-only | pending | 1 | packages/app-components/test/turnRetry.test.ts |
| D1565 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserActivity.ts | BrowserActionCategory | internal-only | pending | - |  |
| D1566 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserActivity.ts | BrowserActionCount | internal-only | pending | - |  |
| D1567 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserActivity.ts | BrowserActivityDigest | internal-only | pending | - |  |
| D1568 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserActivity.ts | BrowserActivityOptions | internal-only | pending | - |  |
| D1569 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserActivity.ts | BrowserOperationCount | internal-only | pending | - |  |
| D1570 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserRetries.ts | BrowserRetryFold | internal-only | pending | - |  |
| D1571 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserCandidateRow | internal-only | pending | - |  |
| D1572 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserChange | internal-only | pending | - |  |
| D1573 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserRestEntry | internal-only | pending | - |  |
| D1574 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserTableName | internal-only | pending | - |  |
| D1575 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserTabRow | internal-only | pending | - |  |
| D1576 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/browserToolView.ts | BrowserTextBlock | internal-only | pending | - |  |
| D1577 | B | export | packages/app-components | packages/app-components/src/chat/tool-calls/selectToolsTool.ts | SelectToolsResult | internal-only | pending | - |  |
| D1578 | B | export | packages/app-components | packages/app-components/src/composer/menuScroll.ts | ComposerMenuScrollOptions | internal-only | pending | - |  |
| D1579 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuDraft.ts | ModelMenuDraft | test-only | pending | 1 | packages/app-components/test/composerModelMenuDraft.test.ts |
| D1580 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | AnchoredFlyoutInput | internal-only | pending | - |  |
| D1581 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | AnchoredFlyoutPosition | internal-only | pending | - |  |
| D1582 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | MODEL_MENU_MAX_HEIGHT | internal-only | pending | - |  |
| D1583 | A | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | MODEL_MENU_TWO_LINE_ROW_HEIGHT | unreferenced | rg-own-only | - |  |
| D1584 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | SUBMENU_GAP | internal-only | pending | - |  |
| D1585 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuLayout.ts | VIEWPORT_EDGE_GAP | internal-only | pending | - |  |
| D1586 | B | export | packages/app-components | packages/app-components/src/composer/modelMenuShared.ts | SearchHighlightPart | internal-only | pending | - |  |
| D1587 | B | export | packages/app-components | packages/app-components/src/lib/fileStaleness.ts | turnFileEditCounts | test-only | pending | 1 | packages/app-components/test/fileStaleness.test.ts |
| D1588 | B | export | packages/app-components | packages/app-components/src/settings/defaultToolsCatalog.ts | DefaultToolGroup | internal-only | pending | - |  |
| D1589 | B | export | packages/app-components | packages/app-components/src/settings/fontSettingsLabels.ts | FontChipOrigin | internal-only | pending | - |  |
| D1590 | B | export | packages/app-components | packages/app-components/src/settings/terminalPreviewScreen.ts | TerminalPreviewScreen | internal-only | pending | - |  |
| D1591 | B | export | packages/app-components | packages/app-components/src/settings/usePluginCapabilityGuides.ts | PluginGuideEntry | internal-only | pending | - |  |
| D1592 | B | export | packages/app-components | packages/app-components/src/sidebar/groupScopedProps.ts | ACTIVE_SESSION_IN_OTHER_GROUP | test-only | pending | 1 | packages/app-components/test/groupScopedProps.test.ts |
| D1593 | B | export | packages/app-components | packages/app-components/src/sidebar/groupScopedProps.ts | GroupRecordScoper | internal-only | pending | - |  |
| D1594 | B | export | packages/app-components | packages/app-components/src/sidebar/groupScopedProps.ts | SessionGroupLike | test-only | pending | 1 | packages/app-components/test/groupScopedProps.test.ts |
| D1595 | B | export | packages/app-composer | packages/app-composer/src/runtime/composerPlaceholder.ts | ComposerPlaceholderBox | internal-only | pending | - |  |
| D1596 | B | export | packages/app-composer | packages/app-composer/src/runtime/composerPlaceholder.ts | ComposerPlaceholderLayout | internal-only | pending | - |  |
| D1597 | B | export | packages/app-composer | packages/app-composer/src/runtime/composerPlaceholder.ts | ComposerPlaceholderRect | internal-only | pending | - |  |
| D1598 | B | export | packages/app-composer | packages/app-composer/src/runtime/plugins.ts | attachmentErrorDecorations | test-only | pending | 1 | packages/app-composer/test/runtime/composer-editor.test.ts |
| D1599 | B | export | packages/app-composer | packages/app-composer/src/runtime/plugins.ts | createAttachmentErrorDecorations | internal-only | pending | - |  |
| D1600 | B | export | packages/app-composer | packages/app-composer/src/runtime/plugins.ts | createLeadingSlashCommandDecorations | test-only | pending | 1 | packages/app-composer/test/runtime/composer-editor.test.ts |
| D1601 | B | export | packages/app-composer | packages/app-composer/src/runtime/plugins.ts | leadingSlashCommandDecorations | test-only | pending | 1 | packages/app-composer/test/runtime/composer-editor.test.ts |
| D1602 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModeKind | internal-only | pending | - |  |
| D1603 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModePillBox | internal-only | pending | - |  |
| D1604 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModePillLane | internal-only | pending | - |  |
| D1605 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModePillLayout | internal-only | pending | - |  |
| D1606 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModePillMetrics | internal-only | pending | - |  |
| D1607 | B | export | packages/app-composer | packages/app-composer/src/runtime/workModePill.ts | WorkModePillRect | internal-only | pending | - |  |
| D1608 | B | export | packages/app-composer | packages/app-composer/src/transcript/snapshotBlocks.ts | ComposerRenderBlock | internal-only | pending | - |  |
| D1609 | B | export | packages/app-markdown | packages/app-markdown/src/lib/clipboard.ts | copyCodeBlockFallback | user-state | pending | 2 | packages/app-markdown/src/lib/clipboard.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1610 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeFences.ts | CodeFence | internal-only | pending | - |  |
| D1611 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeFences.ts | MarkdownSegment | internal-only | pending | - |  |
| D1612 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeFences.ts | splitDiffFences | user-state | pending | 2 | packages/app-markdown/src/lib/textScanning.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1613 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codePreview.ts | isMarkdownCodeHeader | user-state | pending | 2 | packages/app-markdown/src/lib/codePreview.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1614 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codePreview.ts | markdownFenceSources | user-state | pending | 2 | packages/app-markdown/src/lib/codePreview.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1615 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTheme.ts | MARKDOWN_CODE_THEME | user-state | pending | 1 | packages/app-markdown/src/Markdown.vue |
| D1616 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTheme.ts | MARKDOWN_CODE_THEME_DARK | user-state | pending | 1 | packages/app-markdown/src/Markdown.vue |
| D1617 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTheme.ts | MARKDOWN_CODE_THEME_DEFINITION | test-only | pending | 1 | apps/desktop/tests/renderer/markdownCodeTheme.test.ts |
| D1618 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTooltip.ts | ensureCodeTooltip | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1619 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTooltip.ts | hideCodeTooltipIfAnchorGone | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1620 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeTooltip.ts | hideCodeTooltipIfAnchorWithin | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1621 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | applyCodeBlockState | test-only | pending | 1 | packages/app-markdown/src/lib/codeWrap.test.ts |
| D1622 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CODE_BLOCK_UNSAFE_CSS | user-state | pending | 1 | packages/app-markdown/src/Markdown.vue |
| D1623 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CODE_NUMS_CLASS | test-only | pending | 1 | packages/app-markdown/src/lib/codeWrap.test.ts |
| D1624 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CODE_NUMS_TOGGLE_CLASS | test-only | pending | 1 | packages/app-markdown/src/lib/codeWrap.test.ts |
| D1625 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CODE_WRAP_CLASS | test-only | pending | 1 | packages/app-markdown/src/lib/codeWrap.test.ts |
| D1626 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CODE_WRAP_TOGGLE_CLASS | test-only | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/MarkdownCodeWrap.test.ts |
| D1627 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | CodeBlockToggleLabels | user-state | pending | 1 | packages/app-markdown/src/Markdown.vue |
| D1628 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | diffWrapKeys | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1629 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | ensureCodeBlockToggles | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1630 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | ensureCodeCopyTooltip | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1631 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | pruneWrapKeys | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1632 | B | export | packages/app-markdown | packages/app-markdown/src/lib/codeWrap.ts | toggleWrapIndex | user-state | pending | 2 | packages/app-markdown/src/lib/codeWrap.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1633 | B | export | packages/app-markdown | packages/app-markdown/src/lib/frontmatter.ts | FrontmatterSplit | internal-only | pending | - |  |
| D1634 | B | export | packages/app-markdown | packages/app-markdown/src/lib/frontmatterMetadata.ts | FrontmatterEntry | internal-only | pending | - |  |
| D1635 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | createMarkdownImageSizes | user-state | pending | 2 | packages/app-markdown/src/lib/imageSizes.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1636 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | IMAGE_PLACEHOLDER | internal-only | pending | - |  |
| D1637 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | ImageSize | user-state | pending | 2 | packages/app-markdown/src/lib/imageSizes.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1638 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | ImageSizeInfo | internal-only | pending | - |  |
| D1639 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | MarkdownImageSizes | internal-only | pending | - |  |
| D1640 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | pendingImageIndex | user-state | pending | 2 | packages/app-markdown/src/lib/imageSizes.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1641 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSizes.ts | pendingImageSrc | user-state | pending | 2 | packages/app-markdown/src/lib/imageSizes.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1642 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSources.ts | imageSources | user-state | pending | 3 | packages/app-markdown/src/lib/textScanning.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1643 | B | export | packages/app-markdown | packages/app-markdown/src/lib/imageSources.ts | rewriteImageSources | user-state | pending | 2 | packages/app-markdown/src/lib/textScanning.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1644 | B | export | packages/app-markdown | packages/app-markdown/src/lib/inlineMath.ts | configureMarkdownIt | user-state | pending | 2 | packages/app-markdown/src/lib/inlineMath.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1645 | B | export | packages/app-markdown | packages/app-markdown/src/lib/inlineMath.ts | createInlineMathMatcher | user-state | pending | 2 | packages/app-markdown/src/lib/inlineMath.test.ts<br>packages/app-markdown/src/lib/textScanning.test.ts |
| D1646 | B | export | packages/app-markdown | packages/app-markdown/src/lib/inlineMath.ts | InlineMathMatch | internal-only | pending | - |  |
| D1647 | B | export | packages/app-markdown | packages/app-markdown/src/lib/inlineMath.ts | InlineMathMatcher | internal-only | pending | - |  |
| D1648 | B | export | packages/app-markdown | packages/app-markdown/src/lib/inlineMath.ts | mathInlineRule | test-only | pending | 1 | packages/app-markdown/src/lib/inlineMath.test.ts |
| D1649 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkTooltip.ts | ensureLinkTooltip | user-state | pending | 3 | apps/desktop/tests/renderer/panel-expanded-escape.test.ts<br>packages/app-markdown/src/lib/linkTooltip.test.ts |
| D1650 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkTooltip.ts | hideLinkTooltipIfAnchorWithin | user-state | pending | 3 | apps/desktop/tests/renderer/panel-expanded-escape.test.ts<br>packages/app-markdown/src/lib/linkTooltip.test.ts |
| D1651 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkTooltip.ts | linkTooltipAnchorOf | test-only | pending | 1 | packages/app-markdown/src/lib/linkTooltip.test.ts |
| D1652 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkTooltip.ts | LinkTooltipHost | test-only | pending | 1 | packages/app-markdown/src/lib/linkTooltip.test.ts |
| D1653 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkTooltip.ts | syncLinkTooltipWithAnchor | user-state | pending | 2 | packages/app-markdown/src/lib/linkTooltip.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1654 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkUrl.ts | LinkUrlParts | internal-only | pending | - |  |
| D1655 | B | export | packages/app-markdown | packages/app-markdown/src/lib/linkUrl.ts | registeredDomain | test-only | pending | 1 | packages/app-markdown/src/lib/linkUrl.test.ts |
| D1656 | B | export | packages/app-markdown | packages/app-markdown/src/lib/listMarkerWidth.ts | listMarkerWidth | user-state | pending | 3 | packages/app-markdown/src/lib/listMarkerWidth.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1657 | B | export | packages/app-markdown | packages/app-markdown/src/lib/localHtmlLinks.ts | localFilePreviewPath | user-state | pending | 2 | packages/app-markdown/src/lib/localHtmlLinks.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1658 | B | export | packages/app-markdown | packages/app-markdown/src/lib/localHtmlLinks.ts | localHtmlFileUrl | user-state | pending | 2 | packages/app-markdown/src/lib/localHtmlLinks.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1659 | B | export | packages/app-markdown | packages/app-markdown/src/lib/markdownPerformance.ts | markdownRenderPlan | user-state | pending | 2 | packages/app-markdown/src/lib/textScanning.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1660 | B | export | packages/app-markdown | packages/app-markdown/src/lib/markdownPerformance.ts | MarkdownRenderPlan | internal-only | pending | - |  |
| D1661 | B | export | packages/app-markdown | packages/app-markdown/src/lib/markdownWorkers.ts | ensureMarkdownWorkers | user-state | pending | 9 | packages/app-markdown/src/lib/markdownWorkers.test.ts<br>packages/app-markdown/src/Markdown.test.ts |
| D1662 | B | export | packages/app-markdown | packages/app-markdown/src/lib/streamingLinkGuard.ts | streamingLinkAction | user-state | pending | 2 | packages/app-markdown/src/lib/streamingLinkGuard.test.ts<br>packages/app-markdown/src/Markdown.vue |
| D1663 | B | export | packages/app-markdown | packages/app-markdown/src/lib/streamingLinkGuard.ts | StreamingLinkAction | internal-only | pending | - |  |
| D1664 | B | export | packages/app-markdown | packages/app-markdown/src/lib/tableSource.ts | markdownTableSources | user-state | pending | 3 | packages/app-markdown/src/lib/tableSelection.test.ts<br>packages/app-markdown/src/lib/tableSource.test.ts |
| D1665 | B | export | packages/app-ui | packages/app-ui/src/lib/selectMenu.ts | SelectMenuAnchor | internal-only | pending | - |  |
| D1666 | B | export | packages/app-ui | packages/app-ui/src/lib/selectMenu.ts | SelectMenuLayout | internal-only | pending | - |  |
| D1667 | A | export | packages/kap-server | packages/kap-server/src/lib/fileLaunch.ts | getAvailableOpenInApps | unreferenced | rg-own-only | - |  |
| D1668 | B | export | packages/kap-server | packages/kap-server/src/lib/fileLaunch.ts | LaunchCommand | internal-only | pending | - |  |
| D1669 | B | export | packages/kap-server | packages/kap-server/src/lib/fileLaunch.ts | OpenInAppOptions | internal-only | pending | - |  |
| D1670 | B | export | packages/kap-server | packages/kap-server/src/lib/promptMedia.ts | EnvironmentMediaTargets | internal-only | pending | - |  |
| D1671 | B | export | packages/kap-server | packages/kap-server/src/lib/promptMedia.ts | PromptAttachmentsTarget | test-only | pending | 1 | packages/kap-server/test/lib/promptMedia.test.ts |
| D1672 | B | export | packages/kap-server | packages/kap-server/src/lib/promptMedia.ts | ResolvePromptMediaOptions | internal-only | pending | - |  |
| D1673 | B | export | packages/kap-server | packages/kap-server/src/lib/requestLog.ts | RequestLogger | internal-only | pending | - |  |
| D1674 | B | export | packages/kap-server | packages/kap-server/src/middleware/auth.ts | AuthHookOptions | internal-only | pending | - |  |
| D1675 | B | export | packages/kap-server | packages/kap-server/src/middleware/defineRoute.ts | assertStrictRequestSchema | internal-only | pending | - |  |
| D1676 | B | export | packages/kap-server | packages/kap-server/src/middleware/defineRoute.ts | DefineRouteOptions | internal-only | pending | - |  |
| D1677 | B | export | packages/kap-server | packages/kap-server/src/middleware/defineRoute.ts | UnknownKeysMode | internal-only | pending | - |  |
| D1678 | B | export | packages/kap-server | packages/kap-server/src/middleware/defineRoute.ts | unknownKeysModeOf | internal-only | pending | - |  |
| D1679 | B | export | packages/kap-server | packages/kap-server/src/middleware/hostnames.ts | formatHostErrorMessage | test-only | pending | 1 | packages/kap-server/test/hostnames.test.ts |
| D1680 | B | export | packages/kap-server | packages/kap-server/src/middleware/hostnames.ts | HostCheck | internal-only | pending | - |  |
| D1681 | B | export | packages/kap-server | packages/kap-server/src/middleware/hostnames.ts | HostCheckOptions | internal-only | pending | - |  |
| D1682 | B | export | packages/kap-server | packages/kap-server/src/middleware/hostnames.ts | isAllowedHost | test-only | pending | 1 | packages/kap-server/test/hostnames.test.ts |
| D1683 | B | export | packages/kap-server | packages/kap-server/src/middleware/origin.ts | OriginHookOptions | internal-only | pending | - |  |
| D1684 | B | export | packages/kap-server | packages/kap-server/src/middleware/origin.ts | originHost | test-only | pending | 1 | packages/kap-server/test/origin.test.ts |
| D1685 | B | export | packages/kap-server | packages/kap-server/src/middleware/rateLimit.ts | AuthFailureLimiterOptions | internal-only | pending | - |  |
| D1686 | A | export | packages/kap-server | packages/kap-server/src/middleware/schema.ts | buildRouteSchema | unreferenced | rg-own-only | - |  |
| D1687 | B | export | packages/kap-server | packages/kap-server/src/middleware/schema.ts | envelopeJsonSchema | internal-only | pending | - |  |
| D1688 | B | export | packages/kap-server | packages/kap-server/src/middleware/schema.ts | outputJsonSchema | internal-only | pending | - |  |
| D1689 | B | export | packages/kap-server | packages/kap-server/src/middleware/schema.ts | RouteSchemaOptions | internal-only | pending | - |  |
| D1690 | B | export | packages/kap-server | packages/kap-server/src/middleware/securityHeaders.ts | SecurityHeadersOptions | internal-only | pending | - |  |
| D1691 | B | export | packages/kap-server | packages/kap-server/src/requestLogging.ts | extractEnvelopeCode | test-only | pending | 1 | packages/kap-server/test/requestLogging.test.ts |
| D1692 | B | export | packages/kap-server | packages/kap-server/src/routes/action-dispatch.ts | ActionHandler | internal-only | pending | - |  |
| D1693 | B | export | packages/kap-server | packages/kap-server/src/routes/action-dispatch.ts | actionNames | internal-only | pending | - |  |
| D1694 | B | export | packages/kap-server | packages/kap-server/src/routes/action-suffix.ts | ActionSuffixParse | internal-only | pending | - |  |
| D1695 | B | export | packages/kap-server | packages/kap-server/src/routes/action-suffix.ts | ParseActionSuffixOptions | internal-only | pending | - |  |
| D1696 | B | export | packages/kap-server | packages/kap-server/src/routes/context.ts | splitSystemPromptParts | test-only | pending | 1 | packages/kap-server/test/context.test.ts |
| D1697 | B | export | packages/kap-server | packages/kap-server/src/routes/feishu.ts | FEISHU_UNPROCESSED_STATUS | test-only | pending | 1 | packages/kap-server/test/superagentFeishu.test.ts |
| D1698 | B | export | packages/kap-server | packages/kap-server/src/routes/feishu.ts | FEISHU_UNSIGNED_WARNING | test-only | pending | 1 | packages/kap-server/test/superagentFeishu.test.ts |
| D1699 | B | export | packages/kap-server | packages/kap-server/src/routes/feishu.ts | FeishuRouteHost | internal-only | pending | - |  |
| D1700 | B | export | packages/kap-server | packages/kap-server/src/routes/feishu.ts | FeishuRouteOptions | test-only | pending | 1 | packages/kap-server/test/superagentFeishu.test.ts |
| D1701 | B | export | packages/kap-server | packages/kap-server/src/routes/mcpManagement.ts | registerMcpAuthCompleteRoute | internal-only | pending | - |  |
| D1702 | B | export | packages/kap-server | packages/kap-server/src/routes/prompts.ts | projectPromptSnapshot | test-only | pending | 1 | packages/kap-server/test/prompts.test.ts |
| D1703 | B | export | packages/kap-server | packages/kap-server/src/routes/prompts.ts | watchPromptSettlements | test-only | pending | 1 | packages/kap-server/test/prompts.test.ts |
| D1704 | B | export | packages/kap-server | packages/kap-server/src/routes/registerApiV1Routes.ts | RegisterApiV1RoutesOptions | internal-only | pending | - |  |
| D1705 | B | export | packages/kap-server | packages/kap-server/src/routes/sessionList.ts | mapSessionActivity | test-only | pending | 1 | packages/kap-server/test/sessionList.test.ts |
| D1706 | B | export | packages/kap-server | packages/kap-server/src/routes/sessions.ts | resolveSessionFacts | internal-only | pending | - |  |
| D1707 | B | export | packages/kap-server | packages/kap-server/src/routes/sessionsAcrossHosts.ts | SessionsAcrossHostsOptions | internal-only | pending | - |  |
| D1708 | B | export | packages/kap-server | packages/kap-server/src/routes/shutdown.ts | ShutdownRouteOptions | internal-only | pending | - |  |
| D1709 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | formatSuperAgentSnapshotEvent | test-only | pending | 1 | packages/kap-server/test/superagent.test.ts |
| D1710 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SUPERAGENT_SNAPSHOT_EVENT | test-only | pending | 1 | packages/kap-server/test/superagent.test.ts |
| D1711 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SUPERAGENT_SNAPSHOT_TICKET_LIMIT | test-only | pending | 2 | packages/kap-server/test/superagent.test.ts<br>packages/kap-server/test/superagentWs.test.ts |
| D1712 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SuperAgentRouteOptions | internal-only | pending | - |  |
| D1713 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SuperAgentSnapshotSource | internal-only | pending | - |  |
| D1714 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SuperAgentSnapshotTicket | internal-only | pending | - |  |
| D1715 | B | export | packages/kap-server | packages/kap-server/src/routes/superagent.ts | SuperAgentStartLogger | internal-only | pending | - |  |
| D1716 | B | export | packages/kap-server | packages/kap-server/src/routes/transcript.ts | TranscriptRouteDeps | internal-only | pending | - |  |
| D1717 | B | export | packages/kap-server | packages/kap-server/src/routes/workspaces.ts | toWireWorkspace | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1718 | B | export | packages/kap-server | packages/kap-server/src/search/docs.ts | TurnOpener | internal-only | pending | - |  |
| D1719 | B | export | packages/kap-server | packages/kap-server/src/search/indexCore.ts | CoreLifecycleState | internal-only | pending | - |  |
| D1720 | B | export | packages/kap-server | packages/kap-server/src/search/indexCore.ts | SearchCoreOptions | internal-only | pending | - |  |
| D1721 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | boundaryWidth | internal-only | pending | - |  |
| D1722 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | compareRows | internal-only | pending | - |  |
| D1723 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | DecodedPage | internal-only | pending | - |  |
| D1724 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | RowTopK | internal-only | pending | - |  |
| D1725 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | SortBoundary | internal-only | pending | - |  |
| D1726 | B | export | packages/kap-server | packages/kap-server/src/search/match.ts | tokenFingerprint | internal-only | pending | - |  |
| D1727 | B | export | packages/kap-server | packages/kap-server/src/search/searchService.ts | InlineSearchBackend | test-only | pending | 1 | packages/kap-server/test/search/searchService.test.ts |
| D1728 | B | export | packages/kap-server | packages/kap-server/src/search/searchService.ts | SearchBackend | test-only | pending | 1 | packages/kap-server/test/search/searchService.test.ts |
| D1729 | B | export | packages/kap-server | packages/kap-server/src/search/snippet.ts | snippetTerms | internal-only | pending | - |  |
| D1730 | B | export | packages/kap-server | packages/kap-server/src/search/wireExtract.ts | ExtractedWireMessage | internal-only | pending | - |  |
| D1731 | B | export | packages/kap-server | packages/kap-server/src/search/wireExtract.ts | WireLineAnalysis | internal-only | pending | - |  |
| D1732 | B | export | packages/kap-server | packages/kap-server/src/search/worker/host.ts | SearchWorkerErrorCode | internal-only | pending | - |  |
| D1733 | B | export | packages/kap-server | packages/kap-server/src/search/worker/host.ts | SearchWorkerHostOptions | internal-only | pending | - |  |
| D1734 | B | export | packages/kap-server | packages/kap-server/src/search/worker/protocol.ts | SearchWorkerControlMessage | internal-only | pending | - |  |
| D1735 | B | export | packages/kap-server | packages/kap-server/src/services/auth/privateFiles.ts | PrivateFileTooPermissiveError | test-only | pending | 1 | packages/kap-server/test/authTokenStore.test.ts |
| D1736 | B | export | packages/kap-server | packages/kap-server/src/services/config/configChangedPublisher.ts | ConfigChangedPublisher | internal-only | pending | - |  |
| D1737 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeed.ts | ConversationListener | internal-only | pending | - |  |
| D1738 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeedHelpers.ts | CONVERSATION_PAGE_BYTES | internal-only | pending | - |  |
| D1739 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeedHelpers.ts | CONVERSATION_PAGE_ENVELOPE_BYTES | internal-only | pending | - |  |
| D1740 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeedHelpers.ts | emitTurnUpdates | internal-only | pending | - |  |
| D1741 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeedHelpers.ts | headerOf | test-only | pending | 3 | apps/kimi-code/test/tui/components/chrome/welcome.test.ts<br>apps/kimi-code/test/tui/components/dialogs/compaction.test.ts |
| D1742 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFeedHelpers.ts | turnBytes | internal-only | pending | - |  |
| D1743 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFold.ts | applyMessage | test-only | pending | 1 | packages/kap-server/test/services/conversation.test.ts |
| D1744 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFold.ts | StepTrack | internal-only | pending | - |  |
| D1745 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFold.ts | ToolTrack | internal-only | pending | - |  |
| D1746 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationFold.ts | turnEndOf | internal-only | pending | - |  |
| D1747 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/conversationService.ts | ConversationFeedCreated | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1748 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/externalSessionWatcher.ts | ExternalConversationFeed | internal-only | pending | - |  |
| D1749 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/externalSessionWatcher.ts | ExternalFeedStateEvent | internal-only | pending | - |  |
| D1750 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/externalSessionWatcher.ts | ExternalSessionFacts | internal-only | pending | - |  |
| D1751 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/taskNotifications.ts | TaskAnswer | internal-only | pending | - |  |
| D1752 | B | export | packages/kap-server | packages/kap-server/src/services/conversation/taskNotifications.ts | TaskNotificationOutput | internal-only | pending | - |  |
| D1753 | B | export | packages/kap-server | packages/kap-server/src/services/feedback/feedbackService.ts | FEEDBACK_PART_TIMEOUT_MS | test-only | pending | 1 | packages/kap-server/test/feedback.e2e.test.ts |
| D1754 | B | export | packages/kap-server | packages/kap-server/src/services/feedback/feedbackService.ts | FeedbackProxyDispatcher | internal-only | pending | - |  |
| D1755 | B | export | packages/kap-server | packages/kap-server/src/services/feedback/feedbackService.ts | FeedbackUploadFailure | internal-only | pending | - |  |
| D1756 | B | export | packages/kap-server | packages/kap-server/src/services/feedback/feedbackService.ts | FeedbackUploadStage | internal-only | pending | - |  |
| D1757 | B | export | packages/kap-server | packages/kap-server/src/services/goalQueue/goalQueueStore.ts | MAX_GOAL_QUEUE_OBJECTIVE_LENGTH | test-only | pending | 1 | packages/kap-server/test/goalQueue.test.ts |
| D1758 | B | export | packages/kap-server | packages/kap-server/src/services/guiStore/guiStoreService.ts | GuiStoreLogger | internal-only | pending | - |  |
| D1759 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostBridgeManager.ts | HostInfo | internal-only | pending | - |  |
| D1760 | A | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | findOnHosts | unreferenced | rg-own-only | - |  |
| D1761 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | HOST_PROJECTS_TIMEOUT_MS | test-only | pending | 1 | packages/kap-server/test/hostAggregation.test.ts |
| D1762 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | HostCollection | internal-only | pending | - |  |
| D1763 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | HostLookup | internal-only | pending | - |  |
| D1764 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | HostQuery | internal-only | pending | - |  |
| D1765 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostFanout.ts | HostSource | internal-only | pending | - |  |
| D1766 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostProviders.ts | SharedProviders | internal-only | pending | - |  |
| D1767 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostProxy.ts | HostProxyTarget | internal-only | pending | - |  |
| D1768 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostProxy.ts | upstreamHeaders | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1769 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/hostSession.ts | HostRequestFailure | internal-only | pending | - |  |
| D1770 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshConfigHosts.ts | SshConfigHost | internal-only | pending | - |  |
| D1771 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshConfigHosts.ts | SshConfigHosts | internal-only | pending | - |  |
| D1772 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | appendStderrTail | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1773 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | checkBootstrapOutput | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1774 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | classifySshFailure | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1775 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | HostConnectFailure | internal-only | pending | - |  |
| D1776 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | HostStatus | internal-only | pending | - |  |
| D1777 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | remoteBinCommand | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1778 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | remoteKimiCommand | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1779 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | SSH_BOOTSTRAP_MAX_BYTES | internal-only | pending | - |  |
| D1780 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | SSH_STDERR_TAIL_CHARS | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1781 | B | export | packages/kap-server | packages/kap-server/src/services/hosts/sshKapBridge.ts | SshKapBridgeOptions | internal-only | pending | - |  |
| D1782 | B | export | packages/kap-server | packages/kap-server/src/services/legacyStatus/legacyStatus.ts | isMissingConfiguredModel | test-only | pending | 1 | packages/kap-server/test/services/legacyStatus.test.ts |
| D1783 | B | export | packages/kap-server | packages/kap-server/src/services/legacyStatus/legacyStatus.ts | LegacyStatusSnapshot | internal-only | pending | - |  |
| D1784 | B | export | packages/kap-server | packages/kap-server/src/services/messages/messageHistory.ts | loadMessageHistory | internal-only | pending | - |  |
| D1785 | B | export | packages/kap-server | packages/kap-server/src/services/messages/messageHistory.ts | MessageListQuery | internal-only | pending | - |  |
| D1786 | B | export | packages/kap-server | packages/kap-server/src/services/sessionIdleReaper.ts | DEFAULT_SESSION_IDLE_RECLAIM_MS | test-only | pending | 1 | packages/kap-server/test/sessionIdleReaper.test.ts |
| D1787 | B | export | packages/kap-server | packages/kap-server/src/services/sessionIdleReaper.ts | SESSION_IDLE_RECLAIM_ENV | test-only | pending | 1 | packages/kap-server/test/sessionIdleReaper.test.ts |
| D1788 | B | export | packages/kap-server | packages/kap-server/src/services/sessionRating.ts | ServerSessionRatingOptions | internal-only | pending | - |  |
| D1789 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorFrameLookup | internal-only | pending | - |  |
| D1790 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorLookups | internal-only | pending | - |  |
| D1791 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorMaxOrdinalLookup | internal-only | pending | - |  |
| D1792 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorPlanRevisionKey | internal-only | pending | - |  |
| D1793 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorPromptLookup | internal-only | pending | - |  |
| D1794 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorStepOrdinalLookup | internal-only | pending | - |  |
| D1795 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorToolFrameLookup | internal-only | pending | - |  |
| D1796 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ProjectorTurnLookup | internal-only | pending | - |  |
| D1797 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/coreEventMap.ts | ToolFrameRecord | internal-only | pending | - |  |
| D1798 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | healTurnOps | test-only | pending | 1 | packages/kap-server/test/services/transcript.test.ts |
| D1799 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | snapshotToOps | test-only | pending | 1 | packages/kap-server/test/services/transcript.test.ts |
| D1800 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | snapshotTurnOps | internal-only | pending | - |  |
| D1801 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | TRANSCRIPT_OPS_JOURNAL_CAPACITY | test-only | pending | 1 | packages/kap-server/test/services/transcript.test.ts |
| D1802 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | TranscriptOpsCatchup | internal-only | pending | - |  |
| D1803 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/transcriptService.ts | TranscriptServiceDeps | internal-only | pending | - |  |
| D1804 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/wireCache.ts | WireRecordCacheOptions | internal-only | pending | - |  |
| D1805 | B | export | packages/kap-server | packages/kap-server/src/services/transcript/wireProjection.ts | ColdProjectionQuery | internal-only | pending | - |  |
| D1806 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/document.ts | diffUiPreferences | internal-only | pending | - |  |
| D1807 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/document.ts | UiPreferenceOrigin | internal-only | pending | - |  |
| D1808 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/document.ts | UiPreferencesImport | internal-only | pending | - |  |
| D1809 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/document.ts | UiPreferencesWrite | internal-only | pending | - |  |
| D1810 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/uiPreferencesStore.ts | UI_PREFERENCES_FILE_NAME | internal-only | pending | - |  |
| D1811 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/uiPreferencesStore.ts | UI_PREFERENCES_SCOPE | internal-only | pending | - |  |
| D1812 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/uiPreferencesStore.ts | UiPreferencesChangedEvent | internal-only | pending | - |  |
| D1813 | B | export | packages/kap-server | packages/kap-server/src/services/uiPreferences/uiPreferencesStore.ts | UiPreferencesStoreOptions | internal-only | pending | - |  |
| D1814 | B | export | packages/kap-server | packages/kap-server/src/transport/errors.ts | UnmappedCodeReporter | internal-only | pending | - |  |
| D1815 | B | export | packages/kap-server | packages/kap-server/src/transport/serviceDispatcherRoutes.ts | ServiceDispatcherRouteOptions | internal-only | pending | - |  |
| D1816 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | attachRpcStream | test-only | pending | 1 | packages/kap-server/test/hosts.test.ts |
| D1817 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcHttpCancelFrame | internal-only | pending | - |  |
| D1818 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcHttpRequestFrame | internal-only | pending | - |  |
| D1819 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcHttpResponseFrame | internal-only | pending | - |  |
| D1820 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcStreamOptions | internal-only | pending | - |  |
| D1821 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcWsCloseFrame | internal-only | pending | - |  |
| D1822 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcWsMessageFrame | internal-only | pending | - |  |
| D1823 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | RpcWsOpenFrame | internal-only | pending | - |  |
| D1824 | B | export | packages/kap-server | packages/kap-server/src/transport/stdioRpc.ts | selectRpcWsServer | test-only | pending | 1 | packages/kap-server/test/superagentWsSocket.test.ts |
| D1825 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/debug/registerWsDebug.ts | RegisterWsDebugOptions | internal-only | pending | - |  |
| D1826 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/debug/wsConnectionDebug.ts | WsConnectionDebugOptions | internal-only | pending | - |  |
| D1827 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | formatSuperAgentAttentionFrame | test-only | pending | 1 | packages/kap-server/test/superagentWs.test.ts |
| D1828 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | formatSuperAgentSnapshotFrame | test-only | pending | 1 | packages/kap-server/test/superagentWs.test.ts |
| D1829 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | formatSuperAgentUnavailableFrame | test-only | pending | 1 | packages/kap-server/test/superagentWs.test.ts |
| D1830 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | RegisterWsSuperagentOptions | internal-only | pending | - |  |
| D1831 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_PONG_FRAME | internal-only | pending | - |  |
| D1832 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_WS_DEFER_BUFFERED_BYTES | internal-only | pending | - |  |
| D1833 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_WS_HEARTBEAT_INTERVAL_MS | test-only | pending | 1 | packages/kap-server/test/superagentWs.test.ts |
| D1834 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_WS_IDLE_TIMEOUT_MS | test-only | pending | 1 | packages/kap-server/test/superagentWs.test.ts |
| D1835 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_WS_MAX_BUFFERED_BYTES | internal-only | pending | - |  |
| D1836 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SUPERAGENT_WS_UNAVAILABLE_CLOSE_CODE | internal-only | pending | - |  |
| D1837 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SuperAgentAttentionFrame | internal-only | pending | - |  |
| D1838 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SuperAgentAttentionFrameData | internal-only | pending | - |  |
| D1839 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SuperAgentPongFrame | internal-only | pending | - |  |
| D1840 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SuperAgentSnapshotFrame | internal-only | pending | - |  |
| D1841 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/superagent/registerWsSuperagent.ts | SuperAgentUnavailableFrame | internal-only | pending | - |  |
| D1842 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | AgentCreatedEvent | internal-only | pending | - |  |
| D1843 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | AgentDisposedEvent | internal-only | pending | - |  |
| D1844 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | HostChangedEvent | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1845 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | isVolatileEventType | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1846 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | ModelCatalogRefreshChange | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1847 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | ModelCatalogRefreshFailure | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1848 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | ModelCatalogRetiredDefault | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1849 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | SessionRestoredEvent | internal-only | pending | - |  |
| D1850 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | TaskLifecycleStatus | internal-only | pending | - |  |
| D1851 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | UiPreferencesGlobalEvent | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1852 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | VOLATILE_EVENT_TYPES | internal-only | pending | - |  |
| D1853 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/events.ts | VolatileEventType | internal-only | pending | - |  |
| D1854 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/protocol.ts | PingFrame | internal-only | pending | - |  |
| D1855 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/registerWsV1.ts | RegisterWsV1Options | internal-only | pending | - |  |
| D1856 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/sessionAgentFeed.ts | AgentFeedSend | internal-only | pending | - |  |
| D1857 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/sessionAgentFeed.ts | SessionAgentFeed | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1858 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/sessionAgentFeed.ts | USAGE_FRAME_INTERVAL_MS | user-state | pending | 1 | .upstream/PLAYBOOK.md |
| D1859 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts | EventEnvelope | test-only | pending | 1 | packages/kap-server/test/sessionEventBroadcaster.test.ts |
| D1860 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/sessionTaskFeed.ts | SessionTaskFeed | user-state | pending | 2 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts<br>packages/kap-server/test/sessionTaskFeed.test.ts |
| D1861 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/taskRequests.ts | TaskRequestSink | internal-only | pending | - |  |
| D1862 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/taskRequests.ts | TaskSourceResult | internal-only | pending | - |  |
| D1863 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/taskState.ts | toTaskMessage | user-state | pending | 1 | packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts |
| D1864 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/wsConnectionV1.ts | coalesceFrames | test-only | pending | 1 | packages/kap-server/test/wsConnectionV1.test.ts |
| D1865 | B | export | packages/kap-server | packages/kap-server/src/transport/ws/v1/wsConnectionV1.ts | WsConnectionV1Options | test-only | pending | 1 | packages/kap-server/test/wsConnectionV1.test.ts |
| D1866 | A | export | packages/migration-legacy | packages/migration-legacy/src/imported-session.ts | forgetImportedProjectIds | unreferenced | rg-own-only | - |  |
| D1867 | B | export | packages/migration-legacy | packages/migration-legacy/src/imported-session.ts | listImportedProjectIds | internal-only | pending | - |  |
| D1868 | A | export | packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | OldKimiJson | unreferenced | rg-own-only | - |  |
| D1869 | A | export | packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | OldWorkDirMeta | unreferenced | rg-own-only | - |  |
| D1870 | B | export | packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | OldWorkDirMetaSchema | internal-only | pending | - |  |
| D1871 | B | export | packages/migration-legacy | packages/migration-legacy/src/marker.ts | MarkerData | test-only | pending | 1 | packages/migration-legacy/test/marker.test.ts |
| D1872 | B | export | packages/migration-legacy | packages/migration-legacy/src/marker.ts | MarkerRun | internal-only | pending | - |  |
| D1873 | B | export | packages/migration-legacy | packages/migration-legacy/src/migration-errors-log.ts | MigrationErrorsLogInput | internal-only | pending | - |  |
| D1874 | B | export | packages/migration-legacy | packages/migration-legacy/src/migration-errors-log.ts | MigrationFailureEntry | internal-only | pending | - |  |
| D1875 | A | export | packages/migration-legacy | packages/migration-legacy/src/paths.ts | sourceMcpOauthDir | unreferenced | rg-own-only | - |  |
| D1876 | B | export | packages/migration-legacy | packages/migration-legacy/src/session-index.ts | forgetSessionIndexIds | internal-only | pending | - |  |
| D1877 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/classify.ts | SessionClass | internal-only | pending | - |  |
| D1878 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/index.ts | SessionsStepInput | internal-only | pending | - |  |
| D1879 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/migrate-one.ts | MigrateOneInput | internal-only | pending | - |  |
| D1880 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/migrate-one.ts | MigrateOneResult | test-only | pending | 3 | packages/migration-legacy/test/resume-contract.test.ts<br>packages/migration-legacy/test/resume.integration.test.ts |
| D1881 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/source.ts | mergeLegacyMetadata | test-only | pending | 1 | packages/migration-legacy/test/sessions/source.test.ts |
| D1882 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/state-writer.ts | StateWriteInput | internal-only | pending | - |  |
| D1883 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/subagents.ts | isSafeSubagentId | internal-only | pending | - |  |
| D1884 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/subagents.ts | LegacySubagentInfo | internal-only | pending | - |  |
| D1885 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/subagents.ts | SubagentMigrationFailures | internal-only | pending | - |  |
| D1886 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/translator.ts | ContextContent | internal-only | pending | - |  |
| D1887 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/turn-structure.ts | ImportedTurn | internal-only | pending | - |  |
| D1888 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/turn-structure.ts | turnHasAssistantContent | internal-only | pending | - |  |
| D1889 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/wire-writer.ts | insertSubagentTaskRecords | internal-only | pending | - |  |
| D1890 | B | export | packages/migration-legacy | packages/migration-legacy/src/sessions/wire-writer.ts | WireWriteInput | internal-only | pending | - |  |
| D1891 | B | export | packages/migration-legacy | packages/migration-legacy/src/source-config.ts | SourceConfig | internal-only | pending | - |  |
| D1892 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/config.ts | ConfigStepInput | internal-only | pending | - |  |
| D1893 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/config.ts | ConfigStepResult | internal-only | pending | - |  |
| D1894 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/mcp.ts | McpStepInput | internal-only | pending | - |  |
| D1895 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/mcp.ts | McpStepResult | internal-only | pending | - |  |
| D1896 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/plans.ts | PlansStepInput | internal-only | pending | - |  |
| D1897 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/plans.ts | PlansStepResult | internal-only | pending | - |  |
| D1898 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/skills.ts | SkillsStepInput | internal-only | pending | - |  |
| D1899 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/skills.ts | SkillsStepResult | internal-only | pending | - |  |
| D1900 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/user-history.ts | UserHistoryStepInput | internal-only | pending | - |  |
| D1901 | B | export | packages/migration-legacy | packages/migration-legacy/src/steps/user-history.ts | UserHistoryStepResult | internal-only | pending | - |  |
| D1902 | B | export | packages/migration-legacy | packages/migration-legacy/src/stub-detect.ts | DEFAULT_TUI_RENDER | internal-only | pending | - |  |
| D1903 | B | export | packages/migration-legacy | packages/migration-legacy/src/types.ts | MigrationNotices | internal-only | pending | - |  |
| D1904 | B | export | packages/migration-legacy | packages/migration-legacy/src/types.ts | MigrationSummary | internal-only | pending | - |  |
| D1905 | B | export | packages/minidb | packages/minidb/src/cluster/lock-pool.ts | LockPoolOptions | internal-only | pending | - |  |
| D1906 | B | export | packages/minidb | packages/minidb/src/codec.ts | BatchOpRef | internal-only | pending | - |  |
| D1907 | B | export | packages/minidb | packages/minidb/src/codec.ts | CRC_SIZE | test-only | pending | 2 | packages/minidb/test/e2e/recovery-matrix.test.ts<br>packages/minidb/test/recovery.test.ts |
| D1908 | B | export | packages/minidb | packages/minidb/src/codec.ts | DEFAULT_RESYNC_CANDIDATE_BUDGET | test-only | pending | 1 | packages/minidb/test/recovery.test.ts |
| D1909 | B | export | packages/minidb | packages/minidb/src/codec.ts | EncodeFrameInput | internal-only | pending | - |  |
| D1910 | B | export | packages/minidb | packages/minidb/src/codec.ts | FrameParser | test-only | pending | 3 | packages/minidb/test/codec.test.ts<br>packages/minidb/test/compaction-fault.test.ts |
| D1911 | B | export | packages/minidb | packages/minidb/src/codec.ts | MAX_VAL_LEN | internal-only | pending | - |  |
| D1912 | A | export | packages/minidb | packages/minidb/src/codec.ts | parseBuffer | unreferenced | rg-own-only | - |  |
| D1913 | B | export | packages/minidb | packages/minidb/src/codec.ts | scanFrameRefsFd | test-only | pending | 1 | packages/minidb/test/recovery.test.ts |
| D1914 | A | export | packages/minidb | packages/minidb/src/codec.ts | scanFrameRefsFile | unreferenced | rg-own-only | - |  |
| D1915 | B | export | packages/minidb | packages/minidb/src/codec.ts | ScanFrameRefsResult | internal-only | pending | - |  |
| D1916 | B | export | packages/minidb | packages/minidb/src/compaction.ts | copyFileRange | test-only | pending | 2 | packages/minidb/test/compaction-fault.test.ts<br>packages/minidb/test/compaction-internal.test.ts |
| D1917 | B | export | packages/minidb | packages/minidb/src/compaction.ts | isUnsupportedDirectoryFsyncError | test-only | pending | 1 | packages/minidb/test/compaction-fault.test.ts |
| D1918 | B | export | packages/minidb | packages/minidb/src/compound-index.ts | OrderType | internal-only | pending | - |  |
| D1919 | A | export | packages/minidb | packages/minidb/src/crc32.ts | _private | unreferenced | rg-own-only | - |  |
| D1920 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | CompoundImageGroupValue | internal-only | pending | - |  |
| D1921 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | parseGenerationBuffer | test-only | pending | 1 | packages/minidb/test/generation.test.ts |
| D1922 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | readGenerationFile | internal-only | pending | - |  |
| D1923 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | readGenerationFileChecked | internal-only | pending | - |  |
| D1924 | A | export | packages/minidb | packages/minidb/src/gen-codec.ts | readTextDictionaryImage | unreferenced | rg-own-only | - |  |
| D1925 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | TextDictImageEntry | internal-only | pending | - |  |
| D1926 | B | export | packages/minidb | packages/minidb/src/gen-codec.ts | VerifiedGenerationFile | internal-only | pending | - |  |
| D1927 | B | export | packages/minidb | packages/minidb/src/generation-builder.ts | GEN_BUILD_QUEUE_BYTES_CAP | internal-only | pending | - |  |
| D1928 | B | export | packages/minidb | packages/minidb/src/generation-builder.ts | GEN_BUILD_QUEUE_CAP | internal-only | pending | - |  |
| D1929 | B | export | packages/minidb | packages/minidb/src/generation-builder.ts | GenerationBuildAborted | internal-only | pending | - |  |
| D1930 | B | export | packages/minidb | packages/minidb/src/generation.ts | GenerationCheckpoint | internal-only | pending | - |  |
| D1931 | B | export | packages/minidb | packages/minidb/src/generation.ts | ManifestFileInfo | internal-only | pending | - |  |
| D1932 | B | export | packages/minidb | packages/minidb/src/generation.ts | POSTINGS_PATTERN | internal-only | pending | - |  |
| D1933 | B | export | packages/minidb | packages/minidb/src/generation.ts | sanitizeIndexName | internal-only | pending | - |  |
| D1934 | B | export | packages/minidb | packages/minidb/src/index-admin.ts | IndexAdminDeps | internal-only | pending | - |  |
| D1935 | B | export | packages/minidb | packages/minidb/src/maintenance.ts | MaintenanceBackpressureError | internal-only | pending | - |  |
| D1936 | B | export | packages/minidb | packages/minidb/src/maintenance.ts | MaintenanceClosedError | internal-only | pending | - |  |
| D1937 | B | export | packages/minidb | packages/minidb/src/maintenance.ts | MaintenanceKind | internal-only | pending | - |  |
| D1938 | B | export | packages/minidb | packages/minidb/src/maintenance.ts | MaintenanceSchedulerOptions | internal-only | pending | - |  |
| D1939 | B | export | packages/minidb | packages/minidb/src/maintenance.ts | MaintenanceState | internal-only | pending | - |  |
| D1940 | B | export | packages/minidb | packages/minidb/src/memory-guard.ts | MemoryGuardDeps | internal-only | pending | - |  |
| D1941 | B | export | packages/minidb | packages/minidb/src/options.ts | ParsedMiniDbOptions | internal-only | pending | - |  |
| D1942 | B | export | packages/minidb | packages/minidb/src/query-engine.ts | QueryEngineDeps | internal-only | pending | - |  |
| D1943 | B | export | packages/minidb | packages/minidb/src/read-path.ts | ReadPathDeps | internal-only | pending | - |  |
| D1944 | B | export | packages/minidb | packages/minidb/src/recovery.ts | GenerationAnchors | internal-only | pending | - |  |
| D1945 | B | export | packages/minidb | packages/minidb/src/recovery.ts | RecoveryGenerationChurnError | test-only | pending | 1 | packages/minidb/test/recovery.test.ts |
| D1946 | B | export | packages/minidb | packages/minidb/src/recovery.ts | sameWalTail | internal-only | pending | - |  |
| D1947 | B | export | packages/minidb | packages/minidb/src/recovery.ts | WAL_APPLY_OPS_PER_SLICE | test-only | pending | 1 | packages/minidb/test/recovery.test.ts |
| D1948 | B | export | packages/minidb | packages/minidb/src/recovery.ts | WAL_APPLY_SLICE_MS | test-only | pending | 1 | packages/minidb/test/recovery.test.ts |
| D1949 | B | export | packages/minidb | packages/minidb/src/recovery.ts | WAL_TAIL_FINGERPRINT_BYTES | internal-only | pending | - |  |
| D1950 | B | export | packages/minidb | packages/minidb/src/rename-replace.ts | RenameReplaceOptions | internal-only | pending | - |  |
| D1951 | B | export | packages/minidb | packages/minidb/src/rename-replace.ts | retryEperm | test-only | pending | 1 | packages/minidb/test/degrade.test.ts |
| D1952 | B | export | packages/minidb | packages/minidb/src/server.ts | ParsedCommand | test-only | pending | 1 | packages/minidb/test/server-extra.test.ts |
| D1953 | B | export | packages/minidb | packages/minidb/src/server.ts | RespParser | test-only | pending | 1 | packages/minidb/test/server-extra.test.ts |
| D1954 | B | export | packages/minidb | packages/minidb/src/server.ts | ServerHandle | internal-only | pending | - |  |
| D1955 | B | export | packages/minidb | packages/minidb/src/server.ts | ServerOptions | internal-only | pending | - |  |
| D1956 | B | export | packages/minidb | packages/minidb/src/skiplist.ts | SkipListOptions | internal-only | pending | - |  |
| D1957 | B | export | packages/minidb | packages/minidb/src/snapshot.ts | SnapshotOptions | internal-only | pending | - |  |
| D1958 | B | export | packages/minidb | packages/minidb/src/snapshot.ts | SnapshotResult | internal-only | pending | - |  |
| D1959 | A | export | packages/minidb | packages/minidb/src/stats.ts | MiniDbStats | unreferenced | rg-own-only | - |  |
| D1960 | B | export | packages/minidb | packages/minidb/src/store.ts | RawRecord | internal-only | pending | - |  |
| D1961 | B | export | packages/minidb | packages/minidb/src/store.ts | StoreEntry | internal-only | pending | - |  |
| D1962 | B | export | packages/minidb | packages/minidb/src/store.ts | StoreOptions | internal-only | pending | - |  |
| D1963 | B | export | packages/minidb | packages/minidb/src/text-index/builder.ts | StagedBuildHooks | internal-only | pending | - |  |
| D1964 | B | export | packages/minidb | packages/minidb/src/text-index/builder.ts | StagedBuildState | internal-only | pending | - |  |
| D1965 | B | export | packages/minidb | packages/minidb/src/text-postings.ts | DecodedRecord | internal-only | pending | - |  |
| D1966 | B | export | packages/minidb | packages/minidb/src/text-registry.ts | TextRegistryDeps | internal-only | pending | - |  |
| D1967 | B | export | packages/minidb | packages/minidb/src/trigram.ts | NgramTokenizerOptions | internal-only | pending | - |  |
| D1968 | B | export | packages/minidb | packages/minidb/src/value-codec.ts | BUFFER | internal-only | pending | - |  |
| D1969 | B | export | packages/minidb | packages/minidb/src/value-codec.ts | JSON_CODEC | internal-only | pending | - |  |
| D1970 | B | export | packages/minidb | packages/minidb/src/value-codec.ts | STRING | test-only | pending | 2 | packages/klient/test/e2e/invalid-input-matrix.test.ts<br>packages/pi-tui/test/native-clipboard-linux.test.ts |
| D1971 | B | export | packages/minidb | packages/minidb/src/wal-group.ts | WalGroup | internal-only | pending | - |  |
| D1972 | B | export | packages/minidb | packages/minidb/src/wal-group.ts | WalGroupDeps | internal-only | pending | - |  |
| D1973 | A | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | isTextBuildSegmentFile | unreferenced | rg-own-only | - |  |
| D1974 | A | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | readBaseDocsImage | unreferenced | rg-own-only | - |  |
| D1975 | B | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | SegmentReader | test-only | pending | 1 | packages/minidb/test/worker-build.test.ts |
| D1976 | B | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | TextBuildCoreIndexResult | internal-only | pending | - |  |
| D1977 | B | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | WorkerTextIndexSpec | internal-only | pending | - |  |
| D1978 | B | export | packages/minidb | packages/minidb/src/worker/text-build-core.ts | WorkerTokenizerName | internal-only | pending | - |  |
| D1979 | B | export | packages/minidb | packages/minidb/src/worker/text-build.ts | WorkerTextBuildOptions | internal-only | pending | - |  |
| D1980 | B | export | packages/minidb | packages/minidb/src/write-path.ts | WritePathDeps | internal-only | pending | - |  |
| D1981 | B | export | packages/minidb | packages/minidb/src/write-path.ts | WritePathStats | internal-only | pending | - |  |
| D1982 | B | export | packages/node-sdk | packages/node-sdk/src/auth.ts | KimiAuthFacadeOptions | internal-only | pending | - |  |
| D1983 | B | export | packages/node-sdk | packages/node-sdk/src/auth.ts | KimiAuthLoginOptions | internal-only | pending | - |  |
| D1984 | B | export | packages/node-sdk | packages/node-sdk/src/context.ts | BackgroundTaskOrigin | internal-only | pending | - |  |
| D1985 | B | export | packages/node-sdk | packages/node-sdk/src/events.ts | DRAFT_REVIEW_AGENT_HELPER | user-state | pending | 3 | apps/kimi-code/src/tui/controllers/subagent-event-handler.ts<br>packages/agent-core-v2/src/features/draftReview/draftReview.ts |
| D1986 | A | export | packages/node-sdk | packages/node-sdk/src/model-provider.ts | OAuthTokenProviderResolver | unreferenced | rg-own-only | - |  |
| D1987 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | ActivatePluginCommandRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1988 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | ActivateSkillRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1989 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | ImportContextRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1990 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | MoveSessionRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1991 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | OptimizePromptRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1992 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | ReconnectMcpServerRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1993 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | ReloadSessionRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1994 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | RunCommandRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1995 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SessionIdRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1996 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SessionPromptRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1997 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SessionPromptWithSkillsRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D1998 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SessionWarningInfo | internal-only | pending | - |  |
| D1999 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionHelloWorldModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2000 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionHelloWorldStageRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2001 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionModelRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2002 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionModelRpcResult | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2003 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionPermissionRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2004 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionPlanModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2005 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionSpecModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2006 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionSuperAgentModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2007 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionSwarmModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2008 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionThinkingRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2009 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | SetSessionTowerModeRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2010 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | UpdateSessionMetadataRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2011 | B | export | packages/node-sdk | packages/node-sdk/src/rpc.ts | WaiveHelloWorldRunItemRpcInput | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2012 | B | export | packages/node-sdk | packages/node-sdk/src/session.ts | SessionOptions | test-only | pending | 1 | apps/kimi-code/test/utils/kimi-datasource-plugin.test.ts |
| D2013 | B | export | packages/node-sdk | packages/node-sdk/src/telemetry.ts | noopTelemetryClient | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2014 | B | export | packages/node-sdk | packages/node-sdk/src/telemetry.ts | TelemetryPropertyValue | internal-only | pending | - |  |
| D2015 | B | export | packages/node-sdk | packages/node-sdk/src/telemetry.ts | withTelemetryProperties | internal-only | pending | - |  |
| D2016 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | CronTaskSnapshot | internal-only | pending | - |  |
| D2017 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | KimiSshPasswordOptions | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2018 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | SessionEnvironmentInfo | internal-only | pending | - |  |
| D2019 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | SessionTodoStatus | internal-only | pending | - |  |
| D2020 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | SpecDocument | internal-only | pending | - |  |
| D2021 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | SuggestFilesItem | internal-only | pending | - |  |
| D2022 | A | export | packages/node-sdk | packages/node-sdk/src/types.ts | TextPromptPart | unreferenced | rg-own-only | - |  |
| D2023 | B | export | packages/node-sdk | packages/node-sdk/src/types.ts | WorkspaceTrustInstructionSources | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2024 | B | export | packages/node-sdk | packages/node-sdk/src/v2/event-mapper.ts | translateGlobalEvent | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2025 | B | export | packages/node-sdk | packages/node-sdk/src/v2/global-mcp.ts | parseInlineMcpServer | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2026 | B | export | packages/node-sdk | packages/node-sdk/src/v2/global-mcp.ts | parseReconnectMcpServerConfig | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2027 | B | export | packages/node-sdk | packages/node-sdk/src/v2/import-context.ts | assertImportFits | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2028 | B | export | packages/node-sdk | packages/node-sdk/src/v2/import-context.ts | buildImportContextMessage | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2029 | B | export | packages/node-sdk | packages/node-sdk/src/v2/resume-replay.ts | foldAgentWireReplay | user-state | pending | 3 | packages/node-sdk/src/sdk-rpc-client-v2.ts<br>packages/node-sdk/test/replay.test.ts |
| D2030 | B | export | packages/node-sdk | packages/node-sdk/src/v2/resume-replay.ts | FoldedAgentReplay | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2031 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-mapper.ts | normalizeWorkDir | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2032 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-mapper.ts | SessionSummaryFacts | internal-only | pending | - |  |
| D2033 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-mapper.ts | v2MetaToSessionMeta | user-state | pending | 2 | packages/node-sdk/src/sdk-rpc-client-v2.ts<br>packages/node-sdk/test/replay.test.ts |
| D2034 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-mapper.ts | v2SummaryToSessionSummary | user-state | pending | 1 | packages/node-sdk/src/sdk-rpc-client-v2.ts |
| D2035 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-wiring.ts | readStatusModelContext | user-state | pending | 2 | packages/node-sdk/src/sdk-rpc-client-v2.ts<br>packages/node-sdk/test/session-event-wiring.test.ts |
| D2036 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-wiring.ts | SessionEventSink | test-only | pending | 1 | packages/node-sdk/test/session-event-wiring.test.ts |
| D2037 | B | export | packages/node-sdk | packages/node-sdk/src/v2/session-wiring.ts | SessionEventWiring | user-state | pending | 2 | packages/node-sdk/src/sdk-rpc-client-v2.ts<br>packages/node-sdk/test/session-event-wiring.test.ts |
| D2038 | B | export | packages/oauth | packages/oauth/src/api-error.ts | ApiErrorDetails | internal-only | pending | - |  |
| D2039 | B | export | packages/pi-tui | packages/pi-tui/src/alt-screen-search.ts | AltScreenSearchResult | internal-only | pending | - |  |
| D2040 | B | export | packages/pi-tui | packages/pi-tui/src/alt-screen-search.ts | AltScreenSearchSegment | internal-only | pending | - |  |
| D2041 | B | export | packages/pi-tui | packages/pi-tui/src/layout-node.ts | LayoutComponent | internal-only | pending | - |  |
| D2042 | B | export | packages/pi-tui | packages/pi-tui/src/layout-node.ts | ScrollLayoutState | internal-only | pending | - |  |
| D2043 | B | export | packages/pi-tui | packages/pi-tui/src/layout.ts | LayoutBox | internal-only | pending | - |  |
| D2044 | B | export | packages/pi-tui | packages/pi-tui/src/layout.ts | LayoutRect | internal-only | pending | - |  |
| D2045 | B | export | packages/pi-tui | packages/pi-tui/src/native-module-path.ts | NativeModuleCandidateOptions | internal-only | pending | - |  |
| D2046 | B | export | packages/pi-tui | packages/pi-tui/src/oklab.ts | oklabToOkhslLightness | internal-only | pending | - |  |
| D2047 | B | export | packages/pi-tui | packages/pi-tui/src/word-navigation.ts | WordNavigationOptions | internal-only | pending | - |  |
| D2048 | B | export | packages/product | packages/product/src/session-rating/common/gates.ts | evaluateLongContextArm | test-only | pending | 1 | packages/product/test/survey-policy.test.ts |
| D2049 | B | export | packages/product | packages/product/src/session-rating/common/gates.ts | SharedArmGateInput | internal-only | pending | - |  |
| D2050 | B | export | packages/product | packages/product/src/session-rating/common/gates.ts | SurveyGateInput | test-only | pending | 1 | packages/product/test/survey-policy.test.ts |
| D2051 | B | export | packages/product | packages/product/src/session-rating/common/gates.ts | SurveyGateSkipReason | test-only | pending | 1 | packages/product/test/survey-policy.test.ts |
| D2052 | B | export | packages/product | packages/product/src/session-rating/common/gates.ts | SurveyGateVerdict | internal-only | pending | - |  |
| D2053 | B | export | packages/product | packages/product/src/session-rating/node/event-properties.ts | SurveyEventCoreFields | internal-only | pending | - |  |
| D2054 | B | export | packages/product | packages/product/src/session-rating/node/event-properties.ts | surveyEventDefinitions | test-only | pending | 1 | packages/product/test/survey-policy.test.ts |
| D2055 | B | export | packages/session-import | packages/session-import/src/images.ts | ImageContext | internal-only | pending | - |  |
| D2056 | B | export | packages/session-import | packages/session-import/src/images.ts | ImageCounters | internal-only | pending | - |  |
| D2057 | B | export | packages/session-import | packages/session-import/src/types.ts | StepKind | internal-only | pending | - |  |
| D2058 | B | export | packages/telemetry | packages/telemetry/src/sink.ts | EventSinkContextOptions | internal-only | pending | - |  |
| D2059 | B | export | packages/telemetry | packages/telemetry/src/sink.ts | EventSinkOptions | internal-only | pending | - |  |
| D2060 | B | export | packages/telemetry | packages/telemetry/src/transport.ts | AsyncTransportOptions | internal-only | pending | - |  |
| D2061 | B | export | packages/telemetry | packages/telemetry/src/transport.ts | DISK_MAX_FILES | test-only | pending | 1 | packages/telemetry/test/telemetry.test.ts |
| D2062 | B | export | packages/telemetry | packages/telemetry/src/transport.ts | DISK_MAX_TOTAL_BYTES | test-only | pending | 1 | packages/telemetry/test/telemetry.test.ts |
| D2063 | B | export | packages/telemetry | packages/telemetry/src/transport.ts | TelemetryPayload | internal-only | pending | - |  |
| D2064 | B | export | packages/telemetry | packages/telemetry/src/transport.ts | TransientTelemetryError | test-only | pending | 1 | packages/telemetry/test/telemetry.test.ts |
| D2065 | B | export | packages/testkit | packages/testkit/src/contract/summary.ts | CONSTRAINT_KEYWORDS | internal-only | pending | - |  |
| D2066 | B | export | packages/testkit | packages/testkit/src/fixtures/mcp-catalog.ts | FAKE_MCP_CAPABILITIES | internal-only | pending | - |  |
| D2067 | B | export | packages/testkit | packages/testkit/src/fixtures/mcp-catalog.ts | ServedCatalog | internal-only | pending | - |  |
| D2068 | B | export | packages/testkit | packages/testkit/src/fixtures/network.ts | tcpTargetOf | test-only | pending | 1 | packages/testkit/test/fixtures.test.ts |
| D2069 | B | export | packages/testkit | packages/testkit/src/fixtures/normalize.ts | FIXED_TIME | test-only | pending | 1 | packages/agent-core-v2/test/_base/log/formatter.test.ts |
| D2070 | B | export | packages/testkit | packages/testkit/src/fixtures/process.ts | LineWaitOptions | internal-only | pending | - |  |
| D2071 | B | export | packages/testkit | packages/testkit/src/model/emission.ts | splitText | internal-only | pending | - |  |
| D2072 | B | export | packages/testkit | packages/testkit/src/model/holds.ts | HoldResult | internal-only | pending | - |  |
| D2073 | B | export | packages/testkit | packages/testkit/src/model/lanes.ts | BUILT_IN_LANES | internal-only | pending | - |  |
| D2074 | B | export | packages/testkit | packages/testkit/src/model/protocols/codec.ts | EncodedResponse | internal-only | pending | - |  |
| D2075 | B | export | packages/testkit | packages/testkit/src/model/protocols/codec.ts | StreamEncoding | internal-only | pending | - |  |
| D2076 | B | export | packages/testkit | packages/testkit/src/model/protocols/codec.ts | StreamSegment | internal-only | pending | - |  |
| D2077 | B | export | packages/testkit | packages/testkit/src/model/record.ts | IncomingFacts | internal-only | pending | - |  |
| D2078 | B | export | packages/testkit | packages/testkit/src/model/types.ts | HoldPoint | internal-only | pending | - |  |
| D2079 | B | export | packages/testkit | packages/testkit/src/model/types.ts | ReplyEnding | internal-only | pending | - |  |
| D2080 | B | export | packages/testkit | packages/testkit/src/model/types.ts | StepContext | test-only | pending | 1 | packages/testkit/test/model.test.ts |
| D2081 | B | export | packages/testkit | packages/testkit/src/model/types.ts | StepFactory | internal-only | pending | - |  |
| D2082 | B | export | packages/testkit | packages/testkit/src/model/uploads.ts | UploadFacts | internal-only | pending | - |  |
| D2083 | B | export | packages/tree-sitter-bash | packages/tree-sitter-bash/src/lexer.ts | TokenType | internal-only | pending | - |  |
| D2084 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/ab-test.ts | ABConfig | internal-only | pending | - |  |
| D2085 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/statistics.ts | PairedInput | internal-only | pending | - |  |
| D2086 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/statistics.ts | PairingError | test-only | pending | 1 | scripts/prompt-optimizer/test/ab-paired.test.ts |
| D2087 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/statistics.ts | PowerEstimate | internal-only | pending | - |  |
| D2088 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/statistics.ts | standardDeviation | test-only | pending | 1 | scripts/prompt-optimizer/test/ab-paired.test.ts |
| D2089 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/variants.ts | BASELINE_SPEC | internal-only | pending | - |  |
| D2090 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/variants.ts | buildVariant | test-only | pending | 1 | scripts/prompt-optimizer/test/ab-variants.test.ts |
| D2091 | B | export | scripts/prompt-optimizer/src/ab-test | scripts/prompt-optimizer/src/ab-test/variants.ts | PRUNE_PREFIX | internal-only | pending | - |  |
| D2092 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/cases.ts | getCaseById | test-only | pending | 2 | scripts/prompt-optimizer/test/probe-spread.test.ts<br>scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2093 | A | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/cases.ts | getCasesByCategory | unreferenced | rg-own-only | - |  |
| D2094 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/evaluators.ts | EvalOutcome | internal-only | pending | - |  |
| D2095 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/evaluators.ts | scoreEvaluator | test-only | pending | 1 | scripts/prompt-optimizer/test/evaluators.test.ts |
| D2096 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/evaluators.ts | SUPPORTED_EVALUATOR_TYPES | test-only | pending | 1 | scripts/prompt-optimizer/test/evaluator-support.test.ts |
| D2097 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | CALL_ATTEMPTS | internal-only | pending | - |  |
| D2098 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | classifyCallFailure | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2099 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | ModelFailureError | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2100 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | reminderPrelude | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2101 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | RenderedInput | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2102 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | renderedMessages | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2103 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | RenderedSuiteRun | internal-only | pending | - |  |
| D2104 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | RETRY_DELAY_MS | internal-only | pending | - |  |
| D2105 | B | export | scripts/prompt-optimizer/src/benchmark | scripts/prompt-optimizer/src/benchmark/runner.ts | runRenderedCase | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-benchmark.test.ts |
| D2106 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | addedRequirementCount | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2107 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | aggregateMeasurements | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2108 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | buildMeasureInput | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2109 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | DraftMeasurement | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2110 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | lengthRatio | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2111 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | MEASURE_DRAFTS | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2112 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | MEASURE_RECENT_TURNS | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2113 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | MeasureAxisComparison | internal-only | pending | - |  |
| D2114 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | measureDraft | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2115 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | MeasureFailure | internal-only | pending | - |  |
| D2116 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/measure.ts | originalWordRetention | test-only | pending | 1 | scripts/prompt-optimizer/test/measure.test.ts |
| D2117 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/toolLoop.ts | MEASURE_MAX_TOOL_ROUNDS | test-only | pending | 1 | scripts/prompt-optimizer/test/measure-tool-loop.test.ts |
| D2118 | B | export | scripts/prompt-optimizer/src/measure | scripts/prompt-optimizer/src/measure/toolLoop.ts | MeasureTurnExhaustedError | test-only | pending | 1 | scripts/prompt-optimizer/test/measure-tool-loop.test.ts |
| D2119 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | assertScorersSelfTest | test-only | pending | 1 | scripts/prompt-optimizer/test/probe-self-test.test.ts |
| D2120 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | combineSpreads | test-only | pending | 1 | scripts/prompt-optimizer/test/probe-spread.test.ts |
| D2121 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | ProbeConfig | internal-only | pending | - |  |
| D2122 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | ProbeSelfTestError | test-only | pending | 1 | scripts/prompt-optimizer/test/probe-self-test.test.ts |
| D2123 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | SampleSpread | internal-only | pending | - |  |
| D2124 | B | export | scripts/prompt-optimizer/src/probe | scripts/prompt-optimizer/src/probe/probe.ts | ScorerSelfTest | internal-only | pending | - |  |
| D2125 | B | export | scripts/prompt-optimizer/src/pruner | scripts/prompt-optimizer/src/pruner/pruner.ts | PrunerConfig | internal-only | pending | - |  |
| D2126 | B | export | scripts/prompt-optimizer/src/report | scripts/prompt-optimizer/src/report/report.ts | EvaluationReportInput | test-only | pending | 1 | scripts/prompt-optimizer/test/eval-report.test.ts |
| D2127 | B | export | scripts/prompt-optimizer/src/report | scripts/prompt-optimizer/src/report/report.ts | REPORT_SCHEMA_VERSION | test-only | pending | 1 | scripts/prompt-optimizer/test/eval-report.test.ts |
| D2128 | B | export | scripts/prompt-optimizer/src/report | scripts/prompt-optimizer/src/report/report.ts | reportCompletenessErrors | test-only | pending | 1 | scripts/prompt-optimizer/test/eval-report.test.ts |
| D2129 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/cli-args.ts | DEFAULT_REPS | test-only | pending | 1 | scripts/prompt-optimizer/test/cli-args.test.ts |
| D2130 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/cli.ts | GATE_FAILURE_EXIT_CODE | internal-only | pending | - |  |
| D2131 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/cli.ts | slugifyModel | test-only | pending | 1 | scripts/prompt-optimizer/test/model.test.ts |
| D2132 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/config.ts | DEFAULT_CONFIG | internal-only | pending | - |  |
| D2133 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | DEFAULT_MAX_OUTPUT_TOKENS | internal-only | pending | - |  |
| D2134 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | extractProvidersFromConfig | internal-only | pending | - |  |
| D2135 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | getConfigPath | test-only | pending | 1 | scripts/prompt-optimizer/test/credentials.test.ts |
| D2136 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | parseConfigText | test-only | pending | 1 | scripts/prompt-optimizer/test/llm-caller.test.ts |
| D2137 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | ParsedConfig | internal-only | pending | - |  |
| D2138 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | providerNameForModel | test-only | pending | 1 | scripts/prompt-optimizer/test/llm-caller.test.ts |
| D2139 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/llm-caller.ts | WireToolCall | test-only | pending | 1 | packages/acp-server/test/e2e-turn.test.ts |
| D2140 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/prompt-parser.ts | loadPrompt | test-only | pending | 1 | scripts/prompt-optimizer/test/probe-spread.test.ts |
| D2141 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/prompt-parser.ts | LoadPromptBundleOptions | internal-only | pending | - |  |
| D2142 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/prompt-parser.ts | parsePromptSections | test-only | pending | 1 | scripts/prompt-optimizer/test/split-sections.test.ts |
| D2143 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/redact.ts | containsSecretLike | test-only | pending | 1 | scripts/prompt-optimizer/test/eval-report.test.ts |
| D2144 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/redact.ts | RAW_OUTPUT_LIMIT | internal-only | pending | - |  |
| D2145 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | AgentsMdSource | internal-only | pending | - |  |
| D2146 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | AUTHORIZED_ACTUAL_GLOBAL_PATH | test-only | pending | 2 | scripts/prompt-optimizer/test/cli-args.test.ts<br>scripts/prompt-optimizer/test/rendered-prompt.test.ts |
| D2147 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | ContractCoverage | internal-only | pending | - |  |
| D2148 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | ContractCoverageCount | internal-only | pending | - |  |
| D2149 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | DEFAULT_FIXTURE_AGENTS_MD | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-prompt.test.ts |
| D2150 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | FixtureSummary | internal-only | pending | - |  |
| D2151 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | hostFixture | internal-only | pending | - |  |
| D2152 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | hostOsKind | internal-only | pending | - |  |
| D2153 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | normalizeAuthorizedPath | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-prompt.test.ts |
| D2154 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | RenderedPrompt | internal-only | pending | - |  |
| D2155 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | RenderedPromptErrorCode | internal-only | pending | - |  |
| D2156 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | RenderedPromptWarning | internal-only | pending | - |  |
| D2157 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | RenderFixture | test-only | pending | 1 | scripts/prompt-optimizer/test/rendered-prompt.test.ts |
| D2158 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/rendered-prompt.ts | RenderProfileInput | internal-only | pending | - |  |
| D2159 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/types.ts | BenchmarkCategory | internal-only | pending | - |  |
| D2160 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/types.ts | EffectivenessVerdict | internal-only | pending | - |  |
| D2161 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/types.ts | EvaluatorType | internal-only | pending | - |  |
| D2162 | B | export | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/types.ts | MockToolResponse | internal-only | pending | - |  |
| D2163 | A | file | apps/desktop | apps/desktop/src/backend/entry.ts | - | unused-file | pending | - |  |
| D2164 | A | file | apps/desktop | apps/desktop/src/main/browser/browser-control-preload.ts | - | unused-file | pending | - |  |
| D2165 | A | file | apps/desktop | apps/desktop/src/main/browser/browser-receipt-worker.ts | - | unused-file | pending | - |  |
| D2166 | A | file | apps/desktop | apps/desktop/src/renderer/browser-control.ts | - | unused-file | pending | - |  |
| D2167 | A | file | apps/desktop | apps/desktop/src/renderer/capture-host/capture-host.ts | - | unused-file | pending | - |  |
| D2168 | A | file | apps/desktop | apps/desktop/src/renderer/main.ts | - | unused-file | pending | - |  |
| D2169 | A | file | apps/desktop | apps/desktop/src/renderer/pin/main.ts | - | unused-file | pending | - |  |
| D2170 | A | file | apps/desktop | apps/desktop/src/renderer/screenshot/main.ts | - | unused-file | pending | - |  |
| D2171 | A | file | apps/desktop | apps/desktop/src/renderer/web-stubs/EmptyComponent.vue | - | unused-file | pending | - |  |
| D2172 | A | file | apps/desktop | apps/desktop/src/renderer/web-stubs/remoteControlQr.ts | - | unused-file | pending | - |  |
| D2173 | A | file | apps/kimi-code | apps/kimi-code/src/main.ts | - | unused-file | pending | - |  |
| D2174 | A | file | apps/kimi-code | apps/kimi-code/src/tui/components/dialogs/hover-row.ts | - | unused-file | pending | - |  |
| D2175 | A | file | apps/kimi-code | apps/kimi-code/src/tui/utils/capability-marketplace.ts | - | unused-file | pending | - |  |
| D2176 | A | file | apps/vis | apps/vis/web/src/main.tsx | - | unused-file | pending | - |  |
| D2177 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/alert-dialog.tsx | - | unused-file | pending | - |  |
| D2178 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/badge.tsx | - | unused-file | pending | - |  |
| D2179 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/button.tsx | - | unused-file | pending | - |  |
| D2180 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/dialog.tsx | - | unused-file | pending | - |  |
| D2181 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/dropdown-menu.tsx | - | unused-file | pending | - |  |
| D2182 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/input.tsx | - | unused-file | pending | - |  |
| D2183 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/label.tsx | - | unused-file | pending | - |  |
| D2184 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/popover.tsx | - | unused-file | pending | - |  |
| D2185 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/separator.tsx | - | unused-file | pending | - |  |
| D2186 | A | file | apps/vscode | apps/vscode/webview-ui/src/components/ui/textarea.tsx | - | unused-file | pending | - |  |
| D2187 | A | file | apps/vscode | apps/vscode/webview-ui/src/hooks/useDebouncedValue.ts | - | unused-file | pending | - |  |
| D2188 | A | file | apps/vscode | apps/vscode/webview-ui/src/hooks/useWelcomeHint.tsx | - | unused-file | pending | - |  |
| D2189 | A | file | apps/vscode | apps/vscode/webview-ui/src/i18n/index.ts | - | unused-file | pending | - |  |
| D2190 | A | file | apps/vscode | apps/vscode/webview-ui/src/lib/content.ts | - | unused-file | pending | - |  |
| D2191 | A | file | apps/vscode | apps/vscode/webview-ui/src/lib/mention-match.ts | - | unused-file | pending | - |  |
| D2192 | A | file | apps/vscode | apps/vscode/webview-ui/src/lib/text-enrichment.ts | - | unused-file | pending | - |  |
| D2193 | A | file | apps/vscode | apps/vscode/webview-ui/src/lib/utils.ts | - | unused-file | pending | - |  |
| D2194 | A | file | apps/vscode | apps/vscode/webview-ui/src/main.tsx | - | unused-file | pending | - |  |
| D2195 | A | file | apps/vscode | apps/vscode/webview-ui/src/services/config.ts | - | unused-file | pending | - |  |
| D2196 | A | file | packages/kap-server | packages/kap-server/src/search/worker/entry.ts | - | unused-file | pending | - |  |
| D2197 | A | file | packages/migration-legacy | packages/migration-legacy/src/atomic-write.ts | - | unused-file | pending | - |  |
| D2198 | A | file | packages/migration-legacy | packages/migration-legacy/src/detect.ts | - | unused-file | pending | - |  |
| D2199 | A | file | packages/migration-legacy | packages/migration-legacy/src/imported-session.ts | - | unused-file | pending | - |  |
| D2200 | A | file | packages/migration-legacy | packages/migration-legacy/src/kimi-cli-schema.ts | - | unused-file | pending | - |  |
| D2201 | A | file | packages/migration-legacy | packages/migration-legacy/src/marker.ts | - | unused-file | pending | - |  |
| D2202 | A | file | packages/migration-legacy | packages/migration-legacy/src/migration-errors-log.ts | - | unused-file | pending | - |  |
| D2203 | A | file | packages/migration-legacy | packages/migration-legacy/src/paths.ts | - | unused-file | pending | - |  |
| D2204 | A | file | packages/migration-legacy | packages/migration-legacy/src/prompt.ts | - | unused-file | pending | - |  |
| D2205 | A | file | packages/migration-legacy | packages/migration-legacy/src/report.ts | - | unused-file | pending | - |  |
| D2206 | A | file | packages/migration-legacy | packages/migration-legacy/src/run-migration.ts | - | unused-file | pending | - |  |
| D2207 | A | file | packages/migration-legacy | packages/migration-legacy/src/session-index.ts | - | unused-file | pending | - |  |
| D2208 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/classify.ts | - | unused-file | pending | - |  |
| D2209 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/close-tool-calls.ts | - | unused-file | pending | - |  |
| D2210 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/content-part.ts | - | unused-file | pending | - |  |
| D2211 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/index.ts | - | unused-file | pending | - |  |
| D2212 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/migrate-one.ts | - | unused-file | pending | - |  |
| D2213 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/source.ts | - | unused-file | pending | - |  |
| D2214 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/state-writer.ts | - | unused-file | pending | - |  |
| D2215 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/subagents.ts | - | unused-file | pending | - |  |
| D2216 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/tool-call-display.ts | - | unused-file | pending | - |  |
| D2217 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/translator.ts | - | unused-file | pending | - |  |
| D2218 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/turn-structure.ts | - | unused-file | pending | - |  |
| D2219 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/wire-writer.ts | - | unused-file | pending | - |  |
| D2220 | A | file | packages/migration-legacy | packages/migration-legacy/src/sessions/workdir-bucket.ts | - | unused-file | pending | - |  |
| D2221 | A | file | packages/migration-legacy | packages/migration-legacy/src/source-config.ts | - | unused-file | pending | - |  |
| D2222 | A | file | packages/migration-legacy | packages/migration-legacy/src/steps/config.ts | - | unused-file | pending | - |  |
| D2223 | A | file | packages/migration-legacy | packages/migration-legacy/src/steps/mcp.ts | - | unused-file | pending | - |  |
| D2224 | A | file | packages/migration-legacy | packages/migration-legacy/src/steps/plans.ts | - | unused-file | pending | - |  |
| D2225 | A | file | packages/migration-legacy | packages/migration-legacy/src/steps/skills.ts | - | unused-file | pending | - |  |
| D2226 | A | file | packages/migration-legacy | packages/migration-legacy/src/steps/user-history.ts | - | unused-file | pending | - |  |
| D2227 | A | file | packages/migration-legacy | packages/migration-legacy/src/stub-detect.ts | - | unused-file | pending | - |  |
| D2228 | A | file | packages/minidb | packages/minidb/src/backup.ts | - | unused-file | pending | - |  |
| D2229 | A | file | packages/minidb | packages/minidb/src/cluster/coordinator.ts | - | unused-file | pending | - |  |
| D2230 | A | file | packages/minidb | packages/minidb/src/cluster/lock-pool.ts | - | unused-file | pending | - |  |
| D2231 | A | file | packages/minidb | packages/minidb/src/cluster/router.ts | - | unused-file | pending | - |  |
| D2232 | A | file | packages/minidb | packages/minidb/src/cluster/shard.ts | - | unused-file | pending | - |  |
| D2233 | A | file | packages/minidb | packages/minidb/src/cluster/topology.ts | - | unused-file | pending | - |  |
| D2234 | A | file | packages/minidb | packages/minidb/src/cluster/types.ts | - | unused-file | pending | - |  |
| D2235 | A | file | packages/minidb | packages/minidb/src/cluster/utils.ts | - | unused-file | pending | - |  |
| D2236 | A | file | packages/minidb | packages/minidb/src/cluster/wipe.ts | - | unused-file | pending | - |  |
| D2237 | A | file | packages/minidb | packages/minidb/src/compaction.ts | - | unused-file | pending | - |  |
| D2238 | A | file | packages/minidb | packages/minidb/src/compound-index.ts | - | unused-file | pending | - |  |
| D2239 | A | file | packages/minidb | packages/minidb/src/dt-index.ts | - | unused-file | pending | - |  |
| D2240 | A | file | packages/minidb | packages/minidb/src/error-classification.ts | - | unused-file | pending | - |  |
| D2241 | A | file | packages/minidb | packages/minidb/src/generation-builder.ts | - | unused-file | pending | - |  |
| D2242 | A | file | packages/minidb | packages/minidb/src/generation-files.ts | - | unused-file | pending | - |  |
| D2243 | A | file | packages/minidb | packages/minidb/src/generation-loader.ts | - | unused-file | pending | - |  |
| D2244 | A | file | packages/minidb | packages/minidb/src/generation.ts | - | unused-file | pending | - |  |
| D2245 | A | file | packages/minidb | packages/minidb/src/index-admin.ts | - | unused-file | pending | - |  |
| D2246 | A | file | packages/minidb | packages/minidb/src/index-manager.ts | - | unused-file | pending | - |  |
| D2247 | A | file | packages/minidb | packages/minidb/src/lifecycle-status.ts | - | unused-file | pending | - |  |
| D2248 | A | file | packages/minidb | packages/minidb/src/lifecycle.ts | - | unused-file | pending | - |  |
| D2249 | A | file | packages/minidb | packages/minidb/src/lockfile.ts | - | unused-file | pending | - |  |
| D2250 | A | file | packages/minidb | packages/minidb/src/maintenance.ts | - | unused-file | pending | - |  |
| D2251 | A | file | packages/minidb | packages/minidb/src/memory-guard.ts | - | unused-file | pending | - |  |
| D2252 | A | file | packages/minidb | packages/minidb/src/mini-db.ts | - | unused-file | pending | - |  |
| D2253 | A | file | packages/minidb | packages/minidb/src/op-tracker.ts | - | unused-file | pending | - |  |
| D2254 | A | file | packages/minidb | packages/minidb/src/options.ts | - | unused-file | pending | - |  |
| D2255 | A | file | packages/minidb | packages/minidb/src/query-engine.ts | - | unused-file | pending | - |  |
| D2256 | A | file | packages/minidb | packages/minidb/src/read-path.ts | - | unused-file | pending | - |  |
| D2257 | A | file | packages/minidb | packages/minidb/src/recovery.ts | - | unused-file | pending | - |  |
| D2258 | A | file | packages/minidb | packages/minidb/src/serialize.ts | - | unused-file | pending | - |  |
| D2259 | A | file | packages/minidb | packages/minidb/src/server.ts | - | unused-file | pending | - |  |
| D2260 | A | file | packages/minidb | packages/minidb/src/skiplist.ts | - | unused-file | pending | - |  |
| D2261 | A | file | packages/minidb | packages/minidb/src/snapshot.ts | - | unused-file | pending | - |  |
| D2262 | A | file | packages/minidb | packages/minidb/src/stats.ts | - | unused-file | pending | - |  |
| D2263 | A | file | packages/minidb | packages/minidb/src/store.ts | - | unused-file | pending | - |  |
| D2264 | A | file | packages/minidb | packages/minidb/src/text-index/builder.ts | - | unused-file | pending | - |  |
| D2265 | A | file | packages/minidb | packages/minidb/src/text-index/image.ts | - | unused-file | pending | - |  |
| D2266 | A | file | packages/minidb | packages/minidb/src/text-index/index.ts | - | unused-file | pending | - |  |
| D2267 | A | file | packages/minidb | packages/minidb/src/text-index/types.ts | - | unused-file | pending | - |  |
| D2268 | A | file | packages/minidb | packages/minidb/src/text-registry.ts | - | unused-file | pending | - |  |
| D2269 | A | file | packages/minidb | packages/minidb/src/value-codec.ts | - | unused-file | pending | - |  |
| D2270 | A | file | packages/minidb | packages/minidb/src/wal-group.ts | - | unused-file | pending | - |  |
| D2271 | A | file | packages/minidb | packages/minidb/src/wal.ts | - | unused-file | pending | - |  |
| D2272 | A | file | packages/minidb | packages/minidb/src/wipe.ts | - | unused-file | pending | - |  |
| D2273 | A | file | packages/minidb | packages/minidb/src/worker/text-build-worker.ts | - | unused-file | pending | - |  |
| D2274 | A | file | packages/minidb | packages/minidb/src/worker/text-build.ts | - | unused-file | pending | - |  |
| D2275 | A | file | packages/minidb | packages/minidb/src/write-path.ts | - | unused-file | pending | - |  |
| D2276 | A | file | packages/testkit | packages/testkit/src/fixtures/mcp-server-process.ts | - | unused-file | pending | - |  |
| D2277 | A | file | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/measure-4521.ts | - | unused-file | pending | - |  |
| D2278 | A | file | scripts/prompt-optimizer/src | scripts/prompt-optimizer/src/render-fixture.ts | - | unused-file | pending | - |  |
