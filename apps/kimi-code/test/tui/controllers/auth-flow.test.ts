import { ManagedAuthFlow } from '@moonshot-ai/agent-core-v2/features/auth/managedAuthFlow';
import { createKimiServices } from '@moonshot-ai/testkit/services';
import { KimiOAuthToolkit, type TokenInfo, type TokenStorage } from '@moonshot-ai/kimi-code-account';
import {
  applyManagedKimiCodeConfig,
  applyManagedKimiCodeLogoutConfig,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';
import type { ManagedAccountProfileResult } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi, beforeEach, afterEach, onTestFinished } from 'vitest';

import {
  AuthFlowController,
  type AuthFlowHost,
} from '#/tui/controllers/auth-flow';
import { setLocale } from '#/tui/i18n';
import type { ManagedWorkspaceSummary } from '#/tui/types';
import {
  refreshModelSwitchConfirmConfig,
  resetModelSwitchConfirmConfigCache,
} from '#/utils/model-switch-confirm-config';

function makeHost(
  options: {
    withSession?: boolean;
    defaultModel?: string;
    boundModel?: string;
  } = {},
) {
  const appState: {
    workDir: string;
    additionalDirs: string[];
    planMode: boolean;
    model: string;
    thinkingEffort: string;
    managedWorkspace?: ManagedWorkspaceSummary | null;
  } = {
    workDir: '/tmp/work',
    additionalDirs: [] as string[],
    planMode: false,
    model: 'old-model',
    thinkingEffort: 'off',
  };
  const session =
    options.withSession === true
      ? {
          id: 'ses-live',
          getStatus: vi.fn(async () => ({ model: options.boundModel ?? 'old-model' })),
          setModel: vi.fn(async () => ({ model: 'k2', providerName: 'managed' })),
          setThinking: vi.fn(async () => {}),
        }
      : undefined;
  const host = {
    state: { appState },
    session,
    harness: {
      createSession: vi.fn(async () => ({ id: 'ses-new', summary: { title: null } })),
      getConfig: vi.fn(async () => ({
        defaultModel: options.defaultModel,
        models: { k2: { provider: 'managed:kimi-code', model: 'kimi-k2', maxContextSize: 200_000 } },
        providers: {},
      })),
      track: vi.fn(),
      auth: { getCachedAccessToken: vi.fn(async () => 'test-token') },
    },
    options: { startup: {} },
    setAppState: vi.fn((patch: Record<string, unknown>) => Object.assign(appState, patch)),
    setStartupReady: vi.fn(),
    resetSessionRuntime: vi.fn(),
    setAuthRequired: vi.fn(),
    setSession: vi.fn(async (next: unknown) => {
      (host as { session: unknown }).session = next;
    }),
    syncRuntimeState: vi.fn(async () => {}),
    appendStartupNotice: vi.fn(),
    hydrateLazyConfigDefaults: vi.fn(async () => {}),
    waitForSessionAssembly: vi.fn(async () => {}),
    sessionEventHandler: { startSubscription: vi.fn() },
    fetchSessions: vi.fn(async () => {}),
    updateTerminalTitle: vi.fn(),
    refreshSkillCommands: vi.fn(async () => {}),
    refreshPluginCommands: vi.fn(async () => {}),
  } as unknown as AuthFlowHost & {
    session: unknown;
    harness: {
      createSession: ReturnType<typeof vi.fn>;
      getConfig: ReturnType<typeof vi.fn>;
      track: ReturnType<typeof vi.fn>;
      auth: Record<string, ReturnType<typeof vi.fn>>;
    };
    setAppState: ReturnType<typeof vi.fn>;
  };
  return { host, appState, session };
}

beforeEach(() => {
  resetModelSwitchConfirmConfigCache();
  const services = createKimiServices();
  services.clientConfig('model_switch_confirm', { enable: false, rules: [] });
  vi.stubGlobal('fetch', services.fetch);
});

afterEach(() => {
  resetModelSwitchConfirmConfigCache();
  setLocale('en');
});

describe('login-required startup', () => {
  it('marks the application as blocked until authentication is resolved', () => {
    const { host } = makeHost();
    const authFlow = new AuthFlowController(host);

    authFlow.enterLoginRequiredStartupState();

    expect(host.setAuthRequired).toHaveBeenCalledWith(true);
  });
});

describe('activateModelAfterLogin', () => {
  it('clears auth required after a model is activated', async () => {
    const { host } = makeHost();
    const authFlow = new AuthFlowController(host);

    await authFlow.activateModelAfterLogin('k2', 'high');

    expect(host.setAuthRequired).toHaveBeenCalledWith(false);
  });

  it('reports an engine-tracked switch when the pick changes the bound alias', async () => {
    const { host, session } = makeHost({ withSession: true });
    const authFlow = new AuthFlowController(host);

    const engineTrackedSwitch = await authFlow.activateModelAfterLogin('k2', 'high');

    expect(engineTrackedSwitch).toBe(true);
    expect(session!.setModel).toHaveBeenCalledWith('k2');
    expect(session!.setThinking).toHaveBeenCalledWith('high');
  });

  it('reports no engine switch when the live session already binds the alias', async () => {
    const { host, session } = makeHost({ withSession: true, boundModel: 'k2' });
    const authFlow = new AuthFlowController(host);

    const engineTrackedSwitch = await authFlow.activateModelAfterLogin('k2', 'high');

    expect(engineTrackedSwitch).toBe(false);
    expect(session!.setModel).toHaveBeenCalledWith('k2');
    expect(session!.setThinking).toHaveBeenCalledWith('high');
  });

  it('only patches app state and reports no engine switch on the session-less v2 path', async () => {
    const { host, appState } = makeHost();
    const authFlow = new AuthFlowController(host);

    const engineTrackedSwitch = await authFlow.activateModelAfterLogin('k2', 'high');

    expect(engineTrackedSwitch).toBe(false);
    expect(host.harness.createSession).not.toHaveBeenCalled();
    expect(appState.model).toBe('k2');
    expect(appState).toMatchObject({ lazySessionThinking: 'high' });
  });
});

describe('refreshConfigAfterLogin', () => {
  it('reports false without activating when no default model is configured', async () => {
    const { host } = makeHost({ withSession: true });
    const authFlow = new AuthFlowController(host);

    const engineTrackedSwitch = await authFlow.refreshConfigAfterLogin();

    expect(engineTrackedSwitch).toBe(false);
  });

  it('propagates the activation result for the persisted default model', async () => {
    const live = makeHost({ withSession: true, defaultModel: 'k2' });
    const reachedLive = await new AuthFlowController(live.host).refreshConfigAfterLogin();
    expect(reachedLive).toBe(true);
    expect(live.session!.setModel).toHaveBeenCalledWith('k2');

    const lazy = makeHost({ defaultModel: 'k2' });
    const reachedLazy = await new AuthFlowController(lazy.host).refreshConfigAfterLogin();
    expect(reachedLazy).toBe(false);
    expect(lazy.host.harness.createSession).not.toHaveBeenCalled();
  });
});

describe('refreshConfigAfterLogin with a matching cloud rule', () => {
  async function makeGateHost(
    options: { withSession?: boolean; sessionType?: 'old' | 'new' | 'all' } = {},
  ) {
    const withSession = options.withSession ?? true;
    const sessionType = options.sessionType ?? 'old';
    const { host, session, appState } = makeHost({ withSession, defaultModel: 'k2' });
    (appState as Record<string, unknown>)['streamingPhase'] = 'idle';
    host.harness.getConfig = vi.fn(async () => ({
      defaultModel: 'k2',
      models: {
        'old-model': { provider: 'managed:kimi-code', model: 'upstream-old', maxContextSize: 200_000 },
        k2: {
          provider: 'managed:kimi-code',
          model: 'upstream-new',
          maxContextSize: 200_000,
          capabilities: ['thinking'],
          supportEfforts: ['low', 'high'],
          defaultEffort: 'high',
        },
      },
      providers: {},
    }));
    (host as unknown as { state: Record<string, unknown> }).state['transcriptEntries'] = withSession
      ? [{ kind: 'user', bullet: 'hi' }]
      : [];
    const mountEditorReplacement = vi.fn();
    (host as unknown as Record<string, unknown>)['mountEditorReplacement'] = mountEditorReplacement;
    (host as unknown as Record<string, unknown>)['restoreEditor'] = vi.fn();
    (host as unknown as Record<string, unknown>)['showStatus'] = vi.fn();
    (host as unknown as Record<string, unknown>)['showError'] = vi.fn();
    (host as unknown as Record<string, unknown>)['showNotice'] = vi.fn();
    (host as unknown as Record<string, unknown>)['track'] = vi.fn();
    (host as unknown as Record<string, unknown>)['authFlow'] = new AuthFlowController(host);
    const services = createKimiServices();
    services.clientConfig('model_switch_confirm', { enable: false, rules: [] });
    await refreshModelSwitchConfirmConfig({ fetchImpl: services.fetch });
    services.verify();
    services.clientConfig('model_switch_confirm', {
      enable: true,
      rules: [{ from: 'upstream-old', to: 'upstream-new', session_type: sessionType }],
    });
    vi.stubGlobal('fetch', services.fetch);
    onTestFinished(() => services.verify());
    return { host, session, appState, mountEditorReplacement };
  }

  it('gates the activation through the confirmation dialog and skips setModel', async () => {
    const { host, session, mountEditorReplacement } = await makeGateHost();

    const result = await new AuthFlowController(host).refreshConfigAfterLogin();

    expect(result).toBe('gated');
    expect(session!.setModel).not.toHaveBeenCalled();
    expect(mountEditorReplacement).toHaveBeenCalledTimes(1);
  });

  it('gates an alias introduced by this login that the stale catalog lacks', async () => {
    const { host, session, appState, mountEditorReplacement } = await makeGateHost();
    (appState as Record<string, unknown>)['availableModels'] = {
      'old-model': { model: 'upstream-old', displayName: 'Old' },
    };

    const result = await new AuthFlowController(host).refreshConfigAfterLogin();

    expect(result).toBe('gated');
    expect(session!.setModel).not.toHaveBeenCalled();
    expect(mountEditorReplacement).toHaveBeenCalledTimes(1);
  });

  it('hydrates non-model defaults and uses the target effort after a session-less confirmation', async () => {
    const { host, appState, mountEditorReplacement } = await makeGateHost({
      withSession: false,
      sessionType: 'new',
    });

    const result = await new AuthFlowController(host).refreshConfigAfterLogin();

    expect(result).toBe('gated');
    expect(host.hydrateLazyConfigDefaults).toHaveBeenCalledWith(false);
    expect(appState.model).toBe('old-model');
    const dialog = mountEditorReplacement.mock.calls[0]?.[0] as unknown as {
      opts: { onSelect: (action: string) => void };
    };
    dialog.opts.onSelect('continue');
    await vi.waitFor(() => {
      expect(appState).toMatchObject({ model: 'k2', thinkingEffort: 'high', lazySessionThinking: 'high' });
    });
  });

  it('forwards the caller picked effort to the gated dialog', async () => {
    const { host, session, mountEditorReplacement } = await makeGateHost();

    const result = await new AuthFlowController(host).refreshConfigAfterLogin('max');

    expect(result).toBe('gated');
    const dialog = mountEditorReplacement.mock.calls[0]?.[0] as unknown as {
      opts: { onSelect: (action: string) => void };
    };
    dialog.opts.onSelect('continue');
    await vi.waitFor(() => expect(session!.setThinking).toHaveBeenCalledWith('max'));
  });
});

describe('noteManagedLoginRejected', () => {
  function withStatus(host: ReturnType<typeof makeHost>['host'], status: unknown): void {
    (host.harness.auth as Record<string, unknown>)['status'] = vi.fn(async () => status);
  }

  it('reports a rejected Kimi login and marks the session as needing sign-in', async () => {
    const { host } = makeHost();
    withStatus(host, {
      providers: [{ providerName: 'managed:kimi-code', hasToken: false, revoked: true }],
    });

    await expect(new AuthFlowController(host).noteManagedLoginRejected()).resolves.toBe(true);

    expect(host.setAuthRequired).toHaveBeenCalledWith(true);
  });

  it('leaves the session usable when the active model does not use the Kimi login', async () => {
    const { host, appState } = makeHost();
    appState.model = 'custom-gpt';
    (appState as Record<string, unknown>)['availableModels'] = {
      'custom-gpt': { provider: 'custom-openai', model: 'gpt-4o', maxContextSize: 128_000 },
    };
    withStatus(host, {
      providers: [{ providerName: 'managed:kimi-code', hasToken: false, revoked: true }],
    });

    await expect(new AuthFlowController(host).noteManagedLoginRejected()).resolves.toBe(true);

    expect(host.setAuthRequired).not.toHaveBeenCalled();
  });

  it.each([
    ['the user never signed in', { providers: [{ providerName: 'managed:kimi-code', hasToken: false }] }],
    ['the login is still valid', { providers: [{ providerName: 'managed:kimi-code', hasToken: true }] }],
  ])('reports nothing when %s', async (_case, status) => {
    const { host } = makeHost();
    withStatus(host, status);

    await expect(new AuthFlowController(host).noteManagedLoginRejected()).resolves.toBe(false);

    expect(host.setAuthRequired).not.toHaveBeenCalled();
  });

  it('reports nothing when the login status cannot be read', async () => {
    const { host } = makeHost();
    (host.harness.auth as Record<string, unknown>)['status'] = vi.fn(async () => {
      throw new Error('credentials file is unreadable');
    });

    await expect(new AuthFlowController(host).noteManagedLoginRejected()).resolves.toBe(false);

    expect(host.setAuthRequired).not.toHaveBeenCalled();
  });
});

describe('refreshProviderModels', () => {
  it('reloads app-state providers and models even when the engine reports no model change', async () => {
    const { host } = makeHost();
    const refreshProviderModels = vi.fn(async () => ({
      changed: [],
      unchanged: ['custom'],
      failed: [],
    }));
    (host.harness as unknown as { refreshProviderModels: unknown }).refreshProviderModels =
      refreshProviderModels;

    const result = await new AuthFlowController(host).refreshProviderModels({
      providerId: 'custom',
    });

    expect(refreshProviderModels).toHaveBeenCalledWith({ providerId: 'custom' });
    expect(result.unchanged).toEqual(['custom']);
    expect(host.setAppState).toHaveBeenCalledWith({
      availableModels: expect.anything(),
      availableProviders: expect.anything(),
    });
  });
});

describe('managed workspace state sync', () => {
  it('revokes auth and clears badge when getAccountProfile reports business membership removed', async () => {
    const { host, appState } = makeHost();
    appState.managedWorkspace = {
      hasBusinessWorkspace: true,
      planLabel: 'Premium',
    };
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(async () => ({
      kind: 'error' as const,
      status: 401,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: 'removed',
    }));

    await new AuthFlowController(host).refreshManagedWorkspaceInBackground();

    expect(appState.managedWorkspace).toBeNull();
    expect(host.setAuthRequired).toHaveBeenCalledWith(true);
  });

  it('discards an older background workspace refresh that finishes after logout', async () => {
    const { host, appState } = makeHost();
    let resolveProfile!: (value: ManagedAccountProfileResult) => void;
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(
      () =>
        new Promise<ManagedAccountProfileResult>((resolve) => {
          resolveProfile = resolve;
        }),
    );

    const authFlow = new AuthFlowController(host);
    const pendingRefresh = authFlow.refreshManagedWorkspaceInBackground();
    await vi.waitFor(() => expect(host.harness.auth['getAccountProfile']).toHaveBeenCalledTimes(1));

    await authFlow.refreshConfigAfterLogout();
    expect(appState.managedWorkspace).toBeNull();

    resolveProfile({
      kind: 'ok',
      profile: {
        userId: 'u1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaces: [],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Corp',
        statusWorkspaceLine: 'Alice · Acme Corp',
        planLabel: 'Premium',
      },
    });
    await pendingRefresh;

    expect(appState.managedWorkspace).toBeNull();
  });

  it('applies switched workspace profile without firing a redundant background profile fetch', async () => {
    const { host, appState } = makeHost({ defaultModel: 'k2' });
    const getAccountProfile = vi.fn();
    host.harness.auth['getAccountProfile'] = getAccountProfile;
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'business' as const, businessId: 'biz-1' },
      profile: {
        userId: 'u1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaceName: 'Acme Corp',
        workspaces: [],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Corp',
        statusWorkspaceLine: 'Alice · Acme Corp',
        planLabel: 'Premium',
      },
    }));

    const summary = await new AuthFlowController(host).switchWorkspace(
      { kind: 'business', businessId: 'biz-1' },
      {
        kind: 'business',
        key: 'business:biz-1',
        target: { kind: 'business', businessId: 'biz-1' },
        businessId: 'biz-1',
        name: 'Acme Corp',
        status: 'STATUS_ACTIVE',
        kindLabel: 'Business workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['member'],
      },
    );

    expect(summary).toEqual({ displayName: 'Acme Corp' });
    expect(appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });
    expect(getAccountProfile).not.toHaveBeenCalled();
  });

  it('clears stale workspace badge when switchWorkspace commits without profile and background fetch fails', async () => {
    const { host, appState } = makeHost({ defaultModel: 'k2' });
    appState.managedWorkspace = {
      hasBusinessWorkspace: true,
      statusWorkspaceLine: 'Alice · Old Corp',
      planLabel: 'Premium',
    };
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(async () => ({
      kind: 'error' as const,
      status: 502,
      message: 'Failed to fetch profile: HTTP 502',
    }));
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'personal' as const },
      warning: 'Failed to fetch profile: HTTP 502',
    }));

    const summary = await new AuthFlowController(host).switchWorkspace(
      { kind: 'personal' },
      {
        kind: 'personal',
        key: 'personal',
        target: { kind: 'personal' },
        name: 'Alice',
        kindLabel: 'Personal workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['owner'],
      },
    );

    expect(summary).toEqual({
      displayName: 'Alice · Personal workspace',
      warning: 'Failed to fetch profile: HTTP 502',
    });
    expect(appState.managedWorkspace).toBeNull();
  });

  it('activates the new default model during a streaming workspace switch when the current alias was removed', async () => {
    const { host, session, appState } = makeHost({ withSession: true, defaultModel: 'k2-next' });
    (appState as Record<string, unknown>)['streamingPhase'] = 'streaming';
    appState.model = 'enterprise-only-model';
    host.harness.getConfig = vi.fn(async () => ({
      defaultModel: 'k2-next',
      models: {
        'k2-next': {
          provider: 'managed:kimi-code',
          model: 'kimi-for-coding',
          maxContextSize: 256_000,
        },
      },
      providers: {},
    }));
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'personal' as const },
    }));

    await new AuthFlowController(host).switchWorkspace(
      { kind: 'personal' },
      {
        kind: 'personal',
        key: 'personal',
        target: { kind: 'personal' },
        name: 'Alice',
        kindLabel: 'Personal workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['owner'],
      },
    );

    expect(session!.setModel).toHaveBeenCalledWith('k2-next');
    expect(appState.model).toBe('k2-next');
  });

  it('falls back to config.defaultModel on both streaming and idle workspace switches when startup --model was removed', async () => {
    for (const streamingPhase of ['streaming', 'idle'] as const) {
      const { host, session, appState } = makeHost({ withSession: true, defaultModel: 'k2-next' });
      (host.options.startup as { model?: string }).model = 'enterprise-only-model';
      (appState as Record<string, unknown>)['streamingPhase'] = streamingPhase;
      appState.model = 'enterprise-only-model';
      host.harness.getConfig = vi.fn(async () => ({
        defaultModel: 'k2-next',
        models: {
          'k2-next': {
            provider: 'managed:kimi-code',
            model: 'kimi-for-coding',
            maxContextSize: 256_000,
          },
        },
        providers: {},
      }));
      host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
        providerName: 'managed:kimi-code',
        ok: true as const,
        target: { kind: 'personal' as const },
      }));

      await new AuthFlowController(host).switchWorkspace(
        { kind: 'personal' },
        {
          kind: 'personal',
          key: 'personal',
          target: { kind: 'personal' },
          name: 'Alice',
          kindLabel: 'Personal workspace',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['owner'],
        },
      );

      expect(session!.setModel).toHaveBeenCalledWith('k2-next');
      expect(appState.model).toBe('k2-next');
    }
  });

  it('preserves a manually selected model on an idle workspace switch when it remains in the refreshed catalog', async () => {
    const { host, session, appState } = makeHost({
      withSession: true,
      defaultModel: 'k2-default',
      boundModel: 'k2-custom-choice',
    });
    (appState as Record<string, unknown>)['streamingPhase'] = 'idle';
    appState.model = 'k2-custom-choice';
    host.harness.getConfig = vi.fn(async () => ({
      defaultModel: 'k2-default',
      models: {
        'k2-default': {
          provider: 'managed:kimi-code',
          model: 'kimi-k2',
          maxContextSize: 200_000,
        },
        'k2-custom-choice': {
          provider: 'managed:kimi-code',
          model: 'kimi-for-coding',
          maxContextSize: 256_000,
        },
      },
      providers: {},
    }));
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'business' as const, businessId: 'biz-1' },
    }));

    await new AuthFlowController(host).switchWorkspace(
      { kind: 'business', businessId: 'biz-1' },
      {
        kind: 'business',
        key: 'business:biz-1',
        target: { kind: 'business', businessId: 'biz-1' },
        businessId: 'biz-1',
        name: 'Acme Corp',
        status: 'STATUS_ACTIVE',
        kindLabel: 'Business workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['member'],
      },
    );

    expect(session!.setModel).not.toHaveBeenCalled();
    expect(appState.model).toBe('k2-custom-choice');
  });

  it('clears workspace without setting authRequired when handleBusinessMembershipRevoked runs while a custom provider is active', async () => {
    const { host, appState } = makeHost({ defaultModel: 'custom-gpt' });
    appState.model = 'custom-gpt';
    (appState as Record<string, unknown>)['availableModels'] = {
      'custom-gpt': {
        provider: 'custom-openai',
        model: 'gpt-4o',
        maxContextSize: 128_000,
      },
    };
    appState.managedWorkspace = {
      hasBusinessWorkspace: true,
      statusWorkspaceLine: 'Alice · Old Corp',
    };

    await new AuthFlowController(host).handleBusinessMembershipRevoked();

    expect(appState.managedWorkspace).toBeNull();
    expect(host.setAuthRequired).not.toHaveBeenCalled();
  });

  it('clears stale workspace without setting authRequired when active model uses a custom provider', async () => {
    const { host, appState } = makeHost({ defaultModel: 'custom-gpt' });
    appState.model = 'custom-gpt';
    (appState as Record<string, unknown>)['availableModels'] = {
      'custom-gpt': {
        provider: 'custom-openai',
        model: 'gpt-4o',
        maxContextSize: 128_000,
      },
    };
    appState.managedWorkspace = {
      hasBusinessWorkspace: true,
      statusWorkspaceLine: 'Alice · Old Corp',
    };
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(async () => ({
      kind: 'error' as const,
      status: 401,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: 'Removed',
    }));

    await new AuthFlowController(host).refreshManagedWorkspaceInBackground();

    expect(appState.managedWorkspace).toBeNull();
    expect(host.setAuthRequired).not.toHaveBeenCalled();
  });

  it('ignores stale applyAccountProfile calls when generation has advanced', () => {
    const { host, appState } = makeHost();
    const authFlow = new AuthFlowController(host);
    const beforeLogoutGen = authFlow.captureWorkspaceGeneration();
    authFlow.clearManagedWorkspace();

    authFlow.applyAccountProfile(
      {
        userId: 'u1',
        nickname: 'Alice',
        userLevelName: 'Premium',
        workspaces: [],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Acme Corp',
        statusWorkspaceLine: 'Alice · Acme Corp',
        planLabel: 'Premium',
      },
      beforeLogoutGen,
    );

    expect(appState.managedWorkspace).toBeNull();
  });

  it('populates workspaceName for business workspaces and omits it for personal workspaces', () => {
    const { host, appState } = makeHost();
    const authFlow = new AuthFlowController(host);

    const businessSummary = authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          target: { kind: 'personal' },
          name: 'Alice',
          kindLabel: 'Personal workspace',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['owner'],
        },
        {
          kind: 'business',
          key: 'business:biz-1',
          target: { kind: 'business', businessId: 'biz-1' },
          businessId: 'biz-1',
          name: 'Acme Corp',
          status: 'STATUS_ACTIVE',
          kindLabel: 'Business workspace',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['member'],
        },
      ],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });

    expect(businessSummary).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });
    expect(appState.managedWorkspace).toEqual(businessSummary);
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Acme Corp');

    const personalSummary = authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Pro',
      workspaceName: 'Acme Corp',
      workspaces: [
        {
          kind: 'personal',
          key: 'personal',
          target: { kind: 'personal' },
          name: 'Alice',
          kindLabel: 'Personal workspace',
          current: true,
          disabled: false,
          switchable: true,
          roles: ['owner'],
        },
        {
          kind: 'business',
          key: 'business:biz-1',
          target: { kind: 'business', businessId: 'biz-1' },
          businessId: 'biz-1',
          name: 'Acme Corp',
          status: 'STATUS_ACTIVE',
          kindLabel: 'Business workspace',
          current: false,
          disabled: false,
          switchable: true,
          roles: ['member'],
        },
      ],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Personal workspace',
      statusWorkspaceLine: 'Alice · Personal workspace',
      planLabel: 'Pro',
    });

    expect(personalSummary).toEqual({
      hasBusinessWorkspace: true,
      statusWorkspaceLine: 'Alice · Personal workspace',
      planLabel: 'Pro',
    });
    expect('workspaceName' in personalSummary).toBe(false);
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();
  });

  it('names the current workspace in Chinese, also when it is a business workspace without a name', () => {
    setLocale('zh');
    const { host } = makeHost();
    const authFlow = new AuthFlowController(host);
    const statusLine = (current: 'personal' | 'business', line: string) =>
      authFlow.applyAccountProfile({
        userId: 'u1',
        nickname: 'Alice',
        userLevelName: 'Pro',
        workspaces: [
          {
            kind: 'personal',
            key: 'personal',
            target: { kind: 'personal' },
            name: 'Alice',
            kindLabel: 'Personal workspace',
            current: current === 'personal',
            disabled: false,
            switchable: true,
            roles: ['owner'],
          },
          {
            kind: 'business',
            key: 'business:biz-1',
            target: { kind: 'business', businessId: 'biz-1' },
            businessId: 'biz-1',
            name: '   ',
            status: 'STATUS_ACTIVE',
            kindLabel: 'Business workspace',
            current: current === 'business',
            disabled: false,
            switchable: true,
            roles: ['member'],
          },
        ],
        hasBusinessWorkspace: true,
        activeWorkspaceName: current === 'personal' ? 'Personal workspace' : 'Not set',
        statusWorkspaceLine: line,
      }).statusWorkspaceLine;

    expect(statusLine('personal', 'Alice · Personal workspace')).toBe('Alice · 个人空间');
    expect(statusLine('business', 'Alice · Not set')).toBe('Alice · 未设置');
  });

  it('preserves lastBusinessWorkspaceName across handleBusinessMembershipRevoked and clears it on reset or logout', async () => {
    const { host, appState } = makeHost();
    const authFlow = new AuthFlowController(host);

    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
      planLabel: 'Premium',
    });

    await authFlow.handleBusinessMembershipRevoked();

    expect(appState.managedWorkspace).toBeNull();
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Acme Corp');

    authFlow.clearManagedWorkspace();
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();

    await authFlow.handleBusinessMembershipRevoked('Beta Studio');
    expect(appState.managedWorkspace).toBeNull();
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Beta Studio');

    authFlow.clearManagedWorkspace();
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();

    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Beta Studio',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Beta Studio',
    });
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Beta Studio');

    await authFlow.refreshConfigAfterLogout();
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();

    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
    });
    authFlow.enterLoginRequiredStartupState();
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();
  });

  it('retains chosen business workspace name when switchWorkspace succeeds without a profile', async () => {
    const { host, appState } = makeHost({ defaultModel: 'k2' });
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(async () => ({
      kind: 'error' as const,
      status: 502,
      message: 'Failed to fetch profile: HTTP 502',
    }));
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'business' as const, businessId: 'biz-2' },
      warning: 'Failed to fetch profile: HTTP 502',
    }));

    const authFlow = new AuthFlowController(host);
    await authFlow.switchWorkspace(
      { kind: 'business', businessId: 'biz-2' },
      {
        kind: 'business',
        key: 'business:biz-2',
        target: { kind: 'business', businessId: 'biz-2' },
        businessId: 'biz-2',
        name: 'Beta Studio',
        status: 'STATUS_ACTIVE',
        kindLabel: 'Business workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['member'],
      },
    );

    expect(appState.managedWorkspace).toBeNull();
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Beta Studio');
  });

  it('returns "Not set" as displayName when switching to an unnamed business workspace without a profile', async () => {
    const { host } = makeHost({ defaultModel: 'k2' });
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn(async () => ({
      kind: 'error' as const,
      status: 502,
      message: 'Failed to fetch profile: HTTP 502',
    }));
    host.harness.auth['switchWorkspace'] = vi.fn(async () => ({
      providerName: 'managed:kimi-code',
      ok: true as const,
      target: { kind: 'business' as const, businessId: 'biz-2' },
    }));

    const authFlow = new AuthFlowController(host);
    const switched = await authFlow.switchWorkspace(
      { kind: 'business', businessId: 'biz-2' },
      {
        kind: 'business',
        key: 'business:biz-2',
        target: { kind: 'business', businessId: 'biz-2' },
        businessId: 'biz-2',
        name: '   ',
        status: 'STATUS_ACTIVE',
        kindLabel: 'Business workspace',
        current: false,
        disabled: false,
        switchable: true,
        roles: ['owner'],
      },
    );

    expect(switched.displayName).toBe('Not set');
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();
  });

  it('clears lastBusinessWorkspaceName when background refresh sees no OAuth token', async () => {
    const { host, appState } = makeHost();
    const authFlow = new AuthFlowController(host);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
    });
    host.harness.auth['status'] = vi.fn(async () => ({
      providers: [{ providerName: 'managed:kimi-code', hasToken: false }],
    }));
    host.harness.auth['getAccountProfile'] = vi.fn();

    await authFlow.refreshManagedWorkspaceInBackground();

    expect(appState.managedWorkspace).toBeNull();
    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();
  });

  it('overwrites or clears lastBusinessWorkspaceName with useFallbackOnly, logs out managed OAuth, reloads config, and marks auth required', async () => {
    const { host, appState } = makeHost();
    const logout = vi.fn(async () => ({ providerName: 'managed:kimi-code', ok: true as const }));
    host.harness.auth['logout'] = logout;
    host.harness.getConfig.mockResolvedValue({
      models: {
        'custom-gpt': {
          provider: 'custom-openai',
          model: 'gpt-4o',
          maxContextSize: 128_000,
        },
      },
      providers: {
        'custom-openai': { type: 'openai' },
      },
    });
    const authFlow = new AuthFlowController(host);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
    });

    await authFlow.handleBusinessMembershipRevoked('Beta Studio', { useFallbackOnly: true });

    expect(authFlow.lastBusinessWorkspaceName()).toBe('Beta Studio');
    expect(logout).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledWith('managed:kimi-code', { reason: 'revoked' });
    expect(host.harness.getConfig).toHaveBeenCalledWith({ reload: true });
    expect(host.setAuthRequired).toHaveBeenCalledWith(true);
    expect(appState.managedWorkspace).toBeNull();
    expect((appState as Record<string, unknown>)['availableModels']).toEqual({
      'custom-gpt': {
        provider: 'custom-openai',
        model: 'gpt-4o',
        maxContextSize: 128_000,
      },
    });
    expect((appState as Record<string, unknown>)['availableProviders']).toEqual({
      'custom-openai': { type: 'openai' },
    });

    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
    });
    await authFlow.handleBusinessMembershipRevoked(undefined, { useFallbackOnly: true });

    expect(authFlow.lastBusinessWorkspaceName()).toBeUndefined();
    expect(appState.managedWorkspace).toBeNull();
    expect(logout).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent revocation logouts without skipping config reload and drops superseded reloads', async () => {
    const { host, appState } = makeHost();
    let resolveLogout!: () => void;
    const logout = vi.fn(
      () =>
        new Promise<{ providerName: string; ok: true }>((resolve) => {
          resolveLogout = () => {
            resolve({ providerName: 'managed:kimi-code', ok: true });
          };
        }),
    );
    host.harness.auth['logout'] = logout;
    host.harness.getConfig.mockResolvedValue({
      models: {},
      providers: {},
    });
    const authFlow = new AuthFlowController(host);

    const first = authFlow.handleBusinessMembershipRevoked('Acme Corp');
    const second = authFlow.handleBusinessMembershipRevoked('Acme Corp');
    expect(second).toBe(first);
    await vi.waitFor(() => expect(logout).toHaveBeenCalledTimes(1));

    resolveLogout();
    await authFlow.waitForRevocationLogout();
    await first;

    expect(host.harness.getConfig).toHaveBeenCalledTimes(1);
    expect(host.harness.getConfig).toHaveBeenCalledWith({ reload: true });
    expect(appState.managedWorkspace).toBeNull();

    let resolveSupersededLogout!: () => void;
    logout.mockImplementationOnce(
      () =>
        new Promise<{ providerName: string; ok: true }>((resolve) => {
          resolveSupersededLogout = () => {
            resolve({ providerName: 'managed:kimi-code', ok: true });
          };
        }),
    );
    const superseded = authFlow.handleBusinessMembershipRevoked('Acme Corp');
    authFlow.applyAccountProfile({
      userId: 'u2',
      nickname: 'Bob',
      userLevelName: 'Premium',
      workspaceName: 'Gamma Labs',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Gamma Labs',
      statusWorkspaceLine: 'Bob · Gamma Labs',
      planLabel: 'Premium',
    });
    await vi.waitFor(() => expect(logout).toHaveBeenCalledTimes(2));
    resolveSupersededLogout();
    await superseded;

    expect(host.harness.getConfig).toHaveBeenCalledTimes(1);
    expect(appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Gamma Labs',
      statusWorkspaceLine: 'Bob · Gamma Labs',
      planLabel: 'Premium',
    });
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Gamma Labs');
  });

  it('clears credentials via KimiOAuthToolkit on revocation so auth.status reports hasToken false for re-login', async () => {
    const tokens = new Map<string, TokenInfo>([
      [
        'kimi-code',
        {
          accessToken: 'revoked-access',
          refreshToken: 'revoked-refresh',
          expiresAt: 10_000,
          scope: '',
          tokenType: 'Bearer',
          expiresIn: 3600,
        },
      ],
    ]);
    const storage: TokenStorage = {
      load: async (name) => tokens.get(name),
      save: async (name, value) => {
        tokens.set(name, value);
      },
      remove: async (name) => {
        tokens.delete(name);
      },
      list: async () => [...tokens.keys()],
    };
    const persistedConfig: {
      providers: Record<string, { type: 'kimi' }>;
      models: Record<string, { provider: string; model: string; maxContextSize: number }>;
    } = {
      providers: {
        'managed:kimi-code': { type: 'kimi' },
      },
      models: {
        'kimi-code/kimi-for-coding': {
          provider: 'managed:kimi-code',
          model: 'kimi-for-coding',
          maxContextSize: 262_144,
        },
      },
    };
    const toolkit = new KimiOAuthToolkit({
      homeDir: '/tmp/kimi-auth-flow-revocation-test',
      storage,
      now: () => 100,
    });
    const flow = new ManagedAuthFlow(toolkit, {
      read: () => persistedConfig,
      write: () => {},
      apply: applyManagedKimiCodeConfig,
      remove: applyManagedKimiCodeLogoutConfig,
    });

    await expect(toolkit.status('managed:kimi-code')).resolves.toEqual({
      providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
    });

    const { host, appState } = makeHost();
    host.harness.auth['logout'] = vi.fn((providerName?: string) => flow.logout(providerName));
    host.harness.auth['status'] = vi.fn((providerName?: string) => toolkit.status(providerName));
    host.harness.getConfig = vi.fn(async () => ({
      providers: { ...persistedConfig.providers },
      models: { ...persistedConfig.models },
    }));

    const authFlow = new AuthFlowController(host);
    authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
    });

    void authFlow.handleBusinessMembershipRevoked();
    await authFlow.waitForRevocationLogout();

    await expect(toolkit.status('managed:kimi-code')).resolves.toEqual({
      providers: [{ providerName: 'managed:kimi-code', hasToken: false }],
    });
    expect(persistedConfig.providers).toEqual({});
    expect((appState as Record<string, unknown>)['availableProviders']).toEqual({});
    expect((appState as Record<string, unknown>)['availableModels']).toEqual({});
    expect(appState.managedWorkspace).toBeNull();
    expect(host.setAuthRequired).toHaveBeenCalledWith(true);
    expect(authFlow.lastBusinessWorkspaceName()).toBe('Acme Corp');
  });
});
