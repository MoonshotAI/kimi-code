import {
  ErrorCodes,
  type ExperimentalFeatureState,
  type ModelAlias,
  type PermissionMode,
  type Session,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk';
import { TuiAltScreen, isKittyProtocolActive } from '@moonshot-ai/pi-tui';

import type { Locale } from '#/i18n';
import { getLocale, setLocale, t } from '#/i18n';
import type { ThemeName } from '#/tui/theme';
import { currentTheme, isBuiltInTheme, loadCustomThemeMerged } from '#/tui/theme';
import {
  matchModelSwitchRule,
  peekModelSwitchConfirmConfig,
  resolveModelSwitchHint,
  type ModelSwitchAction,
  type ModelSwitchRule,
} from '#/utils/model-switch-confirm-config';

import { formatTokenCount } from '../../utils/usage/usage-format';
import { EditorSelectorComponent } from '../components/dialogs/editor-selector';
import { EffortSelectorComponent } from '../components/dialogs/effort-selector';
import {
  ExperimentsSelectorComponent,
  type ExperimentalFeatureDraftChange,
} from '../components/dialogs/experiments-selector';
import { FollowUpBehaviorSelectorComponent } from '../components/dialogs/follow-up-behavior-selector';
import { LocaleSelectorComponent } from '../components/dialogs/locale-selector';
import { MermaidPreferenceSelectorComponent } from '../components/dialogs/mermaid-preference-selector';
import { modelDisplayName, segmentsFor } from '../components/dialogs/model-selector';
import { ModelSwitchConfirmDialogComponent } from '../components/dialogs/model-switch-confirm-dialog';
import { PermissionSelectorComponent } from '../components/dialogs/permission-selector';
import {
  PromptOptimizerSettingsComponent,
  type PromptOptimizerSettings,
} from '../components/dialogs/prompt-optimizer-settings';
import {
  CopyOnSelectSelectorComponent,
  formatWheelScrollSpeedLabel,
  ScrollSpeedSelectorComponent,
  SettingsSelectorComponent,
  ThinkingDisplaySelectorComponent,
  ToolCallDensitySelectorComponent,
  type SettingsSelection,
} from '../components/dialogs/settings-selector';
import { SurveyPreferenceSelectorComponent } from '../components/dialogs/survey-preference-selector';
import { TabbedModelSelectorComponent } from '../components/dialogs/tabbed-model-selector';
import { ThemeSelectorComponent } from '../components/dialogs/theme-selector';
import { TuiModeSelectorComponent } from '../components/dialogs/tui-mode-selector';
import { UpdatePreferenceSelectorComponent } from '../components/dialogs/update-preference-selector';
import {
  DEFAULT_MARKDOWN_CONFIG,
  DEFAULT_TUI_CONFIG,
  resolveFollowUpBehavior,
  resolveTuiMode,
  resolveWheelScrollLines,
  saveTuiConfig,
  type FollowUpBehavior,
  type MarkdownConfig,
  type TranscriptConfig,
  type TuiConfig,
  type TuiMode,
  type TuiModeResolution,
  type WheelScrollLines,
} from '../config';
import {
  getNoActiveSessionMessage,
  getTuiModeSwitchBlockedNotice,
  MAIN_AGENT_ID,
} from '../constant/kimi-tui';
import { DOCK_MODEL_SELECTOR_ROWS, DOCK_PREVIEW_ROWS } from '../constant/rendering';
import type { TuiModeSwitchResult } from '../tui-renderer';
import type { QueuedModelSwitch } from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import { setMarkdownMermaidMode, type MermaidRenderMode } from '../utils/markdown-options';
import {
  effectiveModelForHost,
  hasConversationHistory,
  performModelSwitch,
  type ModelSwitchPersistence,
} from '../utils/model-switch';
import { permissionModeDescription, permissionModeDisplayName } from '../utils/permission-mode';
import { isSessionOccupiedError } from '../utils/session-lock-errors';
import type { SlashCommandHost } from './dispatch';
import { setExperimentalFeatures } from './experimental-flags';
import { showUsage } from './info';
import { promptApiKey } from './prompts';

/**
 * The picker warning shown when switching would resend context. With a
 * measured cache baseline it names the actual token count at risk; without
 * one (fresh session, post-compaction, missing usage) it falls back to the
 * static per-switch wording.
 */
function cachedSwitchWarning(host: SlashCommandHost, fallback: string): string {
  const lossTokens = host.estimateSwitchLossTokens?.();
  if (lossTokens === undefined) return fallback;
  return t('tui.messages.configSwitchCachedWarningTokens', {
    tokens: formatTokenCount(lossTokens),
  });
}

// ---------------------------------------------------------------------------
// Plan / Config commands
// ---------------------------------------------------------------------------

const MODEL_PICKER_REFRESH_TIMEOUT_MS = 2_000;

const MODEL_SWITCH_COMPACT_TIMEOUT_MS = 10 * 60 * 1000;

export function currentTuiConfig(host: Pick<SlashCommandHost, 'state'>): TuiConfig {
  return {
    theme: host.state.appState.theme,
    locale: host.state.appState.locale as Locale,
    tuiMode: host.state.appState.tuiMode,
    editorCommand: host.state.appState.editorCommand,
    disablePasteBurst:
      host.state.appState.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst,
    copyOnSelect: host.state.appState.copyOnSelect ?? DEFAULT_TUI_CONFIG.copyOnSelect,
    wheelScrollLines: host.state.appState.wheelScrollLines,
    renderLatex: host.state.appState.renderLatex ?? DEFAULT_TUI_CONFIG.renderLatex ?? true,
    cacheExpiryHint: host.state.appState.cacheExpiryHint ?? DEFAULT_TUI_CONFIG.cacheExpiryHint,
    autoSessionTitle: host.state.appState.autoSessionTitle ?? DEFAULT_TUI_CONFIG.autoSessionTitle,
    followUpBehavior: host.state.appState.followUpBehavior,
    notifications: host.state.appState.notifications,
    upgrade: host.state.appState.upgrade,
    statusLine: host.state.appState.statusLine ?? DEFAULT_TUI_CONFIG.statusLine,
    markdown: host.state.appState.markdown ?? DEFAULT_MARKDOWN_CONFIG,
    transcript: host.state.appState.transcript,
  };
}

/** Pushes the current transcript grouping preferences onto the mounted transcript. */
export function applyTranscriptPresentation(host: Pick<SlashCommandHost, 'state'>): void {
  host.state.transcriptContainer.setPresentationOptions({
    ...host.state.appState.transcript,
    fullscreen: host.state.ui.mode === 'fullscreen',
  });
}

export async function handlePlanCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  const subcmd = args.trim().toLowerCase();
  if (subcmd === 'clear') {
    await session.clearPlan();
    host.showNotice(t('tui.statusMessages.planCleared'));
    return;
  }

  let enabled: boolean;
  if (subcmd.length === 0) enabled = !host.state.appState.planMode;
  else if (subcmd === 'on') enabled = true;
  else if (subcmd === 'off') enabled = false;
  else {
    host.showError(t('tui.messages.configUnknownPlanSubcommand', { subcmd }));
    return;
  }

  // The session may already be in the requested mode (e.g. it was created
  // with config.defaultPlanMode applied), and re-entering plan mode throws.
  if (host.state.appState.planMode === enabled) {
    host.showNotice(
      t(enabled ? 'tui.statusMessages.planModeAlreadyOn' : 'tui.statusMessages.planModeAlreadyOff'),
    );
    return;
  }

  await applyPlanMode(host, session, enabled);
}

async function applyPlanMode(
  host: SlashCommandHost,
  session: Session,
  enabled: boolean,
): Promise<void> {
  try {
    await session.setPlanMode(enabled);
    host.setAppState(enabled ? { planMode: true, towerMode: false } : { planMode: false });
    if (enabled) {
      const plan = await session.getPlan().catch(() => null);
      host.showNotice(
        t('tui.statusMessages.planModeOn'),
        plan?.path !== undefined && plan?.path !== null
          ? t('tui.messages.configPlanPath', { path: plan.path })
          : undefined,
      );
      return;
    }
    host.showNotice(t('tui.statusMessages.planModeOff'));
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.failedToSetPlanMode', { msg }));
  }
}

export async function handleSpecCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }

  const subcmd = args.trim().toLowerCase();
  if (subcmd !== '' && subcmd !== 'on' && subcmd !== 'off' && subcmd !== 'resume') {
    host.showError(t('tui.messages.configUnknownSpecSubcommand', { subcmd }));
    return;
  }

  if (subcmd === 'resume') {
    try {
      await session.resumeSpec();
      host.setAppState({ specMode: true });
      host.showNotice(t('tui.statusMessages.specResumed'));
    } catch (error) {
      host.showError(
        t('tui.statusMessages.failedToResumeSpecMode', { msg: formatErrorMessage(error) }),
      );
    }
    return;
  }

  if (subcmd === 'off' && !host.state.appState.specMode) {
    try {
      await session.discardSpec();
      host.showNotice(t('tui.statusMessages.specModeOff'));
    } catch (error) {
      host.showError(
        t('tui.statusMessages.failedToSetSpecMode', { msg: formatErrorMessage(error) }),
      );
    }
    return;
  }

  const enabled = subcmd === '' ? !host.state.appState.specMode : subcmd === 'on';
  if (host.state.appState.specMode === enabled) {
    host.showNotice(
      t(enabled ? 'tui.statusMessages.specModeAlreadyOn' : 'tui.statusMessages.specModeAlreadyOff'),
    );
    return;
  }

  try {
    await session.setSpecMode(enabled);
    // The engine may refuse the switch (a conflicting mode it cannot leave, a
    // spec directory it cannot create), so confirm the mode actually took
    // before claiming success — the same check `/tower` performs. The read
    // must not *gate* the state write: a failed read is not evidence of
    // success, and reconciling to a value we could not read would strand the
    // UI on a mode the engine may already have left.
    const status = await session.getStatus().catch(() => null);
    // Only a *reported* disagreement is evidence the engine refused. A missing
    // field means this view does not carry the flag, not that the mode is off.
    const reported = status?.specMode;
    if (reported !== undefined && reported !== enabled) {
      host.setAppState({ specMode: reported });
      host.showError(
        enabled
          ? t('tui.statusMessages.failedToSetSpecMode', {
              msg: t('tui.statusMessages.specModeDidNotEnter'),
            })
          : t('tui.statusMessages.failedToSetSpecMode', {
              msg: t('tui.statusMessages.specModeDidNotLeave'),
            }),
      );
      return;
    }
    host.setAppState({ specMode: enabled });
    if (!enabled) {
      host.showNotice(t('tui.statusMessages.specModeOff'));
      return;
    }
    const spec = await session.getSpec().catch(() => null);
    host.showNotice(
      t('tui.statusMessages.specModeOn'),
      spec?.dir !== undefined ? t('tui.messages.configSpecPath', { path: spec.dir }) : undefined,
    );
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.failedToSetSpecMode', { msg }));
  }
}

export async function handleCompactCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(getNoActiveSessionMessage());
    return;
  }
  const customInstruction = args.trim() || undefined;
  try {
    await session.compact({ instruction: customInstruction });
  } catch (error) {
    if (!isSessionOccupiedError(error)) throw error;
    host.showError(formatErrorMessage(error));
  }
}

export async function handleEditorCommand(host: SlashCommandHost, args: string): Promise<void> {
  const command = args.trim();
  if (command.length === 0) {
    showEditorPicker(host);
    return;
  }
  await applyEditorChoice(host, command);
}

export async function handleThemeCommand(host: SlashCommandHost, args: string): Promise<void> {
  const theme = args.trim();
  if (theme.length === 0) {
    showThemePicker(host);
    return;
  }
  if (!isBuiltInTheme(theme)) {
    const custom = await loadCustomThemeMerged(theme);
    if (custom === null) {
      host.showError(t('tui.statusMessages.unknownTheme', { theme }));
      return;
    }
  }
  await applyThemeChoice(host, theme);
}

export async function handleModelCommand(host: SlashCommandHost, args: string): Promise<void> {
  const alias = args.trim();
  await refreshModelsForPicker(host);
  if (alias.length === 0) {
    showModelPicker(host);
    return;
  }
  if (host.state.appState.availableModels[alias] === undefined) {
    host.showError(t('tui.messages.configUnknownModelAlias', { alias }));
    return;
  }
  showModelPicker(host, alias);
}

export async function handleSecondaryModelCommand(
  host: SlashCommandHost,
  args: string,
): Promise<void> {
  const alias = args.trim();
  await refreshModelsForPicker(host);
  const models = pickerModelsForHost(host);
  if (Object.keys(models).length === 0) {
    host.showNotice(
      t('tui.statusMessages.noModelsConfigured'),
      t('tui.statusMessages.noModelsConfiguredSub'),
    );
    return;
  }
  if (alias.length > 0 && models[alias] === undefined) {
    host.showError(t('tui.messages.configUnknownModelAlias', { alias }));
    return;
  }
  const secondary = (await host.harness.getConfig()).secondaryModel;
  // The v2 engine honors a lone legacy `model` key as the fallback pool
  // default — reflect it as the picker's current value.
  const current = secondary?.defaultModel ?? secondary?.model ?? '';
  showSecondaryModelPicker(host, models, current, alias.length > 0 ? alias : undefined);
}

export async function handleAdvisorCommand(host: SlashCommandHost, args: string): Promise<void> {
  const trimmed = args.trim();
  const lowered = trimmed.toLowerCase();
  if (lowered === 'off' || lowered === 'disable') {
    try {
      await host.harness.setConfig({ advisor: { enabled: false } });
    } catch (error) {
      host.showError(
        t('tui.messages.configAdvisorSaveFailed', { error: formatErrorMessage(error) }),
      );
      return;
    }
    host.showStatus(t('tui.messages.configAdvisorDisabled'));
    return;
  }

  const config = await host.harness.getConfig({ reload: true });
  const advisor = config.advisor;
  if (lowered === 'status') {
    if (advisor?.enabled === true && advisor.model) {
      const displayName = modelDisplayName(
        advisor.model,
        host.state.appState.availableModels[advisor.model],
      );
      host.showStatus(
        t('tui.messages.configAdvisorStatusOn', {
          model: displayName,
          effort: advisor.effort ?? 'off',
        }),
      );
    } else {
      host.showStatus(t('tui.messages.configAdvisorStatusOff'));
    }
    return;
  }

  if (lowered === 'on' || lowered === 'enable') {
    const model = advisor?.model ?? host.state.appState.model;
    if (model) {
      const displayName = modelDisplayName(model, host.state.appState.availableModels[model]);
      try {
        await host.harness.setConfig({
          advisor: { enabled: true, ...(advisor?.model ? {} : { model }) },
        });
      } catch (error) {
        host.showError(
          t('tui.messages.configAdvisorSaveFailed', { error: formatErrorMessage(error) }),
        );
        return;
      }
      host.showStatus(
        t('tui.messages.configAdvisorSet', {
          model: displayName,
          effort: advisor?.effort ?? 'off',
        }),
        'success',
      );
      return;
    }
  }

  await refreshModelsForPicker(host);
  const models = pickerModelsForHost(host);
  if (Object.keys(models).length === 0) {
    host.showNotice(
      t('tui.statusMessages.noModelsConfigured'),
      t('tui.statusMessages.noModelsConfiguredSub'),
    );
    return;
  }
  const preselected = lowered === 'on' || lowered === 'enable' ? '' : trimmed;
  if (preselected.length > 0 && models[preselected] === undefined) {
    host.showError(t('tui.messages.configUnknownModelAlias', { alias: preselected }));
    return;
  }
  showAdvisorModelPicker(
    host,
    models,
    advisor?.model ?? '',
    advisor?.effort ?? 'off',
    preselected.length > 0 ? preselected : undefined,
  );
}

export async function handleEffortCommand(host: SlashCommandHost, args: string): Promise<void> {
  const alias = host.state.appState.model;
  const model = host.state.appState.availableModels[alias];
  if (model === undefined) {
    host.showError(t('tui.statusMessages.noModelSelected'));
    return;
  }
  const effective = effectiveModelForHost(host, model);
  const segments = segmentsFor(effective);
  const arg = args.trim().toLowerCase();
  if (arg.length === 0) {
    showEffortPicker(host, effective, segments);
    return;
  }
  if (!segments.includes(arg)) {
    const providerType = host.state.appState.availableProviders[effective.provider]?.type;
    const protocol = effective.protocol ?? providerType;
    if (protocol !== 'anthropic') {
      host.showError(
        t('tui.messages.configUnsupportedEffort', { arg, alias, segments: segments.join(', ') }),
      );
      return;
    }
    const knownEfforts =
      effective.supportEfforts?.join(', ') ?? t('tui.messages.configNoneDeclared');
    host.showStatus(t('tui.messages.configUnknownEffort', { arg, alias, knownEfforts }), 'warning');
  }
  await performModelSwitch(host, alias, arg, 'model');
}

function showEffortPicker(
  host: SlashCommandHost,
  model: ModelAlias,
  segments: readonly string[],
): void {
  const liveEffort = host.state.appState.thinkingEffort;
  const currentValue = segments.includes(liveEffort) ? liveEffort : (segments[0] ?? 'off');
  const alias = host.state.appState.model;
  host.mountEditorReplacement(
    new EffortSelectorComponent({
      efforts: segments,
      currentValue,
      warning: hasConversationHistory(host)
        ? cachedSwitchWarning(host, t('tui.messages.configEffortCachedWarning'))
        : undefined,
      onSelect: (effort) => {
        host.restoreEditor();
        void performModelSwitch(host, alias, effort, 'model');
      },
      onSessionOnlySelect: (effort) => {
        host.restoreEditor();
        void performModelSwitch(host, alias, effort, 'session');
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Pickers & config apply
// ---------------------------------------------------------------------------

function showEditorPicker(host: SlashCommandHost): void {
  const currentValue = host.state.appState.editorCommand ?? '';
  host.mountEditorReplacement(
    new EditorSelectorComponent({
      currentValue,
      onSelect: (value) => {
        host.restoreEditor();
        void applyEditorChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function refreshModelsForPicker(host: SlashCommandHost): Promise<void> {
  try {
    const result = await withTimeout(
      host.authFlow.refreshOAuthProviderModels(),
      MODEL_PICKER_REFRESH_TIMEOUT_MS,
    );
    for (const f of result.failed) {
      host.showStatus(
        t('tui.messages.configSkippedRefreshing', { provider: f.provider, reason: f.reason }),
        'warning',
      );
    }
  } catch (error) {
    host.showStatus(
      t('tui.messages.configSkippedRefreshingModels', { error: formatErrorMessage(error) }),
      'warning',
    );
  }
}

/**
 * Deadline for the model refresh that precedes the picker. The deadline is a
 * request deadline, not a silent fallback: it rejects, so the caller's catch
 * reports that the picker is showing the cached model list. Resolving
 * `undefined` here used to make a timed-out refresh indistinguishable from a
 * successful one and the picker opened with stale models and no message.
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error('ETIMEDOUT'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

export const __configCommandInternals = { withTimeout };

async function applyEditorChoice(host: SlashCommandHost, value: string): Promise<void> {
  const previous = host.state.appState.editorCommand ?? '';
  if (value === previous && value.length > 0) {
    host.showStatus(
      t('tui.messages.configEditorUnchanged', {
        value: value.length > 0 ? value : t('tui.messages.configEditorAutoDetect'),
      }),
    );
    return;
  }

  const editorCommand = value.length > 0 ? value : null;
  try {
    await saveTuiConfig({
      ...currentTuiConfig(host),
      editorCommand,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configEditorSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ editorCommand });
  host.showStatus(
    value.length > 0
      ? t('tui.messages.configEditorSet', { value })
      : t('tui.messages.configEditorAutoSet'),
  );
}

/**
 * The models a picker may offer: the user's configured aliases with
 * host-effective provider resolution applied.
 */
function pickerModelsForHost(host: SlashCommandHost): Record<string, ModelAlias> {
  return Object.fromEntries(
    Object.entries(host.state.appState.availableModels).map(([alias, model]) => [
      alias,
      effectiveModelForHost(host, model),
    ]),
  );
}

export function showModelPicker(
  host: SlashCommandHost,
  selectedValue: string = host.state.appState.model,
): void {
  const models = pickerModelsForHost(host);
  const entries = Object.entries(models);
  if (entries.length === 0) {
    host.showNotice(
      t('tui.statusMessages.noModelsConfigured'),
      t('tui.statusMessages.noModelsConfiguredSub'),
    );
    return;
  }
  host.mountEditorReplacement(
    new TabbedModelSelectorComponent({
      models,
      providers: host.state.appState.availableProviders,
      currentValue: host.state.appState.model,
      selectedValue,
      currentThinkingEffort: host.state.appState.thinkingEffort,
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
      warning: hasConversationHistory(host)
        ? cachedSwitchWarning(host, t('tui.messages.configModelCachedWarning'))
        : undefined,
      onSelect: ({ alias, thinking }) => {
        host.restoreEditor();
        confirmThenPerformModelSwitch(host, alias, thinking, 'model');
      },
      onSessionOnlySelect: ({ alias, thinking }) => {
        host.restoreEditor();
        confirmThenPerformModelSwitch(host, alias, thinking, 'session');
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

/**
 * Cloud-gated confirmation for a model switch with conversation history: when
 * the `model_switch_confirm` client config enables the feature and the
 * (current, target) upstream model ids match a rule exactly, the user picks
 * how the switch happens before any state changes. Cancel is a no-op by
 * construction — nothing was applied yet.
 */
export function confirmThenPerformModelSwitch(
  host: SlashCommandHost,
  alias: string,
  thinking: ThinkingEffort,
  persist: ModelSwitchPersistence,
): void {
  const rule = matchedModelSwitchRule(host, alias);
  if (rule === undefined) {
    void performModelSwitch(host, alias, thinking, persist);
    return;
  }
  const availableModels = host.state.appState.availableModels;
  const fromModel = modelDisplayName(
    host.state.appState.model,
    availableModels[host.state.appState.model],
  );
  const toModel = modelDisplayName(alias, availableModels[alias]);
  const dismiss = (): void => {
    // Only close while this dialog still owns the editor replacement: an
    // approval/question panel mounted over it must never be wiped out by the
    // async finalizer of a settled action.
    if (host.state.activeDialog !== 'model-switch-confirm') return;
    host.state.activeDialog = null;
    host.restoreEditor();
  };
  let settled = false;
  host.mountEditorReplacement(
    new ModelSwitchConfirmDialogComponent({
      fromModel,
      toModel,
      hint: resolveModelSwitchHint(rule),
      onSelect: (action) => {
        if (settled) return;
        settled = true;
        if (action === 'new') {
          // Keep the dialog (and its input lock) mounted until the new session
          // is ready — restoring the editor mid-flight would let a prompt race
          // the swap, same as the session-picker swap.
          void runModelSwitchAction(host, action, alias, thinking, persist).finally(dismiss);
          return;
        }
        dismiss();
        void runModelSwitchAction(host, action, alias, thinking, persist);
      },
      onCancel: () => {
        if (settled) return;
        settled = true;
        dismiss();
      },
    }),
  );
  host.state.activeDialog = 'model-switch-confirm';
}

export function matchedModelSwitchRule(
  host: SlashCommandHost,
  alias: string,
): ModelSwitchRule | undefined {
  const prevAlias = host.state.appState.model;
  // Re-picks of the live alias lose no cache.
  if (alias === prevAlias) return undefined;
  if (!hasConversationHistory(host)) return undefined;
  const fromModelId = host.state.appState.availableModels[prevAlias]?.model;
  const toModelId = host.state.appState.availableModels[alias]?.model;
  if (fromModelId === undefined || toModelId === undefined) return undefined;
  return matchModelSwitchRule(peekModelSwitchConfirmConfig(), fromModelId, toModelId);
}

/**
 * Fire a compaction and wait for it to settle before the model switch. The
 * compact RPC resolves as soon as the engine *starts* compacting — the
 * completed/cancelled/failed outcome arrives later as an event. The switch
 * must wait because compaction reads the current model. True only when the
 * compaction completed on the same session; any other outcome shows a
 * message and leaves the model unchanged.
 */
export async function compactForModelSwitch(
  host: SlashCommandHost,
  session: Session,
): Promise<boolean> {
  type CompactionSettle = 'completed' | 'cancelled' | 'failed' | 'timeout';
  let settle!: (outcome: CompactionSettle) => void;
  const settled = new Promise<CompactionSettle>((resolve) => {
    settle = resolve;
  });
  const unsubscribe = session.onEvent((event) => {
    if (event.agentId !== MAIN_AGENT_ID) return;
    if (event.type === 'compaction.completed') settle('completed');
    else if (event.type === 'compaction.cancelled') settle('cancelled');
    else if (event.type === 'error' && event.code === ErrorCodes.COMPACTION_FAILED) {
      settle('failed');
    }
  });
  const timer = setTimeout(() => {
    settle('timeout');
  }, MODEL_SWITCH_COMPACT_TIMEOUT_MS);
  try {
    await session.compact({});
    const outcome = await settled;
    if (outcome === 'completed' && host.session === session) return true;
    if (outcome === 'completed') {
      host.showNotice(t('tui.statusMessages.modelSwitchAbortedSessionChanged'));
    } else if (outcome === 'timeout') {
      host.showError(t('tui.statusMessages.modelSwitchCompactTimedOut'));
    } else if (outcome === 'cancelled') {
      host.showNotice(t('tui.statusMessages.modelSwitchCompactionCancelled'));
    } else {
      host.showNotice(t('tui.statusMessages.modelSwitchAbortedModelUnchanged'));
    }
    return false;
  } catch (error) {
    if ((error as { readonly code?: unknown }).code === ErrorCodes.COMPACTION_UNABLE) {
      host.showError(t('tui.statusMessages.modelSwitchCompactUnavailable'));
    } else {
      host.showError(
        t('tui.statusMessages.modelSwitchCompactFailed', { error: formatErrorMessage(error) }),
      );
    }
    return false;
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

async function runModelSwitchAction(
  host: SlashCommandHost,
  action: ModelSwitchAction,
  alias: string,
  thinking: ThinkingEffort,
  persist: ModelSwitchPersistence,
): Promise<void> {
  const busy = host.state.appState.streamingPhase !== 'idle' || host.state.appState.isCompacting;
  switch (action) {
    case 'cancel':
      return;
    case 'continue':
      await performModelSwitch(host, alias, thinking, persist);
      return;
    case 'new': {
      // createNewSession reports failures (replay active, creation/setup
      // errors) and returns normally — only switch when the session id
      // actually changed, otherwise the switch would land on the session the
      // user chose to leave untouched.
      const prevSessionId = host.state.appState.sessionId;
      await host.createNewSession();
      if (host.state.appState.sessionId === prevSessionId) return;
      await performModelSwitch(host, alias, thinking, persist);
      return;
    }
    case 'compact':
      if (busy) {
        host.enqueueModelSwitch(alias, thinking, persist);
        return;
      }
      await runModelSwitchWithQueueHeld(host, () =>
        compactThenPerformModelSwitch(host, alias, thinking, persist),
      );
      return;
  }
}

export async function runQueuedModelSwitch(
  host: SlashCommandHost,
  item: QueuedModelSwitch,
): Promise<void> {
  await runModelSwitchWithQueueHeld(host, async () => {
    if (item.queuedAfterCompactionSerial === host.completedCompactionSerial) {
      await compactThenPerformModelSwitch(host, item.alias, item.thinking, item.persist);
      return;
    }
    host.showNotice(t('tui.statusMessages.modelSwitchCompactionSkipped'));
    await performModelSwitch(host, item.alias, item.thinking, item.persist, {
      appliesNextTurn: false,
    });
  });
}

async function compactThenPerformModelSwitch(
  host: SlashCommandHost,
  alias: string,
  thinking: ThinkingEffort,
  persist: ModelSwitchPersistence,
): Promise<void> {
  if (host.session !== undefined && !(await compactForModelSwitch(host, host.session))) return;
  await performModelSwitch(host, alias, thinking, persist, { appliesNextTurn: false });
}

async function runModelSwitchWithQueueHeld(
  host: SlashCommandHost,
  action: () => Promise<unknown>,
): Promise<void> {
  const session = host.session;
  host.state.queuedMessageDispatchPending = true;
  host.setAppState({ streamingPhase: 'waiting', streamingStartTime: Date.now() });
  try {
    await action();
  } finally {
    host.state.queuedMessageDispatchPending = false;
    if (
      (session === undefined || host.session === session) &&
      !host.streamingUI.hasActiveTurn() &&
      host.state.appState.streamingPhase !== 'shell' &&
      !host.state.appState.isCompacting
    ) {
      host.resetLivePane();
      host.setAppState({ streamingPhase: 'idle' });
      host.drainQueueIfIdle();
    }
  }
}

// ---------------------------------------------------------------------------
// Secondary model (`/secondary-model`) — persists `[secondary_model] default_model`
// ---------------------------------------------------------------------------

function showSecondaryModelPicker(
  host: SlashCommandHost,
  models: Record<string, ModelAlias>,
  currentValue: string,
  selectedValue?: string,
): void {
  host.mountEditorReplacement(
    new TabbedModelSelectorComponent({
      models,
      providers: host.state.appState.availableProviders,
      currentValue,
      selectedValue,
      currentThinkingEffort: 'off',
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
      // Subagent pool bindings carry no explicit thinking level, so the picker
      // hides the Thinking footer instead of offering a no-op choice.
      thinkingControl: false,
      title: t('tui.dialogs.modelSelector.secondaryTitle'),
      onSelect: ({ alias }) => {
        host.restoreEditor();
        void performSecondaryModelSave(host, alias);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

/**
 * Persists `[secondary_model] default_model`. When a
 * `[secondary_model.models]` pool exists and does not list the alias yet, the
 * alias is added with an empty description — the engine requires the default
 * to be a pool key. Without a pool the default alone forms an implicit
 * single-entry pool, so nothing else is written. No live-apply step: the
 * engine resolves the pool per spawn, so the next subagent dispatch picks the
 * new value up on its own.
 */
async function performSecondaryModelSave(host: SlashCommandHost, alias: string): Promise<void> {
  const displayName = modelDisplayName(alias, host.state.appState.availableModels[alias]);
  try {
    const config = await host.harness.getConfig({ reload: true });
    const existing = config.secondaryModel?.models;
    const patch: { defaultModel: string; models?: Record<string, string> } = {
      defaultModel: alias,
    };
    if (existing !== undefined) {
      patch.models = { ...existing, [alias]: existing[alias] ?? '' };
    }
    await host.harness.setConfig({ secondaryModel: patch });
  } catch (error) {
    host.showError(
      t('tui.messages.configSecondaryModelSaveFailed', {
        error: formatErrorMessage(error),
      }),
    );
    return;
  }
  host.showStatus(t('tui.messages.configSecondaryModelSet', { model: displayName }), 'success');
}

function showAdvisorModelPicker(
  host: SlashCommandHost,
  models: Record<string, ModelAlias>,
  currentValue: string,
  currentThinkingEffort: string,
  selectedValue?: string,
): void {
  host.mountEditorReplacement(
    new TabbedModelSelectorComponent({
      models,
      providers: host.state.appState.availableProviders,
      currentValue,
      selectedValue,
      currentThinkingEffort,
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
      thinkingControl: true,
      title: t('tui.dialogs.modelSelector.advisorTitle'),
      onSelect: ({ alias, thinking }) => {
        host.restoreEditor();
        void performAdvisorModelSave(host, alias, thinking);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function performAdvisorModelSave(
  host: SlashCommandHost,
  alias: string,
  thinkingEffort: string,
): Promise<void> {
  const displayName = modelDisplayName(alias, host.state.appState.availableModels[alias]);
  try {
    await host.harness.setConfig({
      advisor: {
        enabled: true,
        model: alias,
        effort: thinkingEffort,
      },
    });
  } catch (error) {
    host.showError(t('tui.messages.configAdvisorSaveFailed', { error: formatErrorMessage(error) }));
    return;
  }
  host.showStatus(
    t('tui.messages.configAdvisorSet', { model: displayName, effort: thinkingEffort }),
    'success',
  );
}

function showThemePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ThemeSelectorComponent({
      currentValue: host.state.appState.theme,
      terminalRows: () => host.state.terminal.rows,
      onSelect: (value) => {
        host.restoreEditor();
        void applyThemeChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function applyThemeChoice(host: SlashCommandHost, theme: ThemeName): Promise<void> {
  if (theme === host.state.appState.theme) {
    if (theme === 'auto') host.refreshTerminalThemeTracking();
    host.showStatus(t('tui.messages.configThemeUnchanged', { theme }));
    return;
  }

  // Validate custom themes up front so a missing / malformed file reports an
  // error instead of silently persisting a name that resolves to the dark
  // fallback.
  if (!isBuiltInTheme(theme)) {
    const palette = await loadCustomThemeMerged(theme);
    if (palette === null) {
      host.showStatus(t('tui.messages.configThemeLoadFailed', { theme }), 'error');
      return;
    }
  }

  try {
    await saveTuiConfig({
      ...currentTuiConfig(host),
      theme,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configThemeSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  const resolved = theme === 'auto' ? (currentTheme.isLight ? 'light' : 'dark') : undefined;
  await host.applyTheme(theme, resolved);
  host.refreshTerminalThemeTracking();
  host.track('theme_switch', { theme });
  const detail =
    theme === 'auto' ? t('tui.messages.configThemeTracking', { resolved: resolved ?? '' }) : '';
  host.showStatus(t('tui.messages.configThemeSet', { theme, detail }));
}

export function showLocalePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new LocaleSelectorComponent({
      currentValue: getLocale(),
      onSelect: (locale) => {
        host.restoreEditor();
        void applyLocaleChoice(host, locale);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function applyLocaleChoice(host: SlashCommandHost, locale: Locale): Promise<void> {
  if (locale === host.state.appState.locale) {
    host.showStatus(t('tui.messages.configLanguageUnchanged', { locale }));
    return;
  }

  try {
    await saveTuiConfig({
      ...currentTuiConfig(host),
      locale,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configLanguageSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  setLocale(locale);
  host.harness.setEngineLocale(locale);
  host.setAppState({ locale });
  host.showStatus(t('tui.messages.configLanguageSet', { locale }));
}

export function showPermissionPicker(host: SlashCommandHost, initialMode?: PermissionMode): void {
  host.mountEditorReplacement(
    new PermissionSelectorComponent({
      currentValue: host.state.appState.permissionMode,
      initialValue: initialMode,
      onSelect: (value) => {
        host.restoreEditor();
        void applyPermissionChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export function showUpdatePreferencePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new UpdatePreferenceSelectorComponent({
      currentValue: host.state.appState.upgrade.autoInstall,
      onSelect: (value) => {
        host.restoreEditor();
        void applyUpdatePreferenceChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function showExperimentsPanel(host: SlashCommandHost): Promise<void> {
  let features: readonly ExperimentalFeatureState[];
  try {
    features = await host.harness.getExperimentalFeatures();
  } catch (error) {
    host.showError(
      t('tui.statusMessages.loadExperimentsFailed', { error: formatErrorMessage(error) }),
    );
    return;
  }
  mountExperimentsPanel(host, features);
}

export async function applyExperimentalFeatureChanges(
  host: SlashCommandHost,
  changes: readonly ExperimentalFeatureDraftChange[],
): Promise<void> {
  if (changes.length === 0) {
    host.showStatus(t('tui.messages.configNoExperimentalChanges'), 'textMuted');
    return;
  }

  const experimentalBucket: Record<string, boolean> = {};
  for (const change of changes) {
    experimentalBucket[change.id] = change.enabled;
  }

  let configWritten = false;
  try {
    await host.harness.setConfig({ experimental: { cli: experimentalBucket } });
    configWritten = true;
    const [features, betaState] = await Promise.all([
      host.harness.getExperimentalFeatures(),
      host.harness.getExperimentalBetaState(),
    ]);
    setExperimentalFeatures(features);
    host.refreshSlashCommandAutocomplete();
    host.restoreEditor();
    if (host.session !== undefined && changes.some((change) => change.id !== 'notify_user')) {
      const reloadedSession = await host.harness.reloadSession({ id: host.session.id });
      await host.reloadCurrentSessionView(
        reloadedSession,
        t('tui.statusMessages.experimentalUpdatedSessionReloaded'),
      );
    } else {
      host.showStatus(t('tui.statusMessages.experimentalUpdated'), 'success');
    }
    if (
      host.session !== undefined &&
      changes.some((change) => change.id === 'notify_user' && change.enabled)
    ) {
      host.showNotice(t('tui.messages.experimentalNotifyUserNewSession'));
    }
    if (changes.some((change) => change.id === 'tower')) {
      // TowerFeature assembles its tool/profile contributions once at App
      // scope construction, so a live flag flip cannot install or retract
      // them; only the mode machinery (enter/injection/guards) reacts live.
      host.showNotice(t('tui.messages.experimentalTowerRestart'));
    }
    host.track('experimental_features_apply', {
      changed: changes.length,
      flags: features
        .filter((feature) => feature.enabled)
        .map((feature) => feature.id)
        .toSorted()
        .join(','),
      changed_keys: changes
        .map((change) => change.id)
        .toSorted()
        .join(','),
      beta_enabled: betaState?.enabled ?? false,
    });
  } catch (error) {
    host.showError(
      t('tui.statusMessages.updateExperimentsFailed', { error: formatErrorMessage(error) }),
    );
  } finally {
    if (configWritten && changes.some((change) => change.id === 'lsp')) {
      host.showNotice(t('tui.messages.experimentalLspRestart'));
    }
  }
}

function mountExperimentsPanel(
  host: SlashCommandHost,
  features: readonly ExperimentalFeatureState[],
): void {
  host.mountEditorReplacement(
    new ExperimentsSelectorComponent({
      features,
      terminalRows: () => host.state.terminal.rows,
      onApply: (changes) => {
        void applyExperimentalFeatureChanges(host, changes);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

type UpdatePreferenceHost = {
  readonly state: {
    readonly appState: Pick<
      SlashCommandHost['state']['appState'],
      'theme' | 'editorCommand' | 'notifications' | 'upgrade'
    >;
  };
  setAppState(patch: Pick<SlashCommandHost['state']['appState'], 'upgrade'>): void;
  showStatus(msg: string, color?: string): void;
  track: SlashCommandHost['track'];
};

export async function applyUpdatePreferenceChoice(
  host: UpdatePreferenceHost,
  autoInstall: boolean,
): Promise<void> {
  if (autoInstall === host.state.appState.upgrade.autoInstall) {
    host.showStatus(
      t('tui.messages.configAutoUpdateAlready', {
        state: autoInstall
          ? t('tui.messages.configAutoUpdateEnabled')
          : t('tui.messages.configAutoUpdateDisabled'),
      }),
    );
    return;
  }

  const upgrade = { autoInstall };
  try {
    await saveTuiConfig({
      ...currentTuiConfig(host as unknown as SlashCommandHost),
      upgrade,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configAutoUpdateSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ upgrade });
  host.track('upgrade_preference_changed', { auto_install: autoInstall });
  host.showStatus(
    t('tui.messages.configAutoUpdateSet', {
      state: autoInstall
        ? t('tui.messages.configAutoUpdateEnabled')
        : t('tui.messages.configAutoUpdateDisabled'),
    }),
  );
}

async function applyPermissionChoice(host: SlashCommandHost, mode: PermissionMode): Promise<void> {
  if (mode === host.state.appState.permissionMode) {
    host.showStatus(
      t('tui.statusMessages.permissionModeUnchanged', { mode: permissionModeDisplayName(mode) }),
    );
    return;
  }

  try {
    if (host.session !== undefined) {
      await host.session.setPermission(mode);
    }
    // Session-less: the chosen mode is recorded in appState and passed to
    // the lazy-created session.
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t('tui.statusMessages.setPermissionFailed', { msg }));
    return;
  }

  host.setAppState({ permissionMode: mode });
  host.showNotice(
    t('tui.statusMessages.permissionModeChanged', { mode: permissionModeDisplayName(mode) }),
  );
  if (mode !== 'manual') {
    host.showStatus(permissionModeDescription(mode), 'warning');
  }
}

export function showSurveyPreferencePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new SurveyPreferenceSelectorComponent({
      currentValue: host.state.appState.disableFeedbackSurvey !== true,
      onSelect: (value) => {
        host.restoreEditor();
        void applySurveyPreferenceChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

type SurveyPreferenceHost = {
  readonly state: {
    readonly appState: Pick<SlashCommandHost['state']['appState'], 'disableFeedbackSurvey'>;
  };
  readonly harness: {
    setConfig(patch: { disableFeedbackSurvey: boolean }): Promise<unknown>;
  };
  setAppState(patch: Pick<SlashCommandHost['state']['appState'], 'disableFeedbackSurvey'>): void;
  showStatus(msg: string, color?: string): void;
};

export async function applySurveyPreferenceChoice(
  host: SurveyPreferenceHost,
  enabled: boolean,
): Promise<void> {
  const disableFeedbackSurvey = !enabled;
  if (disableFeedbackSurvey === (host.state.appState.disableFeedbackSurvey === true)) {
    host.showStatus(
      t(
        enabled
          ? 'tui.messages.configSurveyAlreadyEnabled'
          : 'tui.messages.configSurveyAlreadyDisabled',
      ),
    );
    return;
  }

  try {
    await host.harness.setConfig({ disableFeedbackSurvey });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configSurveySaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ disableFeedbackSurvey });
  host.showStatus(
    t(enabled ? 'tui.messages.configSurveyEnabled' : 'tui.messages.configSurveyDisabled'),
  );
}

export function showMermaidPreferencePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new MermaidPreferenceSelectorComponent({
      currentValue: host.state.appState.markdown?.mermaid !== 'off',
      onSelect: (value) => {
        host.restoreEditor();
        void applyMermaidPreferenceChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

type MermaidPreferenceHost = {
  readonly state: {
    readonly appState: Pick<
      SlashCommandHost['state']['appState'],
      'theme' | 'editorCommand' | 'notifications' | 'upgrade' | 'markdown'
    >;
    readonly transcriptContainer: { invalidate(): void };
    readonly ui: { requestRender(force?: boolean): void };
  };
  setAppState(patch: Pick<SlashCommandHost['state']['appState'], 'markdown'>): void;
  showStatus(msg: string, color?: string): void;
};

export async function applyMermaidPreferenceChoice(
  host: MermaidPreferenceHost,
  enabled: boolean,
): Promise<void> {
  const mermaid: MermaidRenderMode = enabled ? 'final' : 'off';
  if (mermaid === (host.state.appState.markdown?.mermaid ?? DEFAULT_MARKDOWN_CONFIG.mermaid)) {
    host.showStatus(
      t(
        enabled
          ? 'tui.messages.configMermaidAlreadyEnabled'
          : 'tui.messages.configMermaidAlreadyDisabled',
      ),
    );
    return;
  }

  const markdown: MarkdownConfig = { mermaid };
  try {
    await saveTuiConfig({
      ...currentTuiConfig(host as unknown as SlashCommandHost),
      markdown,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configMermaidSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  setMarkdownMermaidMode(mermaid);
  host.setAppState({ markdown });
  host.state.transcriptContainer.invalidate();
  host.state.ui.requestRender(true);
  host.showStatus(
    t(enabled ? 'tui.messages.configMermaidEnabled' : 'tui.messages.configMermaidDisabled'),
  );
}

export function showCopyOnSelectPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new CopyOnSelectSelectorComponent({
      currentValue: host.state.appState.copyOnSelect !== false,
      onSelect: (enabled) => {
        host.restoreEditor();
        void applyCopyOnSelectChoice(host, enabled);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function applyCopyOnSelectChoice(
  host: Pick<SlashCommandHost, 'state' | 'setAppState' | 'showStatus'>,
  enabled: boolean,
): Promise<void> {
  if (enabled === (host.state.appState.copyOnSelect !== false)) {
    host.showStatus(
      t(
        enabled
          ? 'tui.messages.configCopyOnSelectAlreadyEnabled'
          : 'tui.messages.configCopyOnSelectAlreadyDisabled',
      ),
    );
    return;
  }

  try {
    await saveTuiConfig({ ...currentTuiConfig(host), copyOnSelect: enabled });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configCopyOnSelectSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ copyOnSelect: enabled });
  if (host.state.ui instanceof TuiAltScreen) host.state.ui.setCopyOnSelect(enabled);
  host.showStatus(
    t(
      enabled
        ? 'tui.messages.configCopyOnSelectEnabled'
        : 'tui.messages.configCopyOnSelectDisabled',
    ),
  );
}

function showScrollSpeedPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ScrollSpeedSelectorComponent({
      currentValue: resolveWheelScrollLines(host.state.appState.wheelScrollLines),
      onSelect: (lines) => {
        host.restoreEditor();
        void applyScrollSpeedChoice(host, lines);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function applyScrollSpeedChoice(
  host: Pick<SlashCommandHost, 'state' | 'setAppState' | 'showStatus'>,
  lines: WheelScrollLines,
): Promise<void> {
  const label = formatWheelScrollSpeedLabel(lines);
  if (lines === resolveWheelScrollLines(host.state.appState.wheelScrollLines)) {
    host.showStatus(t('tui.messages.configScrollSpeedAlready', { label }));
    return;
  }

  try {
    await saveTuiConfig({ ...currentTuiConfig(host), wheelScrollLines: lines });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configScrollSpeedSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ wheelScrollLines: lines });
  if (host.state.ui instanceof TuiAltScreen) host.state.ui.setWheelScrollLines(lines);
  host.showStatus(t('tui.messages.configScrollSpeedSet', { label }), 'success');
}

export function showToolCallDensityPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ToolCallDensitySelectorComponent({
      current: host.state.appState.transcript,
      layout:
        host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_PREVIEW_ROWS },
      onSelect: (toolCallDensity) => {
        host.restoreEditor();
        void applyTranscriptConfigChoice(host, {
          ...host.state.appState.transcript,
          toolCallDensity,
        });
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export function showThinkingDisplayPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ThinkingDisplaySelectorComponent({
      current: host.state.appState.transcript,
      layout:
        host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_PREVIEW_ROWS },
      onSelect: (thinking) => {
        host.restoreEditor();
        void applyTranscriptConfigChoice(host, {
          ...host.state.appState.transcript,
          thinking,
        });
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function applyTranscriptConfigChoice(
  host: SlashCommandHost,
  transcript: TranscriptConfig,
): Promise<void> {
  const current = host.state.appState.transcript;
  if (
    transcript.toolCallDensity === current.toolCallDensity &&
    transcript.thinking === current.thinking
  ) {
    host.showStatus(t('tui.messages.configTranscriptUnchanged'));
    return;
  }
  try {
    await saveTuiConfig({
      ...currentTuiConfig(host),
      transcript,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configTranscriptSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }
  host.setAppState({ transcript });
  applyTranscriptPresentation(host);
  host.track('transcript_display_settings', {
    tool_call_density: transcript.toolCallDensity,
    thinking: transcript.thinking,
    source: 'settings',
  });
  host.showStatus(t('tui.messages.configTranscriptUpdated'), 'success');
}

export function showTuiModePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new TuiModeSelectorComponent({
      currentValue: host.state.appState.tuiMode ?? host.state.ui.mode,
      onSelect: (value) => {
        host.restoreEditor();
        void applyTuiModeChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

type TuiModeHost = {
  readonly state: {
    readonly appState: Pick<SlashCommandHost['state']['appState'], 'tuiMode'>;
  };
  setAppState(patch: Pick<SlashCommandHost['state']['appState'], 'tuiMode'>): void;
  showStatus(msg: string, color?: string): void;
  showNotice(msg: string): void;
  switchTuiMode(mode: TuiMode): TuiModeSwitchResult;
  track?: SlashCommandHost['track'];
};

export function tuiModeOverrideNotice(
  resolution: TuiModeResolution,
  configuredMode?: TuiMode,
  source: 'settings' | 'reload' = 'settings',
): string | undefined {
  if (configuredMode === undefined || resolution.mode === configuredMode) {
    return undefined;
  }
  if (source === 'reload') {
    return t(
      resolution.overriddenByEnv
        ? 'tui.messages.configTuiModeEnvOverrideReloadNotice'
        : 'tui.messages.configTuiModeFallbackReloadNotice',
    );
  }
  return t(
    resolution.overriddenByEnv
      ? 'tui.messages.configTuiModeEnvOverrideNotice'
      : 'tui.messages.configTuiModeFallbackNotice',
  );
}

export async function applyTuiModeChoice(host: TuiModeHost, tuiMode: TuiMode): Promise<void> {
  const resolved = resolveTuiMode(tuiMode);
  const configChanged = tuiMode !== host.state.appState.tuiMode;
  if (configChanged) {
    try {
      await saveTuiConfig({
        ...currentTuiConfig(host as unknown as SlashCommandHost),
        tuiMode,
      });
    } catch (error) {
      host.showStatus(
        t('tui.messages.configTuiModeSaveFailed', { error: formatErrorMessage(error) }),
        'error',
      );
      return;
    }

    host.setAppState({ tuiMode });
    host.track?.('tui_mode_switch', { tui_mode: tuiMode });
  }

  const reportConfigStatus = (): void => {
    if (configChanged) {
      host.showStatus(
        t(
          tuiMode === 'fullscreen'
            ? 'tui.messages.configTuiModeSetFullscreen'
            : 'tui.messages.configTuiModeSetRegular',
        ),
        'success',
      );
    } else {
      host.showStatus(
        t(
          tuiMode === 'fullscreen'
            ? 'tui.messages.configTuiModeAlreadyFullscreen'
            : 'tui.messages.configTuiModeAlreadyRegular',
        ),
      );
    }
  };

  const overrideNotice = tuiModeOverrideNotice(resolved, tuiMode);
  if (overrideNotice !== undefined) {
    reportConfigStatus();
    host.showNotice(overrideNotice);
    return;
  }

  const switchResult = host.switchTuiMode(resolved.mode);
  switch (switchResult.status) {
    case 'switched':
      host.showStatus(
        t(
          configChanged
            ? tuiMode === 'fullscreen'
              ? 'tui.messages.configTuiModeSetFullscreen'
              : 'tui.messages.configTuiModeSetRegular'
            : tuiMode === 'fullscreen'
              ? 'tui.messages.configTuiModeSwitchedFullscreen'
              : 'tui.messages.configTuiModeSwitchedRegular',
        ),
        'success',
      );
      return;
    case 'unchanged':
      reportConfigStatus();
      return;
    case 'blocked':
      reportConfigStatus();
      host.showNotice(getTuiModeSwitchBlockedNotice());
      return;
  }
}

function showFollowUpBehaviorPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new FollowUpBehaviorSelectorComponent({
      currentValue: resolveFollowUpBehavior(host.state.appState.followUpBehavior),
      ctrlEnterRecognized: isKittyProtocolActive(),
      onSelect: (value) => {
        host.restoreEditor();
        void applyFollowUpBehaviorChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

type FollowUpBehaviorHost = {
  readonly state: {
    readonly appState: Pick<SlashCommandHost['state']['appState'], 'followUpBehavior'>;
  };
  setAppState(patch: Pick<SlashCommandHost['state']['appState'], 'followUpBehavior'>): void;
  showStatus(msg: string, color?: string): void;
};

export async function applyFollowUpBehaviorChoice(
  host: FollowUpBehaviorHost,
  followUpBehavior: FollowUpBehavior,
): Promise<void> {
  if (followUpBehavior === host.state.appState.followUpBehavior) {
    host.showStatus(t('tui.messages.configFollowUpBehaviorAlready', { value: followUpBehavior }));
    return;
  }

  try {
    await saveTuiConfig({
      ...currentTuiConfig(host as unknown as SlashCommandHost),
      followUpBehavior,
    });
  } catch (error) {
    host.showStatus(
      t('tui.messages.configFollowUpBehaviorSaveFailed', { error: formatErrorMessage(error) }),
      'error',
    );
    return;
  }

  host.setAppState({ followUpBehavior });
  host.showStatus(
    t('tui.messages.configFollowUpBehaviorSet', { value: followUpBehavior }),
    'success',
  );
}

export function showSettingsSelector(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new SettingsSelectorComponent({
      fullscreen: host.state.ui.mode === 'fullscreen',
      terminalRows: () => host.state.terminal.rows,
      onSelect: (value) => {
        handleSettingsSelection(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

function handleSettingsSelection(host: SlashCommandHost, value: SettingsSelection): void {
  host.restoreEditor();
  switch (value) {
    case 'model':
      showModelPicker(host);
      return;
    case 'permission':
      showPermissionPicker(host);
      return;
    case 'theme':
      showThemePicker(host);
      return;
    case 'tuiMode':
      showTuiModePicker(host);
      return;
    case 'toolCallDensity':
      showToolCallDensityPicker(host);
      return;
    case 'thinking':
      showThinkingDisplayPicker(host);
      return;
    case 'copyOnSelect':
      showCopyOnSelectPicker(host);
      return;
    case 'scrollSpeed':
      showScrollSpeedPicker(host);
      return;
    case 'mermaid':
      showMermaidPreferencePicker(host);
      return;
    case 'editor':
      showEditorPicker(host);
      return;
    case 'followUpBehavior':
      showFollowUpBehaviorPicker(host);
      return;
    case 'experiments':
      void showExperimentsPanel(host);
      return;
    case 'language':
      showLocalePicker(host);
      return;
    case 'upgrade':
      showUpdatePreferencePicker(host);
      return;
    case 'usage':
      void showUsage(host);
      return;
    case 'advisor':
      void handleAdvisorCommand(host, '');
      return;
    case 'github_token':
      void handleGitHubTokenInput(host);
      return;
    case 'survey':
      showSurveyPreferencePicker(host);
      return;
    case 'promptOptimizer':
      void showPromptOptimizerSettingsPanel(host);
      return;
  }
}

async function handleGitHubTokenInput(host: SlashCommandHost): Promise<void> {
  const token = await promptApiKey(host, 'GitHub', [t('tui.messages.configGithubTokenInput')]);
  if (token === undefined) return;
  try {
    await host.harness.setConfig({ github: { token } });
    host.showStatus(t('tui.messages.configGithubTokenSaved'), 'success');
  } catch (error) {
    host.showError(
      t('tui.messages.configGithubTokenSaveFailed', { error: formatErrorMessage(error) }),
    );
  }
}
export async function showPromptOptimizerSettingsPanel(host: SlashCommandHost): Promise<void> {
  const config = await host.harness.getConfig({ reload: true });
  const stored = config.promptOptimizer;
  const alias = host.state.appState.model;
  const model = host.state.appState.availableModels[alias];
  const efforts =
    model === undefined
      ? (['off', 'low', 'medium', 'high'] as const).slice()
      : segmentsFor(effectiveModelForHost(host, model));
  host.mountEditorReplacement(
    new PromptOptimizerSettingsComponent({
      initial: {
        timeoutMs: typeof stored?.timeoutMs === 'number' ? stored.timeoutMs : undefined,
        effort: typeof stored?.effort === 'string' ? stored.effort : undefined,
      },
      efforts,
      onSave: (settings) => {
        void savePromptOptimizerSettings(host, settings);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function savePromptOptimizerSettings(
  host: SlashCommandHost,
  settings: PromptOptimizerSettings,
): Promise<void> {
  try {
    await host.harness.setConfig({
      promptOptimizer: {
        timeoutMs: settings.timeoutMs,
        effort: settings.effort,
      },
    });
    host.restoreEditor();
    host.showStatus(t('tui.dialogs.promptOptimizerSettings.saved'), 'success');
  } catch (error) {
    host.showError(formatErrorMessage(error));
  }
}
