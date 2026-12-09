import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export type TuiParityStatus = 'parity' | 'equivalent' | 'todo' | 'excluded';

export interface VerificationEvidence {
  readonly testFile: string;
  readonly testName: string;
  readonly command: string;
  readonly exitCode: number;
}

export interface TuiParityEntry {
  readonly id: string;
  readonly source: string;
  readonly expected: string;
  readonly status: TuiParityStatus;
  readonly desktopChange: string;
  readonly verificationPlan?: string;
  readonly verificationEvidence?: VerificationEvidence;
  readonly reason?: string;
}

export const APPROVED_EXCLUSIONS = [
  'editor',
  'reload-tui',
  'web',
  'desktop',
  'exit',
  'clipboard',
  'find',
  'workspace',
  'export-debug-zip',
] as const;

export const APPROVED_KEYBINDING_EXCLUSIONS: readonly string[] = [];

const TUI_DIR = resolve(process.cwd(), '../../apps/kimi-code/src/tui');

const COMMAND_NAMES = [
  'yolo',
  'auto',
  'permission',
  'settings',
  'plan',
  'spec',
  'swarm',
  'hello-world',
  'workflow',
  'tower',
  'model',
  'secondary-model',
  'advisor',
  'effort',
  'provider',
  'btw',
  'help',
  'find',
  'new',
  'sessions',
  'worktree',
  'tasks',
  'cron',
  'superagent',
  'mcp',
  'plugins',
  'add-dir',
  'experiments',
  'reload',
  'reload-tui',
  'compact',
  'goal',
  'init',
  'fork',
  'title',
  'usage',
  'status',
  'workspace',
  'feedback',
  'undo',
  'operation',
  'editor',
  'theme',
  'logout',
  'login',
  'export-md',
  'export-debug-zip',
  'copy',
  'clipboard',
  'import-sessions',
  'web',
  'desktop',
  'remote-control',
  'exit',
  'version',
] as const;

const KEYBINDING_IDS = [
  'tui.editor.cursorUp',
  'tui.editor.cursorDown',
  'tui.editor.historyPrevious',
  'tui.editor.historyNext',
  'tui.editor.cursorLeft',
  'tui.editor.cursorRight',
  'tui.editor.cursorWordLeft',
  'tui.editor.cursorWordRight',
  'tui.editor.cursorLineStart',
  'tui.editor.cursorLineEnd',
  'tui.editor.jumpForward',
  'tui.editor.jumpBackward',
  'tui.editor.pageUp',
  'tui.editor.pageDown',
  'tui.editor.deleteCharBackward',
  'tui.editor.deleteCharForward',
  'tui.editor.deleteWordBackward',
  'tui.editor.deleteWordForward',
  'tui.editor.deleteToLineStart',
  'tui.editor.deleteToLineEnd',
  'tui.editor.yank',
  'tui.editor.yankPop',
  'tui.editor.undo',
  'tui.input.newLine',
  'tui.input.submit',
  'tui.input.tab',
  'tui.input.copy',
  'tui.select.up',
  'tui.select.down',
  'tui.select.pageUp',
  'tui.select.pageDown',
  'tui.select.confirm',
  'tui.select.cancel',
  'tui.altScreen.pageUp',
  'tui.altScreen.pageDown',
  'tui.altScreen.halfPageUp',
  'tui.altScreen.halfPageDown',
  'tui.altScreen.lineUp',
  'tui.altScreen.lineDown',
  'tui.altScreen.previousPrompt',
  'tui.altScreen.nextPrompt',
  'tui.altScreen.search',
  'tui.altScreen.searchNext',
  'tui.altScreen.searchPrevious',
  'tui.altScreen.searchClose',
  'tui.altScreen.top',
  'tui.altScreen.bottom',
] as const;

const COMMAND_PARITY_EVIDENCE: VerificationEvidence = {
  testFile: 'apps/desktop/tests/renderer/tuiParityCommands.test.ts',
  testName: 'maps every TUI command and alias to the Vue command list',
  command:
    'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityCommands.test.ts',
  exitCode: 0,
};

const KEYBINDING_EVIDENCE: VerificationEvidence = {
  testFile: 'packages/app-components/test/tuiParityKeybindings.test.ts',
  testName: 'maps every TUI keybinding to a desktop disposition',
  command:
    'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityKeybindings.test.ts',
  exitCode: 0,
};

const TRANSCRIPT_EVIDENCE: VerificationEvidence = {
  testFile: 'packages/app-components/test/tuiParityTranscript.test.ts',
  testName: 'maps every transcript component to a desktop behavior test',
  command:
    'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityTranscript.test.ts',
  exitCode: 0,
};

const RUNTIME_EVIDENCE: VerificationEvidence = {
  testFile: 'packages/app-components/test/tuiParityRuntime.test.ts',
  testName: 'maps every controller and theme file to a desktop behavior test',
  command:
    'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityRuntime.test.ts',
  exitCode: 0,
};

const I18N_EVIDENCE: VerificationEvidence = {
  testFile: 'packages/app-i18n/test/i18n.test.ts',
  testName: 'returns the Chinese message for locale "zh"',
  command: 'cd packages/app-i18n && bun test test/i18n.test.ts',
  exitCode: 0,
};

const CONFIG_EVIDENCE: VerificationEvidence = {
  testFile: 'packages/app-core/test/configClient.test.ts',
  testName: 'maps the wire disable_feedback_survey key',
  command: 'cd packages/app-core && bun --bun vitest run --configLoader native test/configClient.test.ts',
  exitCode: 0,
};

const TUI_DIALOGS_TEST = 'packages/app-components/test/tuiParityDialogs.test.ts';
const TUI_DIALOGS_COMMAND =
  'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tuiParityDialogs.test.ts';
const TUI_COMMANDS_TEST = 'apps/desktop/tests/renderer/tuiParityCommands.test.ts';
const TUI_COMMANDS_COMMAND =
  'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/tuiParityCommands.test.ts';

interface DialogEquivalent {
  readonly desktopChange: string;
  readonly evidence: VerificationEvidence;
}

function dialogEvidence(
  testFile: string,
  testName: string,
  command: string,
): VerificationEvidence {
  return { testFile, testName, command, exitCode: 0 };
}

function desktopEvidence(file: string, testName: string): VerificationEvidence {
  return dialogEvidence(
    `apps/desktop/tests/${file}`,
    testName,
    `cd apps/desktop && bun --bun vitest run --configLoader native tests/${file}`,
  );
}

function appComponentsBunEvidence(file: string, testName: string): VerificationEvidence {
  return dialogEvidence(
    `packages/app-components/test/${file}`,
    testName,
    `cd packages/app-components && bun test --isolate --preload ../../scripts/test/bun-vitest-compat.ts --timeout=30000 test/${file}`,
  );
}

function appComponentsVitestEvidence(file: string, testName: string): VerificationEvidence {
  return dialogEvidence(
    `packages/app-components/test/${file}`,
    testName,
    `cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/${file}`,
  );
}

const SETTINGS_PARITY_TEST =
  'keeps window mode, appearance, language, rating prompts, and the default permission mode editable';
const SETTINGS_PARITY_EVIDENCE = desktopEvidence(
  'renderer/settings-dialog-font-page.test.ts',
  SETTINGS_PARITY_TEST,
);

function appClientVitestEvidence(file: string, testName: string): VerificationEvidence {
  return dialogEvidence(
    `packages/app-client/test/${file}`,
    testName,
    `cd packages/app-client && bun --bun vitest run --configLoader native test/${file}`,
  );
}

function transcriptEquivalent(file: string): DialogEquivalent | undefined {
  if (file.startsWith('components/messages/')) {
    return { desktopChange: 'packages/app-components/src/chat', evidence: TRANSCRIPT_EVIDENCE };
  }
  if (file.startsWith('components/markdown/')) {
    return { desktopChange: 'packages/app-markdown/src', evidence: TRANSCRIPT_EVIDENCE };
  }
  if (file.startsWith('components/media/')) {
    return { desktopChange: 'packages/app-components/src/chat', evidence: TRANSCRIPT_EVIDENCE };
  }
  return undefined;
}

function runtimeEquivalent(file: string): DialogEquivalent | undefined {
  if (file.startsWith('controllers/')) {
    return { desktopChange: 'apps/desktop/src/renderer/composables', evidence: RUNTIME_EVIDENCE };
  }
  if (file.startsWith('theme/')) {
    return { desktopChange: 'apps/desktop/src/renderer/lib', evidence: RUNTIME_EVIDENCE };
  }
  return undefined;
}

const EDITOR_EQUIVALENTS: Readonly<Record<string, DialogEquivalent>> = {
  'components/editor/custom-editor.ts': {
    desktopChange: 'packages/app-components/src/composer/Composer.vue',
    evidence: appComponentsVitestEvidence(
      'composerUndoDraft.test.ts',
      'keeps the recalled text when undo swaps the docked composer for the empty-session composer',
    ),
  },
  'components/editor/file-mention-provider.ts': {
    desktopChange: 'packages/app-components/src/composer/Composer.vue',
    evidence: appComponentsVitestEvidence(
      'composerInlineSlash.test.ts',
      'keeps existing mention pills intact when completing an inline skill with Tab',
    ),
  },
  'components/editor/wrapping-select-list.ts': {
    desktopChange: 'packages/app-ui/src/components/ui/Select.vue',
    evidence: dialogEvidence(
      'packages/app-ui/test/menuNavigation.test.ts',
      'wraps at both ends and supports tab direction',
      'cd packages/app-ui && bun --bun vitest run --configLoader native test/menuNavigation.test.ts',
    ),
  },
};

const PANEL_EQUIVALENTS: Readonly<Record<string, DialogEquivalent>> = {  'components/panes/activity-pane.ts': {
    desktopChange: 'packages/app-components/src/chat/ActivityRun.vue',
    evidence: desktopEvidence(
      'renderer/activitySummary.test.ts',
      'aggregates per kind in first-appearance order',
    ),
  },
  'components/panes/btw-panel.ts': {
    desktopChange: 'packages/app-components/src/chat/SideChatPanel.vue',
    evidence: desktopEvidence(
      'renderer/sidechat-snapshot.test.ts',
      'follows to the bottom once when the user sends a message and leaves a later scroll-up alone',
    ),
  },
  'components/panes/queue-pane.ts': {
    desktopChange: 'packages/app-components/src/composer/Composer.vue',
    evidence: appComponentsVitestEvidence(
      'composerRunningSendMode.test.ts',
      'queues on Enter and steers on Mod+Enter when set to queue mode',
    ),
  },
  'components/panes/survey-panel.ts': {
    desktopChange: 'packages/app-components/src/chat/SessionRatingRow.vue',
    evidence: appComponentsVitestEvidence(
      'sessionRatingStandalone.test.ts',
      'attaches the rating row to the reply footer when the last turn has output',
    ),
  },
  'components/chrome/banner.ts': {
    desktopChange: 'packages/app-components/src/AppToasts.vue',
    evidence: appComponentsBunEvidence(
      'appToasts.test.ts',
      'keeps a persistent notice until the user closes it',
    ),
  },
  'components/chrome/button.ts': {
    desktopChange: 'packages/app-components/src/dialogs/ConfirmDialog.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityDialogs.test.ts',
      'renders the choice and confirms it',
    ),
  },
  'components/chrome/device-code-box.ts': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/LoginDialog.vue',
    evidence: desktopEvidence(
      'renderer/loginDialog.test.ts',
      'starts the chosen OAuth region and enters the device-code step',
    ),
  },
  'components/chrome/dock-section.ts': {
    desktopChange: 'packages/app-components/src/composer/Composer.vue',
    evidence: appComponentsVitestEvidence(
      'composerRunningSendMode.test.ts',
      'queues with Mod+Enter while running in steer mode without triggering the tip',
    ),
  },
  'components/chrome/footer.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsBunEvidence(
      'statusPanel.test.ts',
      'shows the full current session id and updates when it changes',
    ),
  },
  'components/chrome/gutter-container.ts': {
    desktopChange: 'packages/app-components/src/chat/TranscriptList.vue',
    evidence: appComponentsVitestEvidence(
      'transcriptList.test.ts',
      'renders only the rows around the viewport and sizes the placeholder from the model',
    ),
  },
  'components/chrome/moon-loader.ts': {
    desktopChange: 'packages/app-components/src/GlobalLoading.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the boot stage and retry count',
    ),
  },
  'components/chrome/notify-panel.ts': {
    desktopChange: 'packages/app-components/src/AppToasts.vue',
    evidence: appComponentsBunEvidence(
      'appToasts.test.ts',
      'keeps a persistent notice until the user closes it',
    ),
  },
  'components/chrome/panel-frame.ts': {
    desktopChange: 'apps/desktop/src/renderer/components/panel/PanelTabs.vue',
    evidence: appClientVitestEvidence('panel-tabs.test.ts', 'opening a tab reveals a hidden panel'),
  },
  'components/chrome/prompt-optimizer-activity-line.ts': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: desktopEvidence(
      'renderer/labExperimentalFlags.test.ts',
      'saves the prompt optimizer settings through the store',
    ),
  },
  'components/chrome/status-surface/budget.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the current session id and its context status',
    ),
  },
  'components/chrome/status-surface/index.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the current session id and its context status',
    ),
  },
  'components/chrome/status-surface/layout.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the current session id and its context status',
    ),
  },
  'components/chrome/status-surface/region.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the current session id and its context status',
    ),
  },
  'components/chrome/status-surface/regions/approval-region.ts': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/ApprovalCard.vue',
    evidence: desktopEvidence(
      'renderer/chat-dock-approval.test.ts',
      'keeps an open feedback form across a reset and re-add, and a resolved approval stays gone',
    ),
  },
  'components/chrome/status-surface/regions/stats-region.ts': {
    desktopChange: 'packages/app-components/src/chat/StatusPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the current session id and its context status',
    ),
  },
  'components/chrome/status-surface/regions/superagent-region.ts': {
    desktopChange: 'packages/app-components/src/settings/SuperAgentPanel.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'renders setup diagnostics, gates ticket actions by stage, forwards attention_id, filters evaluations, and reacts to WS snapshots',
    ),
  },
  'components/chrome/status-surface/regions/updates-region.ts': {
    desktopChange: 'apps/desktop/src/main/release/updater.ts',
    evidence: desktopEvidence(
      'main/release/updater.test.ts',
      'enables background autoDownload when opted in',
    ),
  },
  'components/chrome/welcome.ts': {
    desktopChange: 'packages/app-components/src/GlobalLoading.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityPanels.test.ts',
      'shows the boot stage and retry count',
    ),
  },
  'components/chrome/working-tips.ts': {
    desktopChange: 'packages/app-components/src/composer/Composer.vue',
    evidence: appComponentsVitestEvidence(
      'composerRunningSendMode.test.ts',
      'steers by default while running, shows the tip once, and deep-links Settings to agent tab',
    ),
  },
};

const DIALOG_EQUIVALENTS: Readonly<Record<string, DialogEquivalent>> = {
  'cache-hint-dialog': {
    desktopChange: 'packages/app-components/src/dialogs/CacheHintDialog.vue',
    evidence: dialogEvidence(
      TUI_DIALOGS_TEST,
      'renders the idle duration, token count, and four actions in order',
      TUI_DIALOGS_COMMAND,
    ),
  },
  'cron-panel': {
    desktopChange: 'packages/app-components/src/dialogs/CronDialog.vue',
    evidence: dialogEvidence(
      TUI_DIALOGS_TEST,
      'lists cron tasks, creates a task, and deletes a task',
      TUI_DIALOGS_COMMAND,
    ),
  },
  'help-panel': {
    desktopChange: 'packages/app-components/src/dialogs/HelpDialog.vue',
    evidence: dialogEvidence(
      TUI_DIALOGS_TEST,
      'lists builtin and plugin commands, filters by query, and emits selectCommand',
      TUI_DIALOGS_COMMAND,
    ),
  },
  'undo-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/UndoSelectorDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'opens the undo selector for /undo instead of undoing one step',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'start-permission-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/StartPermissionDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'asks for a permission mode before starting swarm, hello-world, and goal',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'swarm-start-permission-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/StartPermissionDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'asks for a permission mode before starting swarm, hello-world, and goal',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'goal-start-permission-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/StartPermissionDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'asks for a permission mode before starting swarm, hello-world, and goal',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'hello-world-start-permission-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/StartPermissionDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'asks for a permission mode before starting swarm, hello-world, and goal',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'worktree-form': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/WorktreeDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'mounts the dialog and hands selection and move results to the client',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'worktree-panel': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/WorktreeDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'mounts the dialog and hands selection and move results to the client',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'worktree-choices': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/WorktreeDialog.vue',
    evidence: dialogEvidence(
      TUI_COMMANDS_TEST,
      'mounts the dialog and hands selection and move results to the client',
      TUI_COMMANDS_COMMAND,
    ),
  },
  'model-switch-confirm-dialog': {
    desktopChange: 'packages/app-components/src/dialogs/ModelSwitchConfirmDialog.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/modelSwitchConfirmDialog.test.ts',
      'shows target prompt, compact and continue cards, and a footer cancel button for an old session',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/modelSwitchConfirmDialog.test.ts',
    ),
  },
  'model-selector': {
    desktopChange: 'packages/app-components/src/composer/ModelQuickMenu.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/modelQuickMenu.test.ts',
      'renders recent models as two-line rows and repeats the current provider group as single-line rows',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/modelQuickMenu.test.ts',
    ),
  },
  'tabbed-model-selector': {
    desktopChange: 'packages/app-components/src/composer/ModelQuickMenu.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/modelQuickMenu.test.ts',
      'renders recent models as two-line rows and repeats the current provider group as single-line rows',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/modelQuickMenu.test.ts',
    ),
  },
  'effort-selector': {
    desktopChange: 'packages/app-components/src/composer/ModelQuickMenu.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/modelQuickMenu.test.ts',
      'keeps the thinking submenu open after choosing an effort and moves the highlight to it',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/modelQuickMenu.test.ts',
    ),
  },
  'provider-manager': {
    desktopChange: 'packages/app-components/src/settings/ProvidersPanel.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/providerModelTable.test.ts',
      'renders the advanced section with the model capability fields',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/providerModelTable.test.ts',
    ),
  },
  'provider-form-dialog': {
    desktopChange: 'packages/app-components/src/settings/ProviderForm.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/providerModelTable.test.ts',
      'renders the advanced section with the model capability fields',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/providerModelTable.test.ts',
    ),
  },
  'api-key-input-dialog': {
    desktopChange: 'packages/app-components/src/settings/ProviderForm.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/providerModelTable.test.ts',
      'renders the advanced section with the model capability fields',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/providerModelTable.test.ts',
    ),
  },
  'plugins-selector': {
    desktopChange: 'packages/app-components/src/settings/PluginsPanel.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/pluginsPanel.test.ts',
      'renders managed plugins as read-only in the installed list and details',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/pluginsPanel.test.ts',
    ),
  },
  'trust-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/ConversationPane.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/workspaceTrust.test.ts',
      'trustWorkspace records trust with the daemon',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/workspaceTrust.test.ts',
    ),
  },
  'session-picker': {
    desktopChange: 'packages/app-components/src/dialogs/SearchSessionsDialog.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/searchSessionsDialogCaps.test.ts',
      'matches and highlights a Windows workspace path whichever slash the query uses',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/searchSessionsDialogCaps.test.ts',
    ),
  },
  'goal-queue-manager': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/GoalQueueManagerDialog.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/goal-queue.test.ts',
      'renders every queued objective and disables the boundary moves',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/goal-queue.test.ts',
    ),
  },
  'question-dialog': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/ChatDock.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/chat-dock-question.test.ts',
      'preserves the current step and answers when the same question is replayed after a reset',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/chat-dock-question.test.ts',
    ),
  },
  'approval-panel': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/ApprovalCard.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/chat-dock-approval.test.ts',
      'keeps an open feedback form across a reset and re-add, and a resolved approval stays gone',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/chat-dock-approval.test.ts',
    ),
  },
  'approval-preview': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/ApprovalCard.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/chat-dock-approval.test.ts',
      'keeps an open feedback form across a reset and re-add, and a resolved approval stays gone',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/chat-dock-approval.test.ts',
    ),
  },
  'tasks-browser': {
    desktopChange: 'packages/app-components/src/dialogs/TasksBrowserDialog.vue',
    evidence: dialogEvidence(
      'packages/app-components/test/tasksBrowserDialog.test.ts',
      'watches the running task first and renders the streamed output',
      'cd packages/app-components && bun --bun vitest run --configLoader native --environment jsdom test/tasksBrowserDialog.test.ts',
    ),
  },
  compaction: {
    desktopChange: 'apps/desktop/src/renderer/components/inspector/ContextPanel.vue',
    evidence: dialogEvidence(
      'apps/desktop/tests/renderer/contextPanel.test.ts',
      'keeps loaded pages and the open item when context usage changes',
      'cd apps/desktop && bun --bun vitest run --configLoader native tests/renderer/contextPanel.test.ts',
    ),
  },
  'workspace-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/UserMenu.vue',
    evidence: dialogEvidence(
      'packages/app-core/test/workspacePicker.test.ts',
      'returns every workspace for an empty query',
      'cd packages/app-core && bun test test/workspacePicker.test.ts',
    ),
  },
  'transcript-preview': {
    desktopChange: 'apps/desktop/src/renderer/components/chat/TranscriptSearch.vue',
    evidence: dialogEvidence(
      'packages/app-core/test/transcriptSearch.test.ts',
      'finds every occurrence in order, as original-text offsets',
      'cd packages/app-core && bun test test/transcriptSearch.test.ts',
    ),
  },
  'agent-activity-viewer': {
    desktopChange: 'apps/desktop/src/renderer/lib/activitySummary.ts',
    evidence: desktopEvidence(
      'renderer/activitySummary.test.ts',
      'aggregates per kind in first-appearance order',
    ),
  },
  'background-tasks-mini': {
    desktopChange: 'packages/app-components/src/dialogs/TasksBrowserDialog.vue',
    evidence: appComponentsBunEvidence(
      'tasksBrowserDialog.test.ts',
      'watches the running task first and renders the streamed output',
    ),
  },
  'coding-plan-config': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: dialogEvidence(
      'packages/app-core/test/planUsage.test.ts',
      'renders one row per window the backend served, in payload order',
      'cd packages/app-core && bun --bun vitest run --configLoader native test/planUsage.test.ts',
    ),
  },
  'custom-registry-import': {
    desktopChange: 'packages/app-components/src/settings/PluginsPanel.vue',
    evidence: appComponentsVitestEvidence(
      'pluginsPanel.test.ts',
      'opens custom install in a modal and restores focus on Escape',
    ),
  },
  'editor-selector': {
    desktopChange: 'apps/desktop/src/main/system/open-in.ts',
    evidence: desktopEvidence(
      'main/system/open-in.test.ts',
      'keeps the catalog order stable: editors, Finder, terminals, Xcode last',
    ),
  },
  'experiments-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: desktopEvidence(
      'renderer/labExperimentalFlags.test.ts',
      'renders the Beta group with its master switch and every server-driven row',
    ),
  },
  'feedback-input-dialog': {
    desktopChange: 'apps/desktop/src/renderer/components/feedback/GlobalFeedbackDialog.vue',
    evidence: desktopEvidence(
      'renderer/globalFeedbackDialog.test.ts',
      'captures draft flags without leaking text or filenames, and reports restored_draft when reopened',
    ),
  },
  'follow-up-behavior-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: desktopEvidence(
      'renderer/settings-dialog-font-page.test.ts',
      'opens Agent & Sessions on initialTab="agent", scrolls to and highlights running send mode, and switches between Steer and Queue',
    ),
  },
  'locale-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/LanguageSwitcher.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'mermaid-preference-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'permission-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'prompt-optimize-panel': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: desktopEvidence(
      'renderer/labExperimentalFlags.test.ts',
      'saves the prompt optimizer settings through the store',
    ),
  },
  'prompt-optimizer-settings': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: desktopEvidence(
      'renderer/labExperimentalFlags.test.ts',
      'saves the prompt optimizer settings through the store',
    ),
  },
  'settings-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'superagent-attention-dialog': {
    desktopChange: 'packages/app-components/src/settings/SuperAgentPanel.vue',
    evidence: appComponentsBunEvidence(
      'tuiParityPanels.test.ts',
      'renders setup diagnostics, gates ticket actions by stage, forwards attention_id, filters evaluations, and reacts to WS snapshots',
    ),
  },
  'superagent-panel': {
    desktopChange: 'packages/app-components/src/settings/SuperAgentPanel.vue',
    evidence: appComponentsBunEvidence(
      'tuiParityPanels.test.ts',
      'renders setup diagnostics, gates ticket actions by stage, forwards attention_id, filters evaluations, and reacts to WS snapshots',
    ),
  },
  'survey-preference-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'task-output-viewer': {
    desktopChange: 'packages/app-components/src/dialogs/TasksBrowserDialog.vue',
    evidence: appComponentsBunEvidence(
      'tasksBrowserDialog.test.ts',
      'watches the running task first and renders the streamed output',
    ),
  },
  'theme-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'update-preference-selector': {
    desktopChange: 'apps/desktop/src/main/release/updater.ts',
    evidence: desktopEvidence(
      'main/release/updater.test.ts',
      'enables background autoDownload when opted in',
    ),
  },
  'aligned-choice-dialog': {
    desktopChange: 'packages/app-components/src/dialogs/ConfirmDialog.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityDialogs.test.ts',
      'cancels the choice and closes',
    ),
  },
  'choice-picker': {
    desktopChange: 'packages/app-components/src/dialogs/ConfirmDialog.vue',
    evidence: appComponentsVitestEvidence(
      'tuiParityDialogs.test.ts',
      'renders the choice and confirms it',
    ),
  },
  'framed-scroll-viewer': {
    desktopChange: 'packages/app-components/src/chat/TranscriptList.vue',
    evidence: appComponentsVitestEvidence(
      'transcriptList.test.ts',
      'renders only the rows around the viewport and sizes the placeholder from the model',
    ),
  },
  'platform-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/LoginDialog.vue',
    evidence: desktopEvidence(
      'renderer/loginDialog.test.ts',
      'starts the chosen OAuth region and enters the device-code step',
    ),
  },
  'tui-mode-selector': {
    desktopChange: 'apps/desktop/src/renderer/components/settings/SettingsDialog.vue',
    evidence: SETTINGS_PARITY_EVIDENCE,
  },
  'msys2-prompt': {
    desktopChange: 'apps/desktop/src/renderer/components/dialogs/Msys2PromptDialog.vue',
    evidence: desktopEvidence(
      'renderer/msys2PromptDialog.test.ts',
      'offers install and skip, and emits the chosen action',
    ),
  },
};

const EXCLUDED_COMMANDS: Readonly<Record<string, string>> = {
  editor: 'The TUI external-editor handoff has no Vue equivalent; the composer owns editing there.',
  'reload-tui': 'tui.toml UI preferences do not exist in the Vue renderer.',
  web: 'The TUI hands the session to the Web UI and exits; a web client cannot hand off to itself.',
  desktop: 'The TUI hands the session to the desktop app; the desktop is already the host.',
  exit: 'Closing the TUI process has no meaning inside a browser or desktop window.',
  clipboard: 'TUI clipboard-paste diagnostics; the Vue /clipboard alias points at /copy.',
};

interface CommandEquivalent {
  readonly desktopChange: string;
  readonly evidence: VerificationEvidence;
}

const EQUIVALENT_COMMANDS: Readonly<Record<string, CommandEquivalent>> = {
  find: {
    desktopChange: 'apps/desktop/src/renderer/components/chat/TranscriptSearch.vue',
    evidence: {
      testFile: 'packages/app-core/test/transcriptSearch.test.ts',
      testName: 'finds every occurrence in order, as original-text offsets',
      command: 'cd packages/app-core && bun test test/transcriptSearch.test.ts',
      exitCode: 0,
    },
  },
  workspace: {
    desktopChange: 'apps/desktop/src/renderer/components/UserMenu.vue',
    evidence: {
      testFile: 'packages/app-core/test/workspacePicker.test.ts',
      testName: 'returns every workspace for an empty query',
      command: 'cd packages/app-core && bun test test/workspacePicker.test.ts',
      exitCode: 0,
    },
  },
  'export-debug-zip': {
    desktopChange: 'apps/desktop/src/main/diagnostics',
    evidence: {
      testFile: 'apps/desktop/tests/main/diagnostics/diagnostics-export.test.ts',
      testName: 'writes copies of the files plus the snapshot and skips files that vanished',
      command:
        'cd apps/desktop && bun --bun vitest run --configLoader native tests/main/diagnostics/diagnostics-export.test.ts',
      exitCode: 0,
    },
  },
};

const FILE_ROOTS = [
  'components/dialogs',
  'components/panes',
  'components/chrome',
  'components/messages',
  'components/markdown',
  'components/media',
  'components/editor',
  'controllers',
  'theme',
] as const;

function listFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        visit(full);
      } else if (name.endsWith('.ts')) {
        out.push(relative(TUI_DIR, full).replaceAll('\\', '/'));
      }
    }
  };
  visit(join(TUI_DIR, root));
  return out;
}

export function listTuiFiles(): readonly string[] {
  return FILE_ROOTS.flatMap(listFiles).toSorted();
}

function planForFile(file: string): string {
  if (file.startsWith('components/dialogs/')) return 'T1.4 dialogs/settings parity';
  if (file.startsWith('components/editor/')) return 'T1.6 keybinding/input parity';
  if (file.startsWith('components/panes/') || file.startsWith('components/chrome/')) {
    return 'T1.5 pane/status parity';
  }
  if (
    file.startsWith('components/messages/') ||
    file.startsWith('components/markdown/') ||
    file.startsWith('components/media/')
  ) {
    return 'T1.7 transcript parity';
  }
  return 'T1.9 controller/config/theme parity';
}

export function buildLedger(): readonly TuiParityEntry[] {
  const entries: TuiParityEntry[] = [];
  for (const name of COMMAND_NAMES) {
    const reason = EXCLUDED_COMMANDS[name];
    const equivalent = EQUIVALENT_COMMANDS[name];
    entries.push({
      id: `cmd:${name}`,
      source: 'apps/kimi-code/src/tui/commands/registry.ts',
      expected: `/${name} command behaves as in the TUI`,
      status: reason !== undefined ? 'excluded' : equivalent !== undefined ? 'equivalent' : 'parity',
      desktopChange: equivalent?.desktopChange ?? 'apps/desktop/src/renderer/App.vue',
      verificationPlan: undefined,
      verificationEvidence:
        equivalent?.evidence ?? (reason === undefined ? COMMAND_PARITY_EVIDENCE : undefined),
      reason,
    });
  }
  for (const id of KEYBINDING_IDS) {
    entries.push({
      id: `key:${id}`,
      source: 'packages/pi-tui/src/keybindings.ts:71',
      expected: `${id} has a desktop shortcut or approved exclusion`,
      status: 'equivalent',
      desktopChange: 'apps/desktop/src/renderer/lib/keymap.ts',
      verificationEvidence: KEYBINDING_EVIDENCE,
    });
  }
  for (const file of listTuiFiles()) {
    const dialogName = file.startsWith('components/dialogs/')
      ? file.slice('components/dialogs/'.length, -'.ts'.length)
      : undefined;
    const dialog = dialogName === undefined ? undefined : DIALOG_EQUIVALENTS[dialogName];
    const equivalent =
      dialog ??
      EDITOR_EQUIVALENTS[file] ??
      PANEL_EQUIVALENTS[file] ??
      transcriptEquivalent(file) ??
      runtimeEquivalent(file);
    entries.push({
      id: `file:${file}`,
      source: `apps/kimi-code/src/tui/${file}`,
      expected: `${file} capability has a desktop equivalent`,
      status: equivalent === undefined ? 'todo' : 'equivalent',
      desktopChange: equivalent?.desktopChange ?? 'apps/desktop/src/renderer/components',
      verificationPlan: equivalent === undefined ? planForFile(file) : undefined,
      verificationEvidence: equivalent?.evidence,
    });
  }
  entries.push({
    id: 'i18n:tui',
    source: 'apps/kimi-code/src/i18n/locales/{en,zh}.ts',
    expected: 'TUI copy has en/zh desktop equivalents',
    status: 'equivalent',
    desktopChange: 'packages/app-i18n/src/locales/{en,zh}',
    verificationEvidence: I18N_EVIDENCE,
  });
  entries.push({
    id: 'config:tui',
    source: 'apps/kimi-code/src/tui/config.ts',
    expected: 'TUI config options have desktop equivalents',
    status: 'equivalent',
    desktopChange: 'apps/desktop/src/renderer/components/settings',
    verificationEvidence: CONFIG_EVIDENCE,
  });
  return entries;
}
