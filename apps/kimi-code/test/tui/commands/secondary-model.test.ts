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
    followMain?: boolean;
    providers?: string[];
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
  const SINGLE_TITLE = ' Select a secondary model (subagents)';

  async function pick(host: ReturnType<typeof makeHost>['host'], alias: string): Promise<void> {
    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias });
    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
  }

  it('opens the picker filtered to user models, with the single configured model as current', async () => {
    const { host } = makeHost({ secondaryModel: { defaultModel: 'cheap' } });

    await handleSecondaryModelCommand(host, '');

    const opts = mountedPicker(host);
    expect(Object.keys(opts.models)).toEqual(['k2', 'cheap', 'k3', 'primary']);
    expect(opts.currentValue).toBe('cheap');
    expect(opts.title).toBe(SINGLE_TITLE);
    expect(opts.thinkingControl).toBe(false);
  });

  it('warns in the picker title that picking replaces several candidates, with no current model', async () => {
    const { host } = makeHost({
      secondaryModel: { followMain: true, models: { cheap: 'fast', k2: 'strong' } },
    });

    await handleSecondaryModelCommand(host, '');

    const opts = mountedPicker(host);
    expect(opts.currentValue).toBe('');
    expect(opts.title).toBe(
      ' Use one model for subagents (replaces 3 candidates and their descriptions)',
    );
  });

  it('persists a single entry in models and clears legacy keys when no pool exists', async () => {
    const { host } = makeHost();

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: '' },
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toBe(
      'Subagents now run only on k2. Run /secondary-model follow to reset.',
    );
    expect(host.showError).not.toHaveBeenCalled();
  });

  it('replaces an existing pool with the picked model and reports the dropped candidates', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        models: { cheap: 'fast and cheap' },
      },
    });

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: '', cheap: null },
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Replaced 1 other candidate.');
  });

  it('keeps the picked model entry with its description and effort while dropping the others', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        models: {
          cheap: { description: 'fast', effort: 'low' },
          k2: { description: 'strong', effort: 'high' },
        },
      },
    });

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: { description: 'strong', effort: 'high' }, cheap: null },
      },
    });
  });

  it('drops follow_main along with the other candidates and leaves rule and a compatible defaultEffort in place', async () => {
    const { host } = makeHost({
      secondaryModel: {
        followMain: true,
        defaultEffort: 'high',
        rule: 'Cost first.',
        models: { cheap: 'fast', k2: 'strong' },
      },
    });

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: 'strong', cheap: null },
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Replaced 2 other candidates.');
  });

  it('counts provider-expanded candidates in the picker title and clears providers on replace', async () => {
    const { host } = makeHost({
      secondaryModel: {
        followMain: true,
        providers: ['test'],
      },
    });

    await handleSecondaryModelCommand(host, '');
    expect(mountedPicker(host).title).toBe(
      ' Use one model for subagents (replaces 5 candidates and their descriptions)',
    );

    mountedPicker(host).onSelect({ alias: 'k2' });
    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: '' },
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Replaced 4 other candidates.');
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

  it('rejects /secondary-model all when no model alias is named all', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultModel: 'cheap',
        rule: 'Cost first.',
        models: { cheap: 'fast' },
      },
    });

    await handleSecondaryModelCommand(host, 'all');

    expect(host.showError).toHaveBeenCalledWith('Unknown model alias: all');
    expect(host.harness.setConfig).not.toHaveBeenCalled();
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('clears an unsupported defaultEffort when replacing a pool', async () => {
    const { host } = makeHost({
      secondaryModel: {
        defaultEffort: 'max',
        rule: 'Cost first.',
        models: { k3: 'strong', cheap: 'fast' },
      },
    });

    await pick(host, 'cheap');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { cheap: 'fast', k3: null },
        defaultEffort: null,
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Cleared unsupported thinking effort "max"');
  });

  it('clears an unsupported defaultEffort when changing a single model', async () => {
    const { host } = makeHost({
      secondaryModel: { models: { k3: '' }, defaultEffort: 'max' },
    });

    await pick(host, 'cheap');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { cheap: '', k3: null },
        defaultEffort: null,
      },
    });
  });

  it('clears defaultEffort "off" when switching to an always-thinking model', async () => {
    const { host } = makeHost({
      secondaryModel: { defaultModel: 'cheap', defaultEffort: 'off' },
    });

    await pick(host, 'k3');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k3: '' },
        defaultEffort: null,
      },
    });
  });

  it('keeps defaultEffort when the new model supports it or declares no effort list', async () => {
    const supported = makeHost({
      secondaryModel: { defaultModel: 'k3', defaultEffort: 'high' },
    });
    await pick(supported.host, 'cheap');
    expect(supported.host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { cheap: '' },
      },
    });

    const undeclared = makeHost({
      secondaryModel: { defaultModel: 'k3', defaultEffort: 'high' },
    });
    await pick(undeclared.host, 'k2');
    expect(undeclared.host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        defaultModel: null,
        model: null,
        followMain: null,
        providers: null,
        models: { k2: '' },
      },
    });
  });
});
