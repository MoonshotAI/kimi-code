import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands';
import { handleSecondaryModelCommand } from '#/tui/commands/config';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';

interface PickerOptions {
  readonly models: Record<string, ModelAlias>;
  readonly currentValue: string;
  readonly selectedValue?: string;
  readonly title?: string;
  readonly thinkingControl?: boolean;
  readonly onSelect: (selection: { alias: string }) => void;
}

function model(name: string, extra?: Partial<ModelAlias>): ModelAlias {
  return {
    provider: 'test',
    model: name,
    maxContextSize: 200_000,
    displayName: name,
    ...extra,
  } as unknown as ModelAlias;
}

function makeHost(options?: {
  readonly secondaryModel?: {
    defaultModel?: string;
    models?: Record<string, string | { description?: string; effort?: string }>;
    allModels?: boolean;
    rule?: string;
    defaultEffort?: string;
  };
}) {
  const appState = {
    availableModels: {
      k2: model('k2', { capabilities: ['thinking'] }),
      cheap: model('cheap', { capabilities: ['thinking'], supportEfforts: ['low', 'high'] }),
      k3: model('k3', {
        capabilities: ['thinking', 'always_thinking'],
        supportEfforts: ['low', 'high', 'max'],
      }),
      'primary': model('primary'),
    } as Record<string, ModelAlias>,
    availableProviders: {},
    transcriptEntries: [],
  };
  const host = {
    state: {
      appState,
      transcriptEntries: [],
    },
    authFlow: {
      refreshOAuthProviderModels: vi.fn(async () => undefined),
    },
    harness: {
      getConfig: vi.fn(async () => ({
        providers: {},
        secondaryModel: options?.secondaryModel,
      })),
      setConfig: vi.fn(async () => ({})),
    },
    setAppState: vi.fn((patch) => Object.assign(appState, patch)),
    mountEditorReplacement: vi.fn(),
    restoreEditor: vi.fn(),
    showStatus: vi.fn(),
    showError: vi.fn(),
    showNotice: vi.fn(),
    track: vi.fn(),
  } as unknown as SlashCommandHost & {
    harness: {
      getConfig: ReturnType<typeof vi.fn>;
      setConfig: ReturnType<typeof vi.fn>;
    };
    mountEditorReplacement: ReturnType<typeof vi.fn>;
    showStatus: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    showNotice: ReturnType<typeof vi.fn>;
  };
  return { host };
}

function mountedPicker(host: { mountEditorReplacement: ReturnType<typeof vi.fn> }): PickerOptions {
  expect(host.mountEditorReplacement).toHaveBeenCalledOnce();
  const component = host.mountEditorReplacement.mock.calls[0]![0];
  expect(component).toBeInstanceOf(TabbedModelSelectorComponent);
  return (component as unknown as { opts: PickerOptions }).opts;
}

describe('handleSecondaryModelCommand', () => {
  it('opens the picker filtered to user models, with the configured default as current', async () => {
    const { host } = makeHost({ secondaryModel: { defaultModel: 'cheap' } });

    await handleSecondaryModelCommand(host, '');

    const opts = mountedPicker(host);
    expect(Object.keys(opts.models)).toEqual(['k2', 'cheap', 'k3', 'primary']);
    expect(opts.currentValue).toBe('cheap');
    expect(opts.title).toContain('secondary model');
    expect(opts.thinkingControl).toBe(false);
  });

  it('persists only default_model when no pool exists (implicit single-entry pool)', async () => {
    const { host } = makeHost();

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'k2' },
    });
    expect(host.showError).not.toHaveBeenCalled();
  });

  it('adds the picked alias to an existing pool with an empty description', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        models: { cheap: 'fast and cheap' },
      },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: 'k2',
        models: { cheap: 'fast and cheap', k2: '' },
      },
    });
  });

  it('keeps existing pool descriptions and other pool entries on save', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        models: { cheap: 'fast and cheap', k2: 'hard tasks' },
      },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: 'k2',
        models: { cheap: 'fast and cheap', k2: 'hard tasks' },
      },
    });
  });

  it('pre-selects a valid alias argument instead of erroring', async () => {
    const { host } = makeHost();

    await handleSecondaryModelCommand(host, 'cheap');

    const opts = mountedPicker(host);
    expect(opts.selectedValue).toBe('cheap');
  });

  it('rejects an unknown alias argument without opening the picker', async () => {
    const { host } = makeHost();

    await handleSecondaryModelCommand(host, 'nope');

    expect(host.showError).toHaveBeenCalledWith('Unknown model alias: nope');
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('accepts primary as an ordinary model alias', async () => {
    const { host } = makeHost();

    await handleSecondaryModelCommand(host, 'primary');

    const opts = mountedPicker(host);
    expect(opts.selectedValue).toBe('primary');
    expect(host.showError).not.toHaveBeenCalled();
  });

  it('opens the picker when primary is the only configured model', async () => {
    const { host } = makeHost();
    host.state.appState.availableModels = { primary: model('primary') };

    await handleSecondaryModelCommand(host, '');

    const opts = mountedPicker(host);
    expect(Object.keys(opts.models)).toEqual(['primary']);
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('shows a notice when no models are configured', async () => {
    const { host } = makeHost();
    host.state.appState.availableModels = {};

    await handleSecondaryModelCommand(host, '');

    expect(host.showNotice).toHaveBeenCalled();
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('reports a persistence failure without a status message', async () => {
    const { host } = makeHost();
    host.harness.setConfig.mockRejectedValueOnce(new Error('disk full'));

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showError).toHaveBeenCalled();
    });
    expect(host.showError.mock.calls[0]![0]).toContain('disk full');
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('resets secondary model to follow primary via /secondary-model follow', async () => {
    const { host } = makeHost({ secondaryModel: { defaultModel: 'cheap' } });

    await handleSecondaryModelCommand(host, 'follow');

    expect(host.harness.setConfig).toHaveBeenCalledWith({ secondaryModel: null });
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith(
      'Subagents now follow the primary model.',
      'success',
    );
  });

  it('enables all_models via /secondary-model all as a patch that keeps the pool, rule, and default', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        rule: 'Cost first.',
        models: { cheap: 'fast' },
      },
    });

    await handleSecondaryModelCommand(host, 'all');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { allModels: true, defaultEffort: null },
    });
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith(
      'Subagents can now choose from all configured models. Run /secondary-model follow to reset.',
      'success',
    );
  });

  it('removes default_effort with a warning when switching to all_models', async () => {
    const { host } = makeHost({
      secondaryModel: { defaultModel: 'cheap', defaultEffort: 'low' },
    });

    await handleSecondaryModelCommand(host, 'all');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { allModels: true, defaultEffort: null },
    });
    expect(host.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('Removed default_effort "low"'),
      'warning',
    );
  });

  it('preserves object pool entries with effort when changing the default model', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        models: {
          cheap: { description: 'fast', effort: 'low' },
          k2: { description: 'strong', effort: 'high' },
        },
      },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: 'k2',
        models: {
          cheap: { description: 'fast', effort: 'low' },
          k2: { description: 'strong', effort: 'high' },
        },
      },
    });
  });

  it('patches only the default model and pool entries, leaving rule and defaultEffort in place', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        defaultEffort: 'high',
        rule: 'Cost first.',
        models: { cheap: 'fast', k2: 'strong' },
      },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: 'k2',
        models: { cheap: 'fast', k2: 'strong' },
      },
    });
  });

  it('patches only the default model when changing a lone default model', async () => {
    const { host } = makeHost({
      secondaryModel: { defaultModel: 'cheap', defaultEffort: 'low' },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'k2' },
    });
  });

  it('patches only the fallback model when picking one in all_models mode', async () => {
    const { host } = makeHost({
      secondaryModel: { allModels: true, rule: 'Cost first.', defaultEffort: 'high' },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'k2' },
    });
  });

  it('clears an unsupported defaultEffort when changing the pool default model', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'k3',
        defaultEffort: 'max',
        rule: 'Cost first.',
        models: { k3: 'strong', cheap: 'fast' },
      },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'cheap' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: 'cheap',
        models: { k3: 'strong', cheap: 'fast' },
        defaultEffort: null,
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Cleared unsupported thinking effort "max"');
  });

  it('clears an unsupported defaultEffort when changing a lone default model', async () => {
    const { host } = makeHost({
      secondaryModel: { defaultModel: 'k3', defaultEffort: 'max' },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'cheap' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'cheap', defaultEffort: null },
    });
  });

  it('clears defaultEffort "off" when switching to an always-thinking model', async () => {
    const { host } = makeHost({
      secondaryModel: { defaultModel: 'cheap', defaultEffort: 'off' },
    });

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k3' });

    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'k3', defaultEffort: null },
    });
  });

  it('keeps defaultEffort when the new model supports it or declares no effort list', async () => {
    const supported = makeHost({
      secondaryModel: { defaultModel: 'k3', defaultEffort: 'high' },
    });
    await handleSecondaryModelCommand(supported.host, '');
    mountedPicker(supported.host).onSelect({ alias: 'cheap' });
    await vi.waitFor(() => {
      expect(supported.host.showStatus).toHaveBeenCalled();
    });
    expect(supported.host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'cheap' },
    });

    const undeclared = makeHost({
      secondaryModel: { defaultModel: 'k3', defaultEffort: 'high' },
    });
    await handleSecondaryModelCommand(undeclared.host, '');
    mountedPicker(undeclared.host).onSelect({ alias: 'k2' });
    await vi.waitFor(() => {
      expect(undeclared.host.showStatus).toHaveBeenCalled();
    });
    expect(undeclared.host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: { defaultModel: 'k2' },
    });
  });
});
