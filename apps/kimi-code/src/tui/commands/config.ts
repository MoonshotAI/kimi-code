import {
  BETA_MASTER_CONFIG_KEY,
  ErrorCodes,
  isKimiError,
  type BetaMasterSwitchState,
  type ExperimentalFeatureState,
  type KimiConfig,
  type ModelAlias,
  type PermissionMode,
  type Session,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { isKittyProtocolActive, isViewportTUI, TuiDomScreen } from '@moonshot-ai/pi-tui';

import { EditorSelectorComponent } from '../components/dialogs/editor-selector';
import { EffortSelectorComponent } from '../components/dialogs/effort-selector';
import {
  ExperimentsSelectorComponent,
  type ExperimentalFeatureDraftChange,
} from '../components/dialogs/experiments-selector';
import { MermaidPreferenceSelectorComponent } from '../components/dialogs/mermaid-preference-selector';
import { ModelPickerDialog } from '../components/dialogs/model-picker-dialog';
import { modelDisplayName, segmentsFor } from '../components/dialogs/model-selector';
import { FollowUpBehaviorSelectorComponent } from '../components/dialogs/follow-up-behavior-selector';
import { LanguageSelectorComponent } from '../components/dialogs/language-selector';
import { ModelSwitchConfirmDialogComponent } from '../components/dialogs/model-switch-confirm-dialog';
import { TabbedModelSelectorComponent } from '../components/dialogs/tabbed-model-selector';
import { PermissionSelectorComponent } from '../components/dialogs/permission-selector';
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
import { ThemeSelectorComponent } from '../components/dialogs/theme-selector';
import { TuiModeSelectorComponent } from '../components/dialogs/tui-mode-selector';
import { UpdatePreferenceSelectorComponent } from '../components/dialogs/update-preference-selector';
import {
  DEFAULT_MARKDOWN_CONFIG,
  DEFAULT_TUI_CONFIG,
  resolveFollowUpBehavior,
  resolveTuiMode,
  resolveWheelScrollLines,
  readTuiConfigFile,
  saveTuiConfig,
  type FollowUpBehavior,
  type MarkdownConfig,
  type TranscriptConfig,
  type TuiConfig,
  type TuiMode,
  type TuiModeResolution,
  type WheelScrollLines,
} from '../config';
import { DEFAULT_LOCALE, t, type Locale, type LocalizedText } from '#/tui/i18n';
import type { BuiltInTheme, ThemeName } from '#/tui/theme';
import { currentTheme, isBuiltInTheme, lightColors, loadCustomThemeMerged } from '#/tui/theme';
import {
  matchModelSwitchRule,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  needsModelSwitchConfirmConfigRefresh,
  peekModelSwitchConfirmConfig,
  localizedConfigText,
  resolveModelSwitchHint,
  resolveModelSwitchWarning,
  type ModelSwitchAction,
  type ModelSwitchRule,
} from '#/utils/model-switch-confirm-config';
import {
  EFFORT_SWITCH_CONFIG_NAME,
  matchEffortSwitchRule,
  needsEffortSwitchConfigRefresh,
  peekEffortSwitchConfig,
  refreshEffortSwitchConfig,
  type EffortSwitchRule,
} from '#/utils/effort-switch-config';
import {
  refreshClientConfigs,
  type SwitchConfirmConfigName,
} from '#/utils/switch-confirm-configs';
import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import {
  MAIN_AGENT_ID,
  NO_ACTIVE_SESSION_MESSAGE,
  TUI_MODE_SWITCH_BLOCKED_NOTICE,
} from '../constant/kimi-tui';
import { DOCK_MODEL_SELECTOR_ROWS, DOCK_PREVIEW_ROWS } from '../constant/rendering';
import type { TuiModeSwitchResult } from '../tui-renderer';
import type { QueuedModelSwitch } from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import { setMarkdownMermaidMode, type MermaidRenderMode } from '../utils/markdown-options';
import {
  effectiveModelForHost,
  hasConversationHistory,
  MODEL_SWITCH_CACHE_WARNING,
  performModelSwitch,
  thinkingEffortText,
  type ModelSwitchPersistence,
} from '../utils/model-switch';
import { PERMISSION_MODE_DESCRIPTIONS, PERMISSION_MODE_DISPLAY_NAMES } from '../utils/permission-mode';
import { showUsage } from './info';
import { setExperimentalFeatures } from './experimental-flags';
import type { SlashCommandHost } from './dispatch';

const MODEL_PICKER_REFRESH_TIMEOUT_MS = 2_000;

const MODEL_SWITCH_COMPACT_TIMEOUT_MS = 10 * 60 * 1000;

const EFFORT_SWITCH_CACHE_WARNING: LocalizedText = {
  en: 'Note: Switching effort invalidates the existing prompt cache. Use /new to avoid extra token costs.',
  zh: '注意：切换思考强度会让已有的提示词缓存失效。用 /new 新建会话，可以避免额外的 token 消耗。',
};

const BUILT_IN_THEME_NAMES: Readonly<Record<BuiltInTheme, LocalizedText>> = {
  auto: { en: 'auto', zh: '自动' },
  dark: { en: 'dark', zh: '深色' },
  light: { en: 'light', zh: '浅色' },
};

const TUI_MODE_NAMES: Readonly<Record<TuiMode, LocalizedText>> = {
  regular: { en: 'regular', zh: '常规' },
  fullscreen: { en: 'fullscreen', zh: '全屏' },
};

const FOLLOW_UP_BEHAVIOR_NAMES: Readonly<Record<FollowUpBehavior, LocalizedText>> = {
  queue: { en: 'queue', zh: '加入队列' },
  steer: { en: 'steer', zh: '立即插入' },
};

export function currentTuiConfig(host: Pick<SlashCommandHost, 'state'>): TuiConfig {
  return {
    theme: host.state.appState.theme,
    language: host.state.appState.language,
    tuiMode: host.state.appState.tuiMode,
    editorCommand: host.state.appState.editorCommand,
    disablePasteBurst: host.state.appState.disablePasteBurst ?? DEFAULT_TUI_CONFIG.disablePasteBurst,
    disableHistoryRecall: host.state.appState.disableHistoryRecall,
    copyOnSelect:
      host.state.appState.copyOnSelect ?? DEFAULT_TUI_CONFIG.copyOnSelect,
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

export async function savedTuiConfig(host: Pick<SlashCommandHost, 'state'>): Promise<TuiConfig> {
  return (await readTuiConfigFile()) ?? currentTuiConfig(host);
}

export function applyTranscriptPresentation(host: SlashCommandHost): void {
  host.state.transcriptContainer.setPresentationOptions({
    ...host.state.appState.transcript,
    fullscreen: host.state.ui.mode === 'fullscreen',
  });
}

export async function handlePlanCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }

  const subcmd = args.trim().toLowerCase();
  if (subcmd === 'clear') {
    await session.clearPlan();
    host.showNotice(t({ en: 'Plan cleared', zh: '计划已清空' }));
    return;
  }

  let enabled: boolean;
  if (subcmd.length === 0) enabled = !host.state.appState.planMode;
  else if (subcmd === 'on') enabled = true;
  else if (subcmd === 'off') enabled = false;
  else {
    host.showError(
      t({ en: `Unknown plan subcommand: ${subcmd}`, zh: `未知的 /plan 子命令：${subcmd}` }),
    );
    return;
  }

  if (host.state.appState.planMode === enabled) {
    host.showNotice(
      t({
        en: `Plan mode is already ${enabled ? 'on' : 'off'}`,
        zh: enabled ? '计划模式已经是开启状态' : '计划模式已经是关闭状态',
      }),
    );
    return;
  }

  await applyPlanMode(host, session, enabled);
}

async function applyPlanMode(host: SlashCommandHost, session: Session, enabled: boolean): Promise<void> {
  try {
    await session.setPlanMode(enabled);
    host.setAppState(enabled ? { planMode: true, towerMode: false } : { planMode: false });
    if (enabled) {
      const plan = await session.getPlan().catch(() => null);
      host.showNotice(
        t({ en: 'Plan mode: ON', zh: '计划模式：开启' }),
        plan?.path !== undefined
          ? t({ en: `Plan will be created here: ${plan.path}`, zh: `计划会保存在 ${plan.path}` })
          : undefined,
      );
      return;
    }
    host.showNotice(t({ en: 'Plan mode: OFF', zh: '计划模式：关闭' }));
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(t({ en: `Failed to set plan mode: ${msg}`, zh: `切换计划模式失败：${msg}` }));
  }
}

export async function handleCompactCommand(host: SlashCommandHost, args: string): Promise<void> {
  const session = host.session;
  if (session === undefined) {
    host.showError(t(NO_ACTIVE_SESSION_MESSAGE));
    return;
  }
  const customInstruction = args.trim() || undefined;
  try {
    const result = await session.compact({ instruction: customInstruction });
    if (result.acceptedAs === 'queue') {
      host.showNotice(
        t({ en: 'Scheduled /compact after current turn.', zh: '本轮结束后会执行 /compact。' }),
      );
    }
  } catch (error) {
    const message = formatErrorMessage(error);
    if (host.state.appState.streamingPhase !== 'idle') {
      host.showError(message);
      return;
    }
    host.setAppState({ isCompacting: false });
    host.failSessionRequest(message);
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
      host.showError(t({ en: `Unknown theme: ${theme}`, zh: `未知主题：${theme}` }));
      return;
    }
  }
  await applyThemeChoice(host, theme);
}

export async function handleModelCommand(host: SlashCommandHost, args: string): Promise<void> {
  const alias = args.trim();
  await refreshModelsForPicker(host);
  if (alias.length === 0) {
    await showModelPicker(host);
    return;
  }
  if (host.state.appState.availableModels[alias] === undefined) {
    host.showError(t({ en: `Unknown model alias: ${alias}`, zh: `未知的模型别名：${alias}` }));
    return;
  }
  await showModelPicker(host, alias);
}

const SECONDARY_MODEL_FOLLOW_ARGS = new Set(['follow', 'reset', 'clear', 'off']);

type SecondaryModelSaveTelemetryHost = {
  track?: (event: string, props?: Record<string, unknown>) => void;
};

function trackSecondaryModelSaved(
  host: SecondaryModelSaveTelemetryHost,
  props: {
    readonly follow_main: boolean;
    readonly models: string;
    readonly candidate_count: number;
    readonly described_model_count: number;
    readonly has_rule: boolean;
    readonly mode: 'follow' | 'single';
  },
  error?: unknown,
): void {
  host.track?.('secondary_model_config_saved', {
    ...props,
    providers: '',
    outcome: error === undefined ? 'ok' : 'error',
    ...(error !== undefined && isKimiError(error) ? { error_code: error.code } : {}),
  });
}

function currentSecondarySelection(secondary: KimiConfig['secondaryModel']): {
  isPool: boolean;
  alias: string;
} {
  const aliases = Object.keys(secondary?.models ?? {});
  const isPool =
    (secondary?.providers?.length ?? 0) > 0 ||
    aliases.length > 1 ||
    (secondary?.followMain === true && aliases.length > 0);
  return { isPool, alias: isPool ? '' : (aliases[0] ?? '') };
}

export async function handleSecondaryModelCommand(host: SlashCommandHost, args: string): Promise<void> {
  const alias = args.trim();
  const normalized = alias.toLowerCase();
  await refreshModelsForPicker(host);
  const models = pickerModelsForHost(host);
  if (SECONDARY_MODEL_FOLLOW_ARGS.has(normalized) && models[alias] === undefined) {
    const props = {
      follow_main: true,
      models: '',
      candidate_count: 0,
      described_model_count: 0,
      has_rule: false,
      mode: 'follow' as const,
    };
    try {
      await host.harness.setConfig({ secondaryModel: null });
    } catch (error) {
      trackSecondaryModelSaved(host, props, error);
      host.showError(
        t({
          en: `Failed to reset secondary model: ${formatErrorMessage(error)}`,
          zh: `重置子智能体模型失败：${formatErrorMessage(error)}`,
        }),
      );
      return;
    }
    trackSecondaryModelSaved(host, props);
    host.showStatus(
      t({ en: 'Subagents now follow the primary model.', zh: '子智能体现在跟随主模型。' }),
      'success',
    );
    return;
  }
  if (Object.keys(models).length === 0) {
    host.showNotice(
      t({ en: 'No models configured', zh: '还没有配置模型' }),
      t({
        en: 'Run /login to sign in to Kimi, or /provider to add another provider from a model catalog.',
        zh: '运行 /login 登录 Kimi，或运行 /provider 从模型目录添加其他供应商。',
      }),
    );
    return;
  }
  if (alias.length > 0 && models[alias] === undefined) {
    host.showError(t({ en: `Unknown model alias: ${alias}`, zh: `未知的模型别名：${alias}` }));
    return;
  }
  const { isPool, alias: current } = currentSecondarySelection(
    (await host.harness.getConfig()).secondaryModel,
  );
  const title = isPool
    ? t({
        en: ' Select a subagent model (replaces current pool)',
        zh: ' 选择子智能体模型（会替换现有的候选模型）',
      })
    : t({ en: ' Select a secondary model (subagents)', zh: ' 选择子智能体模型' });
  showSecondaryModelPicker(host, models, current, alias.length > 0 ? alias : undefined, title);
}

export async function handleEffortCommand(host: SlashCommandHost, args: string): Promise<void> {
  const alias = host.state.appState.model;
  const model = host.state.appState.availableModels[alias];
  if (model === undefined) {
    host.showError(
      t({
        en: 'No model selected. Run /model to select one first.',
        zh: '还没有选择模型。先运行 /model 选择一个。',
      }),
    );
    return;
  }
  const effective = effectiveModelForHost(host, model);
  const segments = segmentsFor(effective);
  const arg = args.trim().toLowerCase();
  if (arg.length === 0) {
    if (model.provider === DEFAULT_OAUTH_PROVIDER_NAME) await ensureEffortSwitchConfig(host);
    showEffortPicker(host, effective, segments);
    return;
  }
  if (!segments.includes(arg)) {
    const providerType = host.state.appState.availableProviders[effective.provider]?.type;
    const protocol = effective.protocol ?? providerType;
    if (protocol !== 'anthropic') {
      host.showError(
        t({
          en: `Unsupported thinking effort "${arg}" for ${alias}. Available: ${segments.join(', ')}`,
          zh: `${alias} 不支持思考强度「${arg}」。可选：${segments.join('、')}`,
        }),
      );
      return;
    }
    const { supportEfforts } = effective;
    const knownEfforts = t({
      en: supportEfforts?.join(', ') ?? 'none declared',
      zh: supportEfforts?.join('、') ?? '无',
    });
    host.showStatus(
      t({
        en: `Thinking effort "${arg}" is not listed for ${alias} (known: ${knownEfforts}). Sending "${arg}" unchanged; the configured provider will validate it.`,
        zh: `${alias} 没有声明支持思考强度「${arg}」（已声明：${knownEfforts}）。会原样发送「${arg}」，由供应商校验。`,
      }),
      'warning',
    );
  }
  await confirmThenPerformEffortSwitch(host, arg, 'model');
}

function showEffortPicker(
  host: SlashCommandHost,
  model: ModelAlias,
  segments: readonly string[],
): void {
  const liveEffort = host.state.appState.thinkingEffort;
  const currentValue = segments.includes(liveEffort) ? liveEffort : (segments[0] ?? 'off');
  host.mountEditorReplacement(
    new EffortSelectorComponent({
      efforts: segments,
      currentValue,
      warning: hasConversationHistory(host) ? t(EFFORT_SWITCH_CACHE_WARNING) : undefined,
      descriptions: model.provider === DEFAULT_OAUTH_PROVIDER_NAME ? effortDescriptions() : undefined,
      onSelect: (effort) => {
        host.restoreEditor();
        void confirmThenPerformEffortSwitch(host, effort, 'model');
      },
      onSessionOnlySelect: (effort) => {
        host.restoreEditor();
        void confirmThenPerformEffortSwitch(host, effort, 'session');
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function confirmThenPerformEffortSwitch(
  host: SlashCommandHost,
  thinking: ThinkingEffort,
  persist: ModelSwitchPersistence,
): Promise<void> {
  const alias = host.state.appState.model;
  const model = host.state.appState.availableModels[alias];
  if (
    model?.provider !== DEFAULT_OAUTH_PROVIDER_NAME ||
    thinking === host.state.appState.thinkingEffort
  ) {
    await performModelSwitch(host, alias, thinking, persist);
    return;
  }
  await ensureEffortSwitchConfig(host);
  if (matchedEffortSwitchRule(host, thinking) === undefined) {
    await performModelSwitch(host, alias, thinking, persist);
    return;
  }
  confirmThenPerformModelSwitch(host, alias, thinking, persist);
}

function effortDescriptions(): Record<string, string> | undefined {
  const config = peekEffortSwitchConfig();
  if (config?.descriptions?.enable !== true) return undefined;
  const descriptions: Record<string, string> = {};
  for (const [effort, localized] of Object.entries(config.descriptions.items ?? {})) {
    const description = localizedConfigText(localized);
    if (description !== undefined) descriptions[effort] = description;
  }
  return descriptions;
}

async function ensureEffortSwitchConfig(host: SlashCommandHost): Promise<void> {
  if (!needsEffortSwitchConfigRefresh()) return;
  try {
    await refreshEffortSwitchConfig({ accessToken: await host.harness.auth.getCachedAccessToken() });
  } catch {}
}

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
    if (result === undefined) return;
    for (const f of result.failed) {
      host.showStatus(
        t({
          en: `Skipped refreshing ${f.provider}: ${f.reason}`,
          zh: `已跳过刷新 ${f.provider}：${f.reason}`,
        }),
        'warning',
      );
    }
  } catch (error) {
    host.showStatus(
      t({
        en: `Skipped refreshing models: ${formatErrorMessage(error)}`,
        zh: `已跳过刷新模型列表：${formatErrorMessage(error)}`,
      }),
      'warning',
    );
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => {
          resolve(undefined);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function applyEditorChoice(host: SlashCommandHost, value: string): Promise<void> {
  const previous = host.state.appState.editorCommand ?? '';
  if (value === previous && value.length > 0) {
    host.showStatus(
      t({
        en: `Editor unchanged: ${value.length > 0 ? value : 'auto-detect'}`,
        zh: value.length > 0 ? `编辑器没有变化：${value}` : '编辑器没有变化：自动检测',
      }),
    );
    return;
  }

  const editorCommand = value.length > 0 ? value : null;
  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host)),
      editorCommand,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save editor: ${formatErrorMessage(error)}`,
        zh: `保存编辑器设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ editorCommand });
  host.showStatus(
    value.length > 0
      ? t({ en: `Editor set to "${value}".`, zh: `编辑器已设为「${value}」。` })
      : t({
          en: 'Editor set to auto-detect ($VISUAL / $EDITOR).',
          zh: '编辑器已设为自动检测（$VISUAL / $EDITOR）。',
        }),
  );
}

function pickerModelsForHost(host: SlashCommandHost): Record<string, ModelAlias> {
  return Object.fromEntries(
    Object.entries(host.state.appState.availableModels).map(([alias, model]) => [
      alias,
      effectiveModelForHost(host, model),
    ]),
  );
}

export async function showModelPicker(host: SlashCommandHost, selectedValue: string = host.state.appState.model): Promise<void> {
  const missing: SwitchConfirmConfigName[] = [];
  if (needsModelSwitchConfirmConfigRefresh()) missing.push(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
  if (needsEffortSwitchConfigRefresh()) missing.push(EFFORT_SWITCH_CONFIG_NAME);
  if (missing.length > 0) {
    try {
      const accessToken = await host.harness.auth.getCachedAccessToken();
      await refreshClientConfigs(missing, { accessToken });
    } catch {}
  }
  const models = pickerModelsForHost(host);
  const entries = Object.entries(models);
  if (entries.length === 0) {
    host.showNotice(
      t({ en: 'No models configured', zh: '还没有配置模型' }),
      t({
        en: 'Run /login to sign in to Kimi, or /provider to add another provider from a model catalog.',
        zh: '运行 /login 登录 Kimi，或运行 /provider 从模型目录添加其他供应商。',
      }),
    );
    return;
  }
  if (host.state.ui instanceof TuiDomScreen) {
    new ModelPickerDialog(host.state.ui, host.state, {
      models,
      providers: host.state.appState.availableProviders,
      currentValue: host.state.appState.model,
      selectedValue,
      currentThinkingEffort: host.state.appState.thinkingEffort,
      warning: hasConversationHistory(host) ? t(MODEL_SWITCH_CACHE_WARNING) : undefined,
      effortDescriptions: effortDescriptions(),
      onSelect: ({ alias, thinking }) => {
        confirmThenPerformModelSwitch(host, alias, thinking, 'model');
      },
      onSessionOnlySelect: ({ alias, thinking }) => {
        confirmThenPerformModelSwitch(host, alias, thinking, 'session');
      },
      onCancel: () => {},
    }).open();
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
      warning: hasConversationHistory(host) ? t(MODEL_SWITCH_CACHE_WARNING) : undefined,
      effortDescriptions: effortDescriptions(),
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

export function confirmThenPerformModelSwitch(
  host: SlashCommandHost,
  alias: string,
  thinking: ThinkingEffort,
  persist: ModelSwitchPersistence,
): void {
  const effortOnly = alias === host.state.appState.model && thinking !== host.state.appState.thinkingEffort;
  const rule = effortOnly ? matchedEffortSwitchRule(host, thinking) : matchedModelSwitchRule(host, alias);
  if (rule === undefined) {
    void performModelSwitch(host, alias, thinking, persist);
    return;
  }
  const availableModels = host.state.appState.availableModels;
  const fromModel = effortOnly
    ? thinkingEffortText(host.state.appState.thinkingEffort)
    : modelDisplayName(host.state.appState.model, availableModels[host.state.appState.model]);
  const toModel = effortOnly
    ? thinkingEffortText(thinking)
    : modelDisplayName(alias, availableModels[alias]);
  const sessionType = hasConversationHistory(host) ? 'old' : 'new';
  const dismiss = (): void => {
    if (host.state.activeDialog !== 'model-switch-confirm') return;
    host.state.activeDialog = null;
    host.restoreEditor();
  };
  let settled = false;
  host.mountEditorReplacement(
    new ModelSwitchConfirmDialogComponent({
      fromModel,
      toModel,
      sessionType,
      kind: effortOnly ? 'effort' : 'model',
      hint: resolveModelSwitchHint(rule),
      warning: resolveModelSwitchWarning(rule),
      onSelect: (action) => {
        if (settled) return;
        settled = true;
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

function matchedEffortSwitchRule(host: SlashCommandHost, thinking: ThinkingEffort): EffortSwitchRule | undefined {
  const previous = host.state.appState.thinkingEffort;
  const model = host.state.appState.availableModels[host.state.appState.model];
  if (model?.provider !== DEFAULT_OAUTH_PROVIDER_NAME) return undefined;
  if (thinking === previous) return undefined;
  return matchEffortSwitchRule(
    peekEffortSwitchConfig(),
    previous,
    thinking,
    hasConversationHistory(host) ? 'old' : 'new',
    model.model,
  );
}

export function matchedModelSwitchRule(host: SlashCommandHost, alias: string): ModelSwitchRule | undefined {
  const prevAlias = host.state.appState.model;
  if (alias === prevAlias) return undefined;
  const fromModelId = host.state.appState.availableModels[prevAlias]?.model;
  const toModelId = host.state.appState.availableModels[alias]?.model;
  if (fromModelId === undefined || toModelId === undefined) return undefined;
  return matchModelSwitchRule(
    peekModelSwitchConfirmConfig(),
    fromModelId,
    toModelId,
    hasConversationHistory(host) ? 'old' : 'new',
  );
}

export async function compactForModelSwitch(
  host: SlashCommandHost,
  session: Session,
): Promise<boolean> {
  type CompactionSettle = 'completed' | 'cancelled' | 'failed' | 'timeout';
  let settle: (outcome: CompactionSettle) => void = () => undefined;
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
      host.showNotice(
        t({ en: 'Model switch aborted — session changed.', zh: '会话已切换，模型没有变化。' }),
      );
    } else if (outcome === 'timeout') {
      host.showError(
        t({
          en: 'Timed out waiting for compaction — model unchanged.',
          zh: '等待压缩超时，模型没有切换。',
        }),
      );
    } else if (outcome === 'cancelled') {
      host.showNotice(
        t({ en: 'Compaction cancelled — model unchanged.', zh: '已取消压缩，模型没有切换。' }),
      );
    } else {
      host.showNotice(
        t({ en: 'Model switch aborted — model unchanged.', zh: '切换已中止，模型没有变化。' }),
      );
    }
    return false;
  } catch (error) {
    if (isKimiError(error) && error.code === ErrorCodes.COMPACTION_UNABLE) {
      host.showError(
        t({
          en: "Couldn't compact while the agent is still running — model unchanged. Pause the goal or switch with Continue as-is.",
          zh: '智能体还在运行，无法压缩，模型没有切换。先暂停目标，或选择「直接继续」来切换。',
        }),
      );
    } else {
      host.showError(
        t({
          en: `Failed to compact: ${formatErrorMessage(error)}. Model unchanged.`,
          zh: `压缩失败：${formatErrorMessage(error)}。模型没有切换。`,
        }),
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
    host.showNotice(
      t({
        en: 'Skipped compaction — context was already compacted. Switching model.',
        zh: '上下文已经压缩过，直接切换模型。',
      }),
    );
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


function showSecondaryModelPicker(
  host: SlashCommandHost,
  models: Record<string, ModelAlias>,
  currentValue: string,
  selectedValue?: string,
  title = t({ en: ' Select a secondary model (subagents)', zh: ' 选择子智能体模型' }),
): void {
  if (host.state.ui instanceof TuiDomScreen) {
    new ModelPickerDialog(host.state.ui, host.state, {
      models,
      providers: host.state.appState.availableProviders,
      currentValue,
      selectedValue,
      currentThinkingEffort: 'off',
      thinkingControl: false,
      title,
      onSelect: ({ alias }) => {
        void performSecondaryModelSave(host, alias);
      },
      onCancel: () => {},
    }).open();
    return;
  }
  host.mountEditorReplacement(
    new TabbedModelSelectorComponent({
      models,
      providers: host.state.appState.availableProviders,
      currentValue,
      selectedValue,
      currentThinkingEffort: 'off',
      thinkingControl: false,
      title,
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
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

async function performSecondaryModelSave(host: SlashCommandHost, alias: string): Promise<void> {
  const displayName = modelDisplayName(alias, host.state.appState.availableModels[alias]);
  let replacedPool = false;
  const props = {
    follow_main: false,
    models: alias,
    candidate_count: 1,
    described_model_count: 0,
    has_rule: false,
    mode: 'single' as const,
  };
  try {
    const config = await host.harness.getConfig({ reload: true });
    const secondary = config.secondaryModel;
    const existing = secondary?.models ?? {};
    const existingKeys = Object.keys(existing);
    const models: Record<string, (typeof existing)[string] | null> = {
      [alias]: existing[alias] ?? '',
    };
    for (const key of existingKeys) {
      if (key !== alias) models[key] = null;
    }
    replacedPool = currentSecondarySelection(secondary).isPool;
    const entry = existing[alias];
    const description = typeof entry === 'string' ? entry : (entry?.description ?? '');
    props.described_model_count = description.trim().length > 0 ? 1 : 0;
    props.has_rule = (secondary?.rule?.trim().length ?? 0) > 0;
    await host.harness.setConfig({
      secondaryModel: {
        followMain: null,
        providers: null,
        models,
      },
    });
  } catch (error) {
    trackSecondaryModelSaved(host, props, error);
    host.showError(
      t({
        en: `Failed to save secondary model: ${formatErrorMessage(error)}`,
        zh: `保存子智能体模型失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }
  trackSecondaryModelSaved(host, props);
  const replacedNote = replacedPool
    ? t({ en: ' Replaced the previous candidate pool.', zh: '已替换之前的候选模型。' })
    : '';
  host.showStatus(
    t({
      en: `Subagents now run only on ${displayName}.${replacedNote} Run /secondary-model follow to reset.`,
      zh: `${replacedNote}子智能体现在只使用 ${displayName}。运行 /secondary-model follow 可以恢复跟随主模型。`,
    }),
    'success',
  );
}

function showThemePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ThemeSelectorComponent({
      currentValue: host.state.appState.theme,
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
  const name = isBuiltInTheme(theme) ? t(BUILT_IN_THEME_NAMES[theme]) : theme;
  if (theme === host.state.appState.theme) {
    if (theme === 'auto') host.refreshTerminalThemeTracking();
    host.showStatus(t({ en: `Theme unchanged: "${name}".`, zh: `主题没有变化：「${name}」。` }));
    return;
  }

  if (!isBuiltInTheme(theme)) {
    const palette = await loadCustomThemeMerged(theme);
    if (palette === null) {
      host.showStatus(
        t({ en: `Theme "${theme}" could not be loaded.`, zh: `无法加载主题「${theme}」。` }),
        'error',
      );
      return;
    }
  }

  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host)),
      theme,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save theme: ${formatErrorMessage(error)}`,
        zh: `保存主题失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  const resolved = theme === 'auto'
    ? (currentTheme.palette === lightColors ? 'light' : 'dark')
    : undefined;
  await host.applyTheme(theme, resolved);
  host.refreshTerminalThemeTracking();
  host.track('theme_switch', { theme });
  if (resolved === undefined) {
    host.showStatus(t({ en: `Theme set to "${name}".`, zh: `主题已设为「${name}」。` }));
    return;
  }
  const current = t(BUILT_IN_THEME_NAMES[resolved]);
  host.showStatus(
    t({
      en: `Theme set to "${name}" (tracking terminal; current: ${current}).`,
      zh: `主题已设为「${name}」（跟随终端，当前：${current}）。`,
    }),
  );
}

function showLanguagePicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new LanguageSelectorComponent({
      currentValue: host.state.appState.language ?? DEFAULT_LOCALE,
      onSelect: (value) => {
        host.restoreEditor();
        void applyLanguageChoice(host, value);
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function applyLanguageChoice(host: SlashCommandHost, language: Locale): Promise<void> {
  if (language === (host.state.appState.language ?? DEFAULT_LOCALE)) {
    host.showStatus(t({ en: 'Language unchanged: English.', zh: '界面语言没有变化：简体中文。' }));
    return;
  }

  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host)),
      language,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save language: ${formatErrorMessage(error)}`,
        zh: `保存界面语言失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.applyLanguage(language);
  host.track('language_switch', { language });
  host.showStatus(t({ en: 'Language set to English.', zh: '界面语言已设为简体中文。' }));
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
  let betaState: BetaMasterSwitchState | undefined;
  try {
    [features, betaState] = await Promise.all([
      host.harness.getExperimentalFeatures(),
      host.harness.getExperimentalBetaState?.(),
    ]);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to load experimental features: ${formatErrorMessage(error)}`,
        zh: `加载实验室功能失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }
  mountExperimentsPanel(host, features, betaState);
}

const AUTO_REVIEW_FALLBACK_NOTICE_TITLE: LocalizedText = {
  en: 'Tool approval review will use your main model',
  zh: '工具审批复核会使用你的主模型',
};
const AUTO_REVIEW_FALLBACK_NOTICE_DETAIL: LocalizedText = {
  en: 'Run /login to use the default Kimi Code review setup, or customize `[auto_review]` in config.toml.',
  zh: '运行 /login 使用 Kimi Code 默认的复核配置，或在 config.toml 的 `[auto_review]` 中自定义。',
};

async function shouldShowAutoReviewFallbackNotice(
  host: SlashCommandHost,
  config: KimiConfig | undefined,
): Promise<boolean> {
  const configuredModel = config?.autoReview?.model;
  if (typeof configuredModel === 'string' && configuredModel.trim().length > 0) {
    return false;
  }
  if (typeof host.harness.auth?.status === 'function') {
    const status = await host.harness.auth.status(DEFAULT_OAUTH_PROVIDER_NAME).catch(() => undefined);
    const hasToken =
      status?.providers.some(
        (entry) => entry.providerName === DEFAULT_OAUTH_PROVIDER_NAME && entry.hasToken,
      ) ?? false;
    return !hasToken;
  }
  return config?.providers?.[DEFAULT_OAUTH_PROVIDER_NAME]?.oauth === undefined;
}

export async function applyExperimentalFeatureChanges(
  host: SlashCommandHost,
  changes: readonly ExperimentalFeatureDraftChange[],
): Promise<void> {
  if (changes.length === 0) {
    host.showStatus(
      t({ en: 'No experimental feature changes to apply.', zh: '没有需要应用的实验室功能更改。' }),
      'textMuted',
    );
    return;
  }

  const experimentalBucket: Record<string, boolean> = {};
  for (const change of changes) {
    experimentalBucket[change.id] = change.enabled;
  }

  try {
    const updatedConfig = await host.harness.setConfig({
      experimental: { cli: experimentalBucket },
    });
    const [features, betaState] = await Promise.all([
      host.harness.getExperimentalFeatures(),
      host.harness.getExperimentalBetaState?.(),
    ]);
    setExperimentalFeatures(features);
    host.refreshSlashCommandAutocomplete();
    host.restoreEditor();

    const featureById = new Map(features.map((feature) => [feature.id, feature]));
    const shouldReloadSession =
      host.session !== undefined &&
      changes.some((change) => {
        if (change.id === BETA_MASTER_CONFIG_KEY) {
          return features.some(
            (feature) => feature.stage === 'beta' && feature.effectTiming === 'immediate',
          );
        }
        const meta = featureById.get(change.id);
        return meta === undefined || meta.effectTiming === 'immediate';
      });

    if (shouldReloadSession && host.session !== undefined) {
      const reloadedSession = await host.harness.reloadSession({ id: host.session.id });
      await host.reloadCurrentSessionView(
        reloadedSession,
        t({
          en: 'Experimental features updated. Session reloaded.',
          zh: '实验室功能已更新，会话已重新加载。',
        }),
      );
    } else {
      host.showStatus(
        t({ en: 'Experimental features updated.', zh: '实验室功能已更新。' }),
        'success',
      );
    }

    const noticedIds = new Set<string>();
    for (const change of changes) {
      const affected =
        change.id === BETA_MASTER_CONFIG_KEY
          ? features.filter((feature) => feature.stage === 'beta')
          : [featureById.get(change.id)].filter(
              (feature): feature is ExperimentalFeatureState => feature !== undefined,
            );
      for (const feature of affected) {
        if (noticedIds.has(feature.id)) continue;
        if (feature.effectTiming === 'restart' && feature.enabled && !feature.active) {
          noticedIds.add(feature.id);
          host.showNotice(
            t({
              en: `${feature.title} takes effect after restarting Kimi Code.`,
              zh: `重启 Kimi Code 后，${feature.title} 才会生效。`,
            }),
          );
        } else if (
          host.session !== undefined &&
          feature.effectTiming === 'next-session' &&
          change.enabled
        ) {
          noticedIds.add(feature.id);
          host.showNotice(
            t({
              en: `Start a new session to use ${feature.title} if this session was created with the feature disabled.`,
              zh: `如果当前会话创建时没有开启 ${feature.title}，需要新建会话才能使用。`,
            }),
          );
        }
      }
    }

    const enabledAutoReview = changes.some(
      (change) => change.id === 'auto_review' && change.enabled,
    );
    if (
      enabledAutoReview &&
      featureById.get('auto_review')?.enabled !== false &&
      (await shouldShowAutoReviewFallbackNotice(host, updatedConfig))
    ) {
      host.showNotice(t(AUTO_REVIEW_FALLBACK_NOTICE_TITLE), t(AUTO_REVIEW_FALLBACK_NOTICE_DETAIL));
    }

    const betaChange = changes.find((change) => change.id === BETA_MASTER_CONFIG_KEY);
    host.track('experimental_features_apply', {
      changed: changes.length,
      changed_keys: changes
        .map((change) => change.id)
        .toSorted()
        .join(','),
      beta_enabled: betaState?.enabled ?? betaChange?.enabled ?? false,
      flags: features
        .filter((feature) => feature.stage !== 'ga' && feature.stage !== 'canary' && feature.enabled)
        .map((feature) => feature.id)
        .toSorted()
        .join(','),
    });
  } catch (error) {
    host.showError(
      t({
        en: `Failed to update experimental features: ${formatErrorMessage(error)}`,
        zh: `更新实验室功能失败：${formatErrorMessage(error)}`,
      }),
    );
  }
}

function mountExperimentsPanel(
  host: SlashCommandHost,
  features: readonly ExperimentalFeatureState[],
  betaState?: BetaMasterSwitchState,
): void {
  host.mountEditorReplacement(
    new ExperimentsSelectorComponent({
      features,
      betaState,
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
      t({
        en: `Automatic updates already ${autoInstall ? 'enabled' : 'disabled'}.`,
        zh: autoInstall ? '自动更新已经是开启状态。' : '自动更新已经是关闭状态。',
      }),
    );
    return;
  }

  const upgrade = { autoInstall };
  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host as unknown as SlashCommandHost)),
      upgrade,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save automatic update setting: ${formatErrorMessage(error)}`,
        zh: `保存自动更新设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ upgrade });
  host.track('upgrade_preference_changed', { auto_install: autoInstall });
  host.showStatus(
    t({
      en: `Automatic updates ${autoInstall ? 'enabled' : 'disabled'}.`,
      zh: autoInstall ? '自动更新已开启。' : '自动更新已关闭。',
    }),
  );
}

async function applyPermissionChoice(host: SlashCommandHost, mode: PermissionMode): Promise<void> {
  if (mode === host.state.appState.permissionMode) {
    host.showStatus(
      t({
        en: `Permission mode unchanged: ${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}.`,
        zh: `权限模式没有变化：${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}。`,
      }),
    );
    return;
  }

  try {
    if (host.session !== undefined) {
      await host.session.setPermission(mode);
    }
  } catch (error) {
    const msg = formatErrorMessage(error);
    host.showError(
      t({ en: `Failed to set permission mode: ${msg}`, zh: `设置权限模式失败：${msg}` }),
    );
    return;
  }

  host.setAppState({ permissionMode: mode });
  host.showNotice(
    t({
      en: `Permission mode: ${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
      zh: `权限模式：${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
    }),
  );
  if (mode !== 'manual') {
    host.showStatus(t(PERMISSION_MODE_DESCRIPTIONS[mode]), 'warning');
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
  setAppState(
    patch: Pick<SlashCommandHost['state']['appState'], 'disableFeedbackSurvey'>,
  ): void;
  showStatus(msg: string, color?: string): void;
};

export async function applySurveyPreferenceChoice(
  host: SurveyPreferenceHost,
  enabled: boolean,
): Promise<void> {
  const disableFeedbackSurvey = !enabled;
  if (disableFeedbackSurvey === (host.state.appState.disableFeedbackSurvey === true)) {
    host.showStatus(
      t({
        en: `Feedback survey already ${enabled ? 'enabled' : 'disabled'}.`,
        zh: enabled ? '反馈问卷已经是开启状态。' : '反馈问卷已经是关闭状态。',
      }),
    );
    return;
  }

  try {
    await host.harness.setConfig({ disableFeedbackSurvey });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save session rating setting: ${formatErrorMessage(error)}`,
        zh: `保存反馈问卷设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ disableFeedbackSurvey });
  host.showStatus(
    t({
      en: `Feedback survey ${enabled ? 'enabled' : 'disabled'}.`,
      zh: enabled ? '反馈问卷已开启。' : '反馈问卷已关闭。',
    }),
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
      t({
        en: `Mermaid diagrams already ${enabled ? 'enabled' : 'disabled'}.`,
        zh: enabled ? 'Mermaid 图表已经是开启状态。' : 'Mermaid 图表已经是关闭状态。',
      }),
    );
    return;
  }

  const markdown: MarkdownConfig = { mermaid };
  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host as unknown as SlashCommandHost)),
      markdown,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save mermaid diagram setting: ${formatErrorMessage(error)}`,
        zh: `保存 Mermaid 图表设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  setMarkdownMermaidMode(mermaid);
  host.setAppState({ markdown });
  host.state.transcriptContainer.invalidate();
  host.state.ui.requestRender(true);
  host.showStatus(
    t({
      en: `Mermaid diagrams ${enabled ? 'enabled' : 'disabled'}.`,
      zh: enabled ? 'Mermaid 图表已开启。' : 'Mermaid 图表已关闭。',
    }),
  );
}

function showCopyOnSelectPicker(host: SlashCommandHost): void {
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
      t({
        en: `Copy on select already ${enabled ? 'enabled' : 'disabled'}.`,
        zh: enabled ? '选中即复制已经是开启状态。' : '选中即复制已经是关闭状态。',
      }),
    );
    return;
  }

  try {
    await saveTuiConfig({ ...(await savedTuiConfig(host)), copyOnSelect: enabled });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save copy on select setting: ${formatErrorMessage(error)}`,
        zh: `保存选中即复制设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ copyOnSelect: enabled });
  if (isViewportTUI(host.state.ui)) host.state.ui.setCopyOnSelect(enabled);
  host.showStatus(
    t({
      en: `Copy on select ${enabled ? 'enabled' : 'disabled'}.`,
      zh: enabled ? '选中即复制已开启。' : '选中即复制已关闭。',
    }),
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
    host.showStatus(
      t({ en: `Scroll speed already ${label}.`, zh: `滚动速度已经是「${label}」。` }),
    );
    return;
  }

  try {
    await saveTuiConfig({ ...(await savedTuiConfig(host)), wheelScrollLines: lines });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save scroll speed setting: ${formatErrorMessage(error)}`,
        zh: `保存滚动速度设置失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ wheelScrollLines: lines });
  if (isViewportTUI(host.state.ui)) host.state.ui.setWheelScrollLines(lines);
  host.showStatus(
    t({ en: `Scroll speed set to ${label}.`, zh: `滚动速度已设为「${label}」。` }),
    'success',
  );
}

function showToolCallDensityPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ToolCallDensitySelectorComponent({
      current: host.state.appState.transcript,
      layout: host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_PREVIEW_ROWS },
      onSelect: (toolCallDensity) => {
        host.restoreEditor();
        void applyTranscriptConfigChoice(host, { toolCallDensity });
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

function showThinkingDisplayPicker(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new ThinkingDisplaySelectorComponent({
      current: host.state.appState.transcript,
      layout: host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_PREVIEW_ROWS },
      onSelect: (thinking) => {
        host.restoreEditor();
        void applyTranscriptConfigChoice(host, { thinking });
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

export async function applyTranscriptConfigChoice(
  host: SlashCommandHost,
  choice: Partial<TranscriptConfig>,
): Promise<void> {
  const current = host.state.appState.transcript;
  const transcript: TranscriptConfig = { ...current, ...choice };
  if (
    transcript.toolCallDensity === current.toolCallDensity &&
    transcript.thinking === current.thinking
  ) {
    host.showStatus(
      t({ en: 'Transcript display settings unchanged.', zh: '对话内容的显示设置没有变化。' }),
    );
    return;
  }
  try {
    const saved = await savedTuiConfig(host);
    await saveTuiConfig({ ...saved, transcript: { ...saved.transcript, ...choice } });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save transcript display settings: ${formatErrorMessage(error)}`,
        zh: `保存对话内容的显示设置失败：${formatErrorMessage(error)}`,
      }),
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
  host.showStatus(
    t({ en: 'Transcript display settings updated.', zh: '对话内容的显示设置已更新。' }),
    'success',
  );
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
    return resolution.overriddenByEnv
      ? t({
          en: 'Unset KIMI_CODE_TUI_FULL_SCREEN for tui_mode in tui.toml to take effect.',
          zh: '删除环境变量 KIMI_CODE_TUI_FULL_SCREEN 后，tui.toml 中的 tui_mode 才会生效。',
        })
      : t({
          en: 'This terminal automatically falls back to regular mode unless KIMI_CODE_TUI_FULL_SCREEN=1 is set.',
          zh: '这个终端会自动退回常规模式，除非设置 KIMI_CODE_TUI_FULL_SCREEN=1。',
        });
  }
  return resolution.overriddenByEnv
    ? t({
        en: 'Saved to tui.toml; unset KIMI_CODE_TUI_FULL_SCREEN for it to take effect.',
        zh: '已保存到 tui.toml，删除环境变量 KIMI_CODE_TUI_FULL_SCREEN 后生效。',
      })
    : t({
        en: 'Saved to tui.toml; this terminal automatically falls back to regular mode unless KIMI_CODE_TUI_FULL_SCREEN=1 is set.',
        zh: '已保存到 tui.toml。这个终端会自动退回常规模式，除非设置 KIMI_CODE_TUI_FULL_SCREEN=1。',
      });
}

export async function applyTuiModeChoice(host: TuiModeHost, tuiMode: TuiMode): Promise<void> {
  const resolved = resolveTuiMode(tuiMode);
  const configChanged = tuiMode !== host.state.appState.tuiMode;
  if (configChanged) {
    try {
      await saveTuiConfig({
        ...(await savedTuiConfig(host as unknown as SlashCommandHost)),
        tuiMode,
      });
    } catch (error) {
      host.showStatus(
        t({
          en: `Failed to save TUI mode: ${formatErrorMessage(error)}`,
          zh: `保存 TUI 模式失败：${formatErrorMessage(error)}`,
        }),
        'error',
      );
      return;
    }

    host.setAppState({ tuiMode });
    host.track?.('tui_mode_switch', { tui_mode: tuiMode });
  }

  const name = t(TUI_MODE_NAMES[tuiMode]);
  const setLabel = t({ en: `TUI mode set to ${name}.`, zh: `TUI 模式已设为「${name}」。` });
  const reportConfigStatus = (): void => {
    if (configChanged) {
      host.showStatus(setLabel, 'success');
    } else {
      host.showStatus(t({ en: `TUI mode already ${name}.`, zh: `TUI 模式已经是「${name}」。` }));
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
        configChanged
          ? setLabel
          : t({ en: `Switched TUI mode to ${name}.`, zh: `TUI 模式已切换到「${name}」。` }),
        'success',
      );
      return;
    case 'unchanged':
      reportConfigStatus();
      return;
    case 'blocked':
      reportConfigStatus();
      host.showNotice(t(TUI_MODE_SWITCH_BLOCKED_NOTICE));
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
  const name = t(FOLLOW_UP_BEHAVIOR_NAMES[followUpBehavior]);
  if (followUpBehavior === host.state.appState.followUpBehavior) {
    host.showStatus(
      t({
        en: `Follow-up behavior already ${name}.`,
        zh: `运行中发送消息的方式已经是「${name}」。`,
      }),
    );
    return;
  }

  try {
    await saveTuiConfig({
      ...(await savedTuiConfig(host as unknown as SlashCommandHost)),
      followUpBehavior,
    });
  } catch (error) {
    host.showStatus(
      t({
        en: `Failed to save follow-up behavior: ${formatErrorMessage(error)}`,
        zh: `保存运行中发送消息的方式失败：${formatErrorMessage(error)}`,
      }),
      'error',
    );
    return;
  }

  host.setAppState({ followUpBehavior });
  host.showStatus(
    t({ en: `Follow-up behavior set to ${name}.`, zh: `运行中发送消息的方式已设为「${name}」。` }),
    'success',
  );
}

export function showSettingsSelector(host: SlashCommandHost): void {
  host.mountEditorReplacement(
    new SettingsSelectorComponent({
      fullscreen: host.state.ui.mode === 'fullscreen',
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
    case 'model': void showModelPicker(host); return;
    case 'permission': showPermissionPicker(host); return;
    case 'theme': showThemePicker(host); return;
    case 'language': showLanguagePicker(host); return;
    case 'tuiMode': showTuiModePicker(host); return;
    case 'toolCallDensity': showToolCallDensityPicker(host); return;
    case 'thinking': showThinkingDisplayPicker(host); return;
    case 'copyOnSelect': showCopyOnSelectPicker(host); return;
    case 'scrollSpeed': showScrollSpeedPicker(host); return;
    case 'mermaid': showMermaidPreferencePicker(host); return;
    case 'editor': showEditorPicker(host); return;
    case 'followUpBehavior': showFollowUpBehaviorPicker(host); return;
    case 'survey': showSurveyPreferencePicker(host); return;
    case 'experiments': void showExperimentsPanel(host); return;
    case 'upgrade': showUpdatePreferencePicker(host); return;
    case 'usage': void showUsage(host); return;
  }
}
