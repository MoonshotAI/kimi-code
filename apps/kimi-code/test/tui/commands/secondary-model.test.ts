import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import { SECONDARY_MODEL_CLIENT_CONFIG_NAME } from '@moonshot-ai/kimi-code-product/client-configs/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands';
import { handleSecondaryModelCommand } from '#/tui/commands/config';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { clientConfigs } from '#/utils/client-configs';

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
    models?: Record<string, string | { description?: string; effort?: string }>;
    followMain?: boolean;
    providers?: string[];
    rule?: string;
  };
}) {
  const appState = {
    availableModels: {
      k2: model('k2', { capabilities: ['thinking'] }),
      cheap: model('cheap', { capabilities: ['thinking'], supportEfforts: ['low', 'high'] }),
      primary: model('primary'),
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
    track: ReturnType<typeof vi.fn>;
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
  afterEach(() => {
    clientConfigs.reset(SECONDARY_MODEL_CLIENT_CONFIG_NAME);
    vi.unstubAllGlobals();
  });

  async function pick(host: ReturnType<typeof makeHost>['host'], alias: string): Promise<void> {
    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias });
    await vi.waitFor(() => {
      expect(host.showStatus).toHaveBeenCalled();
    });
  }

  it('opens the picker with a lone configured model as current, or warns when replacing a pool', async () => {
    const single = makeHost({ secondaryModel: { models: { cheap: '' } } });
    await handleSecondaryModelCommand(single.host, '');
    expect(Object.keys(mountedPicker(single.host).models)).toEqual(['k2', 'cheap', 'primary']);
    expect(mountedPicker(single.host)).toMatchObject({
      currentValue: 'cheap',
      title: ' Select a secondary model (subagents)',
      thinkingControl: false,
    });

    const pooled = makeHost({
      secondaryModel: { followMain: true, providers: ['test'], models: { cheap: 'fast' } },
    });
    await handleSecondaryModelCommand(pooled.host, '');
    expect(mountedPicker(pooled.host)).toMatchObject({
      currentValue: '',
      title: ' Select a subagent model (replaces current pool)',
    });
  });

  it('labels the picker with the cloud default when no local pool is set, and notes turning it off on follow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            name: SECONDARY_MODEL_CLIENT_CONFIG_NAME,
            config: { version: 1, models: { cheap: 'fast' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const { host } = makeHost();
    (host.harness as unknown as { auth: unknown }).auth = {
      getCachedAccessToken: vi.fn(async () => 'token'),
    };

    await handleSecondaryModelCommand(host, '');
    expect(mountedPicker(host)).toMatchObject({
      currentValue: '',
      title: ' Select a secondary model (cloud default: cheap)',
    });

    await handleSecondaryModelCommand(host, 'follow');
    expect(host.showStatus).toHaveBeenLastCalledWith(
      'Subagents now follow the primary model (cloud default turned off).',
      'success',
    );
  });

  it('skips the cloud default lookup when no access token is cached', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { host } = makeHost();
    (host.harness as unknown as { auth: unknown }).auth = {
      getCachedAccessToken: vi.fn(async () => undefined),
    };

    await handleSecondaryModelCommand(host, '');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mountedPicker(host)).toMatchObject({
      title: ' Select a secondary model (subagents)',
    });
  });

  it('persists a single entry in models when no pool exists', async () => {
    const { host } = makeHost();

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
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

  it('replaces an existing pool with the picked model, keeping its entry and rule while clearing other keys', async () => {
    const { host } = makeHost({
      secondaryModel: {
        followMain: true,
        providers: ['test'],
        rule: 'Cost first.',
        models: {
          cheap: 'fast',
          k2: { description: 'strong', effort: 'high' },
        },
      },
    });

    await pick(host, 'k2');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      secondaryModel: {
        followMain: null,
        providers: null,
        models: { k2: { description: 'strong', effort: 'high' }, cheap: null },
      },
    });
    expect(host.showStatus.mock.calls[0]![0]).toContain('Replaced the previous candidate pool.');
  });

  it.each([
    ['a lone models entry', { models: { cheap: 'fast' } }, false],
    ['follow_main with a models entry', { followMain: true, models: { cheap: '' } }, true],
    ['two models entries', { models: { cheap: '', primary: '' } }, true],
  ])('agrees between the picker title and the saved note for %s', async (_name, secondaryModel, isPool) => {
    const { host } = makeHost({ secondaryModel });

    await pick(host, 'k2');

    expect(mountedPicker(host).title).toBe(
      isPool
        ? ' Select a subagent model (replaces current pool)'
        : ' Select a secondary model (subagents)',
    );
    expect(host.showStatus.mock.calls[0]![0].includes('Replaced the previous candidate pool.')).toBe(
      isPool,
    );
  });

  it('pre-selects a valid alias argument and rejects unknown aliases including "all"', async () => {
    const { host } = makeHost();
    await handleSecondaryModelCommand(host, 'primary');
    expect(mountedPicker(host).selectedValue).toBe('primary');

    for (const bad of ['nope', 'all']) {
      const rejected = makeHost();
      await handleSecondaryModelCommand(rejected.host, bad);
      expect(rejected.host.showError).toHaveBeenCalledWith(`Unknown model alias: ${bad}`);
      expect(rejected.host.mountEditorReplacement).not.toHaveBeenCalled();
      expect(rejected.host.harness.setConfig).not.toHaveBeenCalled();
    }
  });

  it('opens the picker when primary is the only configured model, or shows a notice when none exist', async () => {
    const onlyPrimary = makeHost();
    onlyPrimary.host.state.appState.availableModels = { primary: model('primary') };
    await handleSecondaryModelCommand(onlyPrimary.host, '');
    expect(Object.keys(mountedPicker(onlyPrimary.host).models)).toEqual(['primary']);

    const empty = makeHost();
    empty.host.state.appState.availableModels = {};
    await handleSecondaryModelCommand(empty.host, '');
    expect(empty.host.showNotice).toHaveBeenCalled();
    expect(empty.host.mountEditorReplacement).not.toHaveBeenCalled();
  });

  it('reports a persistence failure without a status message', async () => {
    const { host } = makeHost();
    host.harness.setConfig.mockRejectedValueOnce(new Error('disk full'));

    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'k2' });

    await vi.waitFor(() => {
      expect(host.showError.mock.calls[0]?.[0]).toContain('disk full');
    });
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('says why the reset failed instead of claiming that subagents follow the primary model', async () => {
    const { host } = makeHost({ secondaryModel: { models: { cheap: '' } } });
    host.harness.setConfig.mockRejectedValueOnce(new Error('disk full'));

    await handleSecondaryModelCommand(host, 'follow');

    expect(host.showError).toHaveBeenCalledExactlyOnceWith('Failed to reset secondary model: disk full');
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('resets secondary model to follow primary via /secondary-model follow', async () => {
    const { host } = makeHost({ secondaryModel: { models: { cheap: '' } } });

    await handleSecondaryModelCommand(host, 'follow');

    expect(host.harness.setConfig).toHaveBeenCalledWith({ secondaryModel: null });
    expect(host.mountEditorReplacement).not.toHaveBeenCalled();
    expect(host.showStatus).toHaveBeenCalledWith(
      'Subagents now follow the primary model.',
      'success',
    );
    expect(host.track).toHaveBeenCalledWith('secondary_model_config_saved', {
      follow_main: true,
      models: '',
      providers: '',
      candidate_count: 0,
      described_model_count: 0,
      has_rule: false,
      mode: 'follow',
      outcome: 'ok',
    });
  });

  it('tracks secondary_model_config_saved on single-model save and failure without leaking text', async () => {
    const { host } = makeHost({
      secondaryModel: {
        followMain: true,
        models: { k2: 'private model note' },
        rule: 'private rule text',
      },
    });
    await pick(host, 'k2');
    expect(host.track).toHaveBeenCalledWith('secondary_model_config_saved', {
      follow_main: false,
      models: 'k2',
      providers: '',
      candidate_count: 1,
      described_model_count: 1,
      has_rule: true,
      mode: 'single',
      outcome: 'ok',
    });
    expect(JSON.stringify(host.track.mock.calls)).not.toContain('private');

    host.track.mockClear();
    host.mountEditorReplacement.mockClear();
    host.harness.setConfig.mockRejectedValueOnce(new Error('disk full'));
    await handleSecondaryModelCommand(host, '');
    mountedPicker(host).onSelect({ alias: 'cheap' });
    await vi.waitFor(() => {
      expect(host.showError).toHaveBeenCalled();
    });
    expect(host.track).toHaveBeenCalledWith('secondary_model_config_saved', {
      follow_main: false,
      models: 'cheap',
      providers: '',
      candidate_count: 1,
      described_model_count: 0,
      has_rule: true,
      mode: 'single',
      outcome: 'error',
    });
  });
});
