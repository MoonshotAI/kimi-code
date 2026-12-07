import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  type ModelAlias,
  type RefreshProviderModelsResponse,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands';
import { handleProviderCommand, setDefaultModel } from '#/tui/commands/provider';
import { promptApiKey } from '#/tui/commands/prompts';
import { reconcileReplacedProviderSecondaryModel } from '#/utils/secondary-model-reconcile';

function makeHost(
  options: {
    refreshReachedLiveSession?: boolean;
    activateReachedLiveSession?: boolean;
  } = {},
) {
  const appState = {
    availableModels: {
      opus: {
        provider: 'compatible',
        model: 'claude-opus-4-7',
        maxContextSize: 200_000,
      } as unknown as ModelAlias,
    },
    availableProviders: {
      compatible: { type: 'anthropic' },
    },
  };
  const host = {
    state: { appState },
    waitForSessionAssembly: vi.fn(async () => {}),
    harness: {
      setConfig: vi.fn(async () => ({})),
    },
    authFlow: {
      refreshConfigAfterLogin: vi.fn(async () => options.refreshReachedLiveSession === true),
      activateModelAfterLogin: vi.fn(async () => options.activateReachedLiveSession === true),
    },
    track: vi.fn(),
    showStatus: vi.fn(),
  } as unknown as SlashCommandHost & {
    harness: { setConfig: ReturnType<typeof vi.fn> };
    authFlow: {
      refreshConfigAfterLogin: ReturnType<typeof vi.fn>;
      activateModelAfterLogin: ReturnType<typeof vi.fn>;
    };
    waitForSessionAssembly: ReturnType<typeof vi.fn>;
    track: ReturnType<typeof vi.fn>;
  };
  return { host };
}

describe('promptApiKey', () => {
  it('releases auth blocked when the API key prompt is replaced', async () => {
    let replace: (() => void) | undefined;
    const release = vi.fn();
    const host = {
      beginAuthBlock: vi.fn(() => release),
      mountEditorReplacement: vi.fn(
        (
          _dialog: unknown,
          _onDisplaced: unknown,
          onReplaced: (() => void) | undefined,
        ) => {
          replace = onReplaced;
        },
      ),
      restoreEditor: vi.fn(),
    } as unknown as SlashCommandHost;

    const prompt = promptApiKey(host, 'Example provider');
    expect(replace).toBeDefined();
    replace!();

    await expect(prompt).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('holds auth blocked until the prompt resolves', async () => {
    const release = vi.fn();
    const host = {
      beginAuthBlock: vi.fn(() => release),
      mountEditorReplacement: vi.fn((dialog: { handleInput(data: string): void }) => {
        dialog.handleInput('YOUR_API_KEY');
        dialog.handleInput('\r');
      }),
      restoreEditor: vi.fn(),
    } as unknown as SlashCommandHost;

    const prompt = promptApiKey(host, 'Example provider');
    expect(host.beginAuthBlock).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    await expect(prompt).resolves.toBe('YOUR_API_KEY');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('setDefaultModel', () => {
  it('applies an above-default pick to the runtime when the gate keeps it session-only', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true },
    });
    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('opus', 'xhigh');
    expect(
      host.authFlow.activateModelAfterLogin.mock.invocationCallOrder[0]!,
    ).toBeGreaterThan(host.authFlow.refreshConfigAfterLogin.mock.invocationCallOrder[0]!);
    expect(host.track).toHaveBeenCalledWith('model_switch', { model: 'opus' });
  });

  it('does not re-apply the effort when the pick persists', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'high');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true, effort: 'high' },
    });
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
  });

  it('does not re-apply a boolean on pick', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'on');

    expect(host.harness.setConfig).toHaveBeenCalledWith({
      defaultModel: 'opus',
      thinking: { enabled: true },
    });
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
  });

  it('leaves model_switch to the engine when activation changed the bound alias', async () => {
    const { host } = makeHost({ refreshReachedLiveSession: true });

    await setDefaultModel(host, 'opus', 'high');

    expect(host.track).not.toHaveBeenCalled();
  });

  it('leaves model_switch to the engine when a lazy session came live mid-flow and rebounded', async () => {
    const { host } = makeHost({ activateReachedLiveSession: true });

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('opus', 'xhigh');
    expect(host.track).not.toHaveBeenCalled();
  });

  it('emits model_switch when a v1-created session only rebinds the same alias', async () => {
    const { host } = makeHost({
      refreshReachedLiveSession: false,
      activateReachedLiveSession: false,
    });

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.authFlow.activateModelAfterLogin).toHaveBeenCalledWith('opus', 'xhigh');
    expect(host.track).toHaveBeenCalledWith('model_switch', { model: 'opus' });
  });

  it('waits for an in-flight lazy creation before activating (v2)', async () => {
    const { host } = makeHost();

    await setDefaultModel(host, 'opus', 'high');

    expect(host.waitForSessionAssembly).toHaveBeenCalled();
    expect(
      host.waitForSessionAssembly.mock.invocationCallOrder[0]!,
    ).toBeLessThan(host.harness.setConfig.mock.invocationCallOrder[0]!);
  });

  it('skips the follow-up activation and forwards the picked effort when the gate owns the switch', async () => {
    const { host } = makeHost();
    host.authFlow.refreshConfigAfterLogin = vi.fn(async () => 'gated' as const);

    await setDefaultModel(host, 'opus', 'xhigh');

    expect(host.authFlow.refreshConfigAfterLogin).toHaveBeenCalledWith('xhigh');
    expect(host.authFlow.activateModelAfterLogin).not.toHaveBeenCalled();
    expect(host.track).not.toHaveBeenCalled();
  });
});

function makeRefreshHost(result: RefreshProviderModelsResponse | Error) {
  const spinner = { stop: vi.fn() };
  const host = {
    showProgressSpinner: vi.fn(() => spinner),
    showStatus: vi.fn(),
    showError: vi.fn(),
    authFlow: {
      refreshProviderModels: vi.fn(async () => {
        if (result instanceof Error) throw result;
        return result;
      }),
    },
    modelMigration: { retire: vi.fn(async () => {}) },
  } as unknown as SlashCommandHost & {
    showProgressSpinner: ReturnType<typeof vi.fn>;
    showStatus: ReturnType<typeof vi.fn>;
    showError: ReturnType<typeof vi.fn>;
    authFlow: { refreshProviderModels: ReturnType<typeof vi.fn> };
    modelMigration: { retire: ReturnType<typeof vi.fn> };
  };
  return { host, spinner };
}

describe('handleProviderCommand refresh', () => {
  it('refreshes every provider and reports added, removed, and failed', async () => {
    const retired = { from: 'kimi/old', to: 'kimi/new', from_display_name: 'Old Model' };
    const { host, spinner } = makeRefreshHost({
      changed: [{ provider_id: 'kimi', provider_name: 'Kimi Code', added: 2, removed: 1 }],
      unchanged: ['other'],
      failed: [{ provider: 'broken', reason: 'HTTP 500' }],
      retired_default: retired,
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.authFlow.refreshProviderModels).toHaveBeenCalledWith(undefined);
    expect(spinner.stop).toHaveBeenCalledWith({ ok: true, label: 'Refresh finished.' });
    expect(host.showStatus).toHaveBeenCalledWith('Kimi Code: +2 / -1 models.', 'warning');
    expect(host.showStatus).toHaveBeenCalledWith(
      'Skipped refreshing broken: HTTP 500',
      'warning',
    );
    expect(host.modelMigration.retire).toHaveBeenCalledWith(retired);
  });

  it('scopes the refresh to one provider when a providerId is given', async () => {
    const { host } = makeRefreshHost({ changed: [], unchanged: ['custom'], failed: [] });

    await handleProviderCommand(host, 'refresh custom');

    expect(host.authFlow.refreshProviderModels).toHaveBeenCalledWith({
      providerId: 'custom',
    });
  });

  it('reports a plain status when nothing was removed', async () => {
    const { host } = makeRefreshHost({
      changed: [{ provider_id: 'kimi', provider_name: 'Kimi Code', added: 1, removed: 0 }],
      unchanged: [],
      failed: [],
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith('Kimi Code: +1 model.', undefined);
    expect(host.modelMigration.retire).not.toHaveBeenCalled();
  });

  it('reports when every provider is already up to date', async () => {
    const { host } = makeRefreshHost({ changed: [], unchanged: ['a', 'b'], failed: [] });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith(
      'No model changes (2 providers up to date).',
    );
  });

  it('surfaces a thrown refresh without routing a retirement', async () => {
    const { host, spinner } = makeRefreshHost(new Error('provider missing does not exist'));

    await handleProviderCommand(host, 'refresh missing');

    expect(spinner.stop).toHaveBeenCalledWith({ ok: false, label: 'Refresh failed.' });
    expect(host.showError).toHaveBeenCalledWith(
      'Failed to refresh models: provider missing does not exist',
    );
    expect(host.modelMigration.retire).not.toHaveBeenCalled();
  });

  it('rejects unknown subcommands with a usage line instead of refreshing', async () => {
    const { host, spinner } = makeRefreshHost({ changed: [], unchanged: [], failed: [] });

    await handleProviderCommand(host, 'refres');

    expect(host.showError).toHaveBeenCalledWith('Usage: /provider [refresh [providerId]]');
    expect(host.showProgressSpinner).not.toHaveBeenCalled();
    expect(host.authFlow.refreshProviderModels).not.toHaveBeenCalled();
    expect(spinner.stop).not.toHaveBeenCalled();
  });

  it('reports metadata-only updates without the model counters', async () => {
    const { host } = makeRefreshHost({
      changed: [{ provider_id: 'custom', provider_name: 'Custom Registry', added: 0, removed: 0 }],
      unchanged: [],
      failed: [],
    });

    await handleProviderCommand(host, 'refresh');

    expect(host.showStatus).toHaveBeenCalledWith('Custom Registry: model metadata updated.');
  });

  it('rejects surplus arguments after the provider id instead of refreshing', async () => {
    const { host, spinner } = makeRefreshHost({ changed: [], unchanged: [], failed: [] });

    await handleProviderCommand(host, 'refresh custom unexpected');

    expect(host.showError).toHaveBeenCalledWith('Usage: /provider [refresh [providerId]]');
    expect(host.authFlow.refreshProviderModels).not.toHaveBeenCalled();
    expect(spinner.stop).not.toHaveBeenCalled();
  });

  it('handles managed OAuth business membership revocation with the formatted CLI error', async () => {
    const { host } = makeRefreshHost({
      changed: [],
      unchanged: [],
      failed: [{ provider: 'managed:kimi-code', reason: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE }],
    });
    let resolveLogout!: () => void;
    const handleBusinessMembershipRevoked = vi.fn();
    const waitForRevocationLogout = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLogout = resolve;
        }),
    );
    (
      host.authFlow as unknown as {
        handleBusinessMembershipRevoked: ReturnType<typeof vi.fn>;
        waitForRevocationLogout: ReturnType<typeof vi.fn>;
      }
    ).handleBusinessMembershipRevoked = handleBusinessMembershipRevoked;
    (
      host.authFlow as unknown as {
        waitForRevocationLogout: ReturnType<typeof vi.fn>;
      }
    ).waitForRevocationLogout = waitForRevocationLogout;
    (host as unknown as { state: unknown }).state = {
      appState: {
        managedWorkspace: {
          hasBusinessWorkspace: true,
          workspaceName: 'Acme Corp',
          statusWorkspaceLine: 'Alice · Acme Corp',
        },
      },
    };

    let settled = false;
    const command = handleProviderCommand(host, 'refresh').then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(waitForRevocationLogout).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(settled).toBe(false);
    resolveLogout();
    await command;

    expect(settled).toBe(true);
    expect(handleBusinessMembershipRevoked).toHaveBeenCalledWith('Acme Corp');
    expect(host.showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
    expect(host.showStatus).not.toHaveBeenCalledWith(
      expect.stringContaining(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE),
      expect.anything(),
    );
  });
});

describe('reconcileReplacedProviderSecondaryModel', () => {
  it('restores surviving secondary_model entries wiped by removeProvider while dropping retired aliases', () => {
    const previous = {
      providers: { acme: { type: 'openai' }, other: { type: 'openai' } },
      models: {
        'acme/keep': { provider: 'acme', model: 'keep' },
        'acme/retired': { provider: 'acme', model: 'retired' },
        'other/stay': { provider: 'other', model: 'stay' },
      },
    };
    const next = {
      providers: { acme: { type: 'openai' }, other: { type: 'openai' } },
      models: {
        'acme/keep': { provider: 'acme', model: 'keep' },
        'acme/added': { provider: 'acme', model: 'added' },
        'other/stay': { provider: 'other', model: 'stay' },
      },
    };

    expect(
      reconcileReplacedProviderSecondaryModel({
        previousSecondaryModel: {
          followMain: true,
          providers: ['acme'],
          rule: 'Prefer acme/keep',
          models: {
            'acme/keep': { description: 'fast', effort: 'low' },
            'acme/retired': 'gone',
            'other/stay': 'other',
          },
        },
        afterRemoveSecondaryModel: {
          followMain: true,
          rule: 'Prefer acme/keep',
          models: {
            'other/stay': 'other',
          },
        },
        previous,
        next,
      }),
    ).toEqual({
      followMain: true,
      providers: ['acme'],
      rule: 'Prefer acme/keep',
      models: {
        'acme/keep': { description: 'fast', effort: 'low' },
        'other/stay': 'other',
      },
    });
  });

  it('omits the patch when secondary_model was unconfigured or already cleared after every candidate retired', () => {
    const previous = {
      providers: { acme: { type: 'openai' } },
      models: { 'acme/retired': { provider: 'acme', model: 'retired' } },
    };
    const next = {
      providers: { acme: { type: 'openai' } },
      models: { 'acme/new': { provider: 'acme', model: 'new' } },
    };

    expect(
      reconcileReplacedProviderSecondaryModel({
        previousSecondaryModel: undefined,
        afterRemoveSecondaryModel: undefined,
        previous,
        next,
      }),
    ).toBeUndefined();

    expect(
      reconcileReplacedProviderSecondaryModel({
        previousSecondaryModel: { models: { 'acme/retired': 'gone' } },
        afterRemoveSecondaryModel: undefined,
        previous,
        next,
      }),
    ).toBeUndefined();

    expect(
      reconcileReplacedProviderSecondaryModel({
        previousSecondaryModel: { models: { 'acme/retired': 'gone' } },
        afterRemoveSecondaryModel: { models: { 'acme/retired': 'gone' } },
        previous,
        next,
      }),
    ).toBeNull();
  });
});
