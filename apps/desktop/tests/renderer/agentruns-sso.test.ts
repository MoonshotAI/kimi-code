import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, type EffectScope } from 'vue';
import { initClientApi } from '@moonshot-ai/app-client/client';
import { useOAuthLoginFlow } from '@moonshot-ai/app-client/composables';
import { agentRunsSsoStore, authStore } from '@moonshot-ai/app-client/stores';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';

const agentRunsUserInfo = {
  sub: 'u-1',
  preferredUsername: 'alice',
  username: 'alice',
  name: 'Alice',
  displayName: 'Alice',
  isPlatformAdmin: false,
  tenantId: 't-1',
  tenantCode: 'default',
  tenantName: 'Example Org',
  roles: ['member'],
};

describe('agentRunsSsoStore coexistence with authStore', () => {
  beforeEach(() => {
    agentRunsSsoStore().reset();
    authStore().managedProviderStatus = null;
  });

  it('tracks AgentRuns SSO status and logout independently of Kimi official auth state', async () => {
    const logoutAgentRunsSso = vi.fn().mockResolvedValue({ loggedOut: true });
    const mockApi = {
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({
        signedIn: true,
        oauthHost: 'https://sso.example.com',
        clientId: 'kimi-code-desktop',
        userInfo: null,
      }),
      getAgentRunsSsoUserInfo: vi.fn().mockResolvedValue({
        kind: 'ok',
        userInfo: agentRunsUserInfo,
      }),
      logoutAgentRunsSso,
    } as unknown as KimiWebApi;
    initClientApi(mockApi);

    const kimiAuth = authStore();
    kimiAuth.managedProviderStatus = 'authenticated';

    const sso = agentRunsSsoStore();
    await sso.refreshStatus();

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo?.displayName).toBe('Alice');
    expect(sso.userInfo?.tenantName).toBe('Example Org');
    expect(kimiAuth.signedIn).toBe(true);

    await sso.logout();
    expect(logoutAgentRunsSso).toHaveBeenCalledTimes(1);
    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(kimiAuth.signedIn).toBe(true);
  });

  it('retains the signed-in account when the logout request fails', async () => {
    initClientApi({
      logoutAgentRunsSso: vi.fn().mockRejectedValue(new Error('SSO unavailable')),
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    sso.signedIn = true;
    sso.userInfo = agentRunsUserInfo;
    authStore().managedProviderStatus = 'authenticated';

    await expect(sso.logout()).rejects.toThrow('SSO unavailable');

    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo).toEqual(agentRunsUserInfo);
    expect(authStore().signedIn).toBe(true);
  });

  it('supports AgentRuns-only sign-in and clears state when backend reports unauthenticated', async () => {
    const getAgentRunsSsoUserInfo = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'ok',
        userInfo: {
          sub: 'u-2',
          preferredUsername: 'carol',
          username: 'carol',
          name: 'Carol',
          displayName: 'Carol',
          isPlatformAdmin: false,
          tenantId: 't-2',
          tenantCode: 'team',
          tenantName: 'Example Team',
          roles: ['member'],
        },
      })
      .mockResolvedValueOnce({
        kind: 'unauthenticated',
        reason: 'revoked',
      });

    initClientApi({
      getAgentRunsSsoStatus: vi.fn().mockResolvedValue({
        signedIn: true,
        oauthHost: 'https://sso.example.com',
        clientId: 'kimi-code-desktop',
        userInfo: null,
      }),
      getAgentRunsSsoUserInfo,
    } as unknown as KimiWebApi);

    const kimiAuth = authStore();
    const sso = agentRunsSsoStore();
    await sso.refreshStatus();

    expect(kimiAuth.signedIn).toBe(false);
    expect(sso.signedIn).toBe(true);
    expect(sso.userInfo?.displayName).toBe('Carol');
    expect(sso.userInfo?.tenantName).toBe('Example Team');

    await sso.refreshUserInfo();
    expect(sso.signedIn).toBe(false);
    expect(sso.userInfo).toBeNull();
    expect(kimiAuth.signedIn).toBe(false);
  });
});

describe('AgentRuns SSO login failure recovery', () => {
  let scope: EffectScope;

  beforeEach(() => {
    vi.useFakeTimers();
    scope = effectScope();
    agentRunsSsoStore().reset();
  });

  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
  });

  it('shows the start error and allows a failed AgentRuns login to be retried', async () => {
    const start = vi.fn()
      .mockRejectedValueOnce(new Error('SSO unavailable'))
      .mockResolvedValueOnce({ flowId: 'sso-retry', provider: 'agentruns-sso', status: 'authenticated' });
    initClientApi({
      startAgentRunsSsoLogin: start,
    } as unknown as KimiWebApi);
    const sso = agentRunsSsoStore();
    const flow = scope.run(() => useOAuthLoginFlow({
      onStartOAuthLogin: sso.startLogin,
      onPollOAuthLogin: sso.pollLogin,
      onCancelOAuthLogin: sso.cancelLogin,
    }))!;

    await expect(flow.startFlow()).resolves.toBeUndefined();
    expect(flow.step.value).toBe('error');
    expect(flow.errorMessage.value).toBe('SSO unavailable');

    await flow.startFlow();
    expect(flow.step.value).toBe('success');
    expect(flow.errorMessage.value).toBeNull();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('adapts rejected AgentRuns polls into the shared retry contract', async () => {
    initClientApi({
      pollAgentRunsSsoLogin: vi.fn().mockRejectedValue(new Error('SSO disconnected')),
    } as unknown as KimiWebApi);

    await expect(agentRunsSsoStore().pollLogin()).resolves.toBeNull();
  });
});
