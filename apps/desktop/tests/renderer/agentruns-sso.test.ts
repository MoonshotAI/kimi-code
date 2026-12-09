import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initClientApi } from '@moonshot-ai/app-client/client';
import { agentRunsSsoStore, authStore } from '@moonshot-ai/app-client/stores';
import type { KimiWebApi } from '@moonshot-ai/app-core/api';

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
        userInfo: {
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
        },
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
