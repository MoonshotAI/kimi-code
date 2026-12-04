import { afterEach, beforeEach, describe, expect, it, mock, type Mock } from 'bun:test';

import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';

import { getLocale, setLocale } from '#/i18n';
import type { SlashCommandHost } from '#/tui/commands';
import { handleAdvisorCommand, showSettingsSelector } from '#/tui/commands/config';
import { SettingsSelectorComponent } from '#/tui/components/dialogs/settings-selector';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { waitForAssertion } from '#test/helpers/waitFor';

interface PickerOptions {
  readonly models: Record<string, ModelAlias>;
  readonly currentValue: string;
  readonly selectedValue?: string;
  readonly currentThinkingEffort: string;
  readonly title?: string;
  readonly thinkingControl?: boolean;
  readonly onSelect: (selection: { alias: string; thinking: string }) => void;
}

function model(name: string): ModelAlias {
  return {
    provider: 'test',
    model: name,
    maxContextSize: 200_000,
    displayName: name,
  } as unknown as ModelAlias;
}

function makeHost(options?: {
  readonly advisor?: { enabled?: boolean; model?: string; effort?: string };
}) {
  const appState = {
    model: 'k2',
    availableModels: {
      k2: model('k2'),
      opus: model('opus'),
    } as Record<string, ModelAlias>,
    availableProviders: {},
    transcriptEntries: [],
  };
  const host = {
    state: {
      appState,
      transcriptEntries: [],
      ui: { mode: 'regular' },
    },
    authFlow: {
      refreshOAuthProviderModels: mock(() => Promise.resolve({ changed: [], failed: [] })),
    },
    harness: {
      getConfig: mock(() =>
        Promise.resolve({
          providers: {},
          advisor: options?.advisor,
        }),
      ),
      setConfig: mock(() => Promise.resolve({})),
    },
    setAppState: mock((patch) => Object.assign(appState, patch)),
    mountEditorReplacement: mock(),
    restoreEditor: mock(),
    showStatus: mock(),
    showError: mock(),
    showNotice: mock(),
    track: mock(),
  } as unknown as SlashCommandHost & {
    harness: {
      getConfig: Mock<(...args: unknown[]) => unknown>;
      setConfig: Mock<(...args: unknown[]) => unknown>;
    };
    mountEditorReplacement: Mock<(...args: unknown[]) => unknown>;
    showStatus: Mock<(...args: unknown[]) => unknown>;
    showError: Mock<(...args: unknown[]) => unknown>;
    showNotice: Mock<(...args: unknown[]) => unknown>;
  };
  return { host };
}

function mountedPicker(host: {
  mountEditorReplacement: Mock<(...args: unknown[]) => unknown>;
}): PickerOptions {
  expect(host.mountEditorReplacement).toHaveBeenCalledTimes(1);
  const component = host.mountEditorReplacement.mock.calls[0]![0];
  expect(component).toBeInstanceOf(TabbedModelSelectorComponent);
  return (component as { opts: PickerOptions }).opts;
}

describe('handleAdvisorCommand', () => {
  const previousLocale = getLocale();
  beforeEach(() => {
    setLocale('en');
  });
  afterEach(() => {
    setLocale(previousLocale);
  });

  it('opens the model picker with thinking control and persists advisor config on select', async () => {
    const { host } = makeHost({ advisor: { enabled: true, model: 'opus', effort: 'high' } });

    await handleAdvisorCommand(host, '');

    const opts = mountedPicker(host);
    expect(opts.currentValue).toBe('opus');
    expect(opts.currentThinkingEffort).toBe('high');
    expect(opts.thinkingControl).toBe(true);
    expect(opts.title).toContain('advisor');

    opts.onSelect({ alias: 'k2', thinking: 'medium' });
    await waitForAssertion(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      advisor: { enabled: true, model: 'k2', effort: 'medium' },
    });
  });

  it('turns advisor off with /advisor off', async () => {
    const { host } = makeHost({ advisor: { enabled: true, model: 'opus' } });

    await handleAdvisorCommand(host, 'off');

    expect(host.harness.setConfig).toHaveBeenCalledWith({ advisor: { enabled: false } });
    expect(host.showStatus).toHaveBeenCalledWith('Advisor mode turned off.');
  });

  it('reports current advisor status with /advisor status', async () => {
    const { host } = makeHost({ advisor: { enabled: true, model: 'opus', effort: 'high' } });

    await handleAdvisorCommand(host, 'status');

    expect(host.showStatus).toHaveBeenCalledWith('Advisor mode is on: opus (high).');
  });

  it('re-enables saved model with /advisor on', async () => {
    const { host } = makeHost({ advisor: { enabled: false, model: 'opus', effort: 'medium' } });

    await handleAdvisorCommand(host, 'on');

    expect(host.harness.setConfig).toHaveBeenCalledWith({ advisor: { enabled: true } });
    expect(host.showStatus).toHaveBeenCalled();
  });

  it('enables advisor with the main model when no advisor model is chosen', async () => {
    const { host } = makeHost();

    await handleAdvisorCommand(host, 'on');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      advisor: { enabled: true, model: 'k2' },
    });
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalled();
  });

  it('rejects unknown alias argument without opening picker', async () => {
    const { host } = makeHost();

    await handleAdvisorCommand(host, 'missing');

    expect(host.showError).toHaveBeenCalledWith('Unknown model alias: missing');
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('opens the advisor picker from /settings advisor selection', async () => {
    const { host } = makeHost({ advisor: { enabled: false, model: 'opus' } });

    showSettingsSelector(host);
    expect(host.mountEditorReplacement).toHaveBeenCalledTimes(1);
    const settingsPicker = host.mountEditorReplacement.mock.calls[0]![0];
    expect(settingsPicker).toBeInstanceOf(SettingsSelectorComponent);
    const settingsOpts = (settingsPicker as { opts: { onSelect: (value: string) => void } }).opts;
    settingsOpts.onSelect('advisor');

    await waitForAssertion(() => {
      expect(host.mountEditorReplacement).toHaveBeenCalledTimes(2);
    });
    const secondComponent = host.mountEditorReplacement.mock.calls[1]![0];
    expect(secondComponent).toBeInstanceOf(TabbedModelSelectorComponent);
    const opts = (secondComponent as { opts: PickerOptions }).opts;
    expect(opts.currentValue).toBe('opus');
    expect(opts.thinkingControl).toBe(true);
  });
});
