import type { KimiConfig } from '@moonshot-ai/kimi-code-sdk';
import { TuiAltScreen } from '@moonshot-ai/pi-tui';

import { setLocale, t } from '#/i18n';
import { currentTheme, lightColors } from '#/tui/theme';

import {
  DEFAULT_MARKDOWN_CONFIG,
  loadTuiConfig,
  resolveTuiMode,
  resolveWheelScrollLines,
  type TuiConfig,
} from '../config';
import { getTuiModeSwitchBlockedNotice } from '../constant/kimi-tui';
import { setMarkdownMermaidMode, setMarkdownRenderLatex } from '../utils/markdown-options';
import type { SlashCommandHost } from './dispatch';
import { applyTranscriptPresentation, tuiModeOverrideNotice } from './config';
import { setExperimentalFeatures } from './experimental-flags';

export async function handleReloadTuiCommand(host: SlashCommandHost): Promise<void> {
  const tuiConfig = await loadTuiConfig(undefined, (message) =>
    host.showStatus(message, 'warning'),
  );
  await applyReloadedTuiConfig(host, tuiConfig);
  host.showStatus(t('tui.statusMessages.reloadTuiConfigReloaded'), 'success');
}

export async function handleReloadCommand(host: SlashCommandHost): Promise<void> {
  const tuiConfig = await loadTuiConfig(undefined, (message) =>
    host.showStatus(message, 'warning'),
  );
  const session = host.session;

  if (session !== undefined) {
    const reloadedSession = await host.harness.reloadSession({
      id: session.id,
      forcePluginSessionStartReminder: true,
    });
    await host.reloadCurrentSessionView(reloadedSession, t('tui.statusMessages.reloadSession'));
  }

  const config = await host.harness.getConfig({ reload: true });
  setExperimentalFeatures(await host.harness.getExperimentalFeatures());
  if (session === undefined) {
    // Session-less v2: rebuild the workspace-level dynamic commands too, so
    // skill/plugin changes apply before the first session exists.
    await host.refreshSkillCommands();
    await host.refreshPluginCommands();
  }
  host.refreshSlashCommandAutocomplete();
  applyRuntimeConfig(host, config);
  host.setAppState({
    disableFeedbackSurvey: config.disableFeedbackSurvey ?? tuiConfig.disableFeedbackSurvey,
  });
  await applyReloadedTuiConfig(host, tuiConfig);

  if (session === undefined) {
    // Still session-less on the v2 engine: refresh the lazy defaults too, so
    // defaults edited externally (config.toml, a newly added default model)
    // reach the first lazy-created session instead of staying stale.
    await host.hydrateLazyConfigDefaults();
    host.showStatus(t('tui.statusMessages.reloadNoActiveSession'), 'success');
  }
}

export async function applyReloadedTuiConfig(
  host: SlashCommandHost,
  config: TuiConfig,
): Promise<void> {
  // Set the LaTeX toggle before applyTheme: theme application invalidates the
  // transcript components, which rebuild their Markdown children and copy the
  // options at construction — so the new value must be live by then.
  setMarkdownRenderLatex(config.renderLatex ?? true);
  setMarkdownMermaidMode(config.markdown?.mermaid ?? DEFAULT_MARKDOWN_CONFIG.mermaid);
  const resolved =
    config.theme === 'auto' ? (currentTheme.palette === lightColors ? 'light' : 'dark') : undefined;
  await host.applyTheme(config.theme, resolved);
  host.refreshTerminalThemeTracking();
  host.setAppState({
    editorCommand: config.editorCommand,
    tuiMode: config.tuiMode,
    copyOnSelect: config.copyOnSelect,
    wheelScrollLines: config.wheelScrollLines,
    disablePasteBurst: config.disablePasteBurst,
    renderLatex: config.renderLatex,
    cacheExpiryHint: config.cacheExpiryHint,
    autoSessionTitle: config.autoSessionTitle,
    followUpBehavior: config.followUpBehavior,
    notifications: config.notifications,
    upgrade: config.upgrade,
    statusLine: config.statusLine,
    markdown: config.markdown,
    transcript: config.transcript,
  });
  // Exact shape of `applyLocaleChoice` (commands/config.ts): the UI locale only
  // takes effect when the i18n engine, the engine-side translator and appState
  // all move together — keeping the field list here in sync with that one
  // avoids a reload that reports success while the language stays put.
  if (config.locale !== host.state.appState.locale) {
    setLocale(config.locale);
    host.harness.setEngineLocale(config.locale);
    host.setAppState({ locale: config.locale });
  }
  host.state.editor.setDisablePasteBurst(config.disablePasteBurst);
  const applyNonSwitchedUpdates = (): void => {
    applyTranscriptPresentation(host);
    if (host.state.ui instanceof TuiAltScreen) {
      host.state.ui.setCopyOnSelect(config.copyOnSelect !== false);
      host.state.ui.setWheelScrollLines(resolveWheelScrollLines(config.wheelScrollLines));
    }
  };
  const resolution = resolveTuiMode(config.tuiMode);
  const overrideNotice = tuiModeOverrideNotice(resolution, config.tuiMode, 'reload');
  if (overrideNotice !== undefined) {
    applyNonSwitchedUpdates();
    host.showNotice(overrideNotice);
    return;
  }
  const switchResult = host.switchTuiMode(resolution.mode);
  if (switchResult.status !== 'switched') {
    applyNonSwitchedUpdates();
  }
  if (switchResult.status === 'blocked') {
    host.showNotice(getTuiModeSwitchBlockedNotice());
  }
}

function applyRuntimeConfig(host: SlashCommandHost, config: KimiConfig): void {
  host.setAppState({
    availableModels: config.models ?? {},
    availableProviders: config.providers ?? {},
  });
}
