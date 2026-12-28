import { afterEach, describe, expect, it, vi } from 'vitest';
import { KimiOAuthToolkit, OAuthUnauthorizedError } from '@moonshot-ai/kimi-code-account';

import {
  isCodeMembershipPlan,
  isMembershipCreditPluginEntry,
  probePluginInstallMembership,
} from '#/utils/plugin-membership';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plugin membership helpers', () => {
  it('treats Free and Go as non-Code plans and higher tiers as Code membership', () => {
    expect(isCodeMembershipPlan(10, 1)).toBe(false);
    expect(isCodeMembershipPlan(20, 1)).toBe(true);
    expect(isCodeMembershipPlan(15, 2)).toBe(false);
    expect(isCodeMembershipPlan(16, 2)).toBe(true);
  });

  it('prefers catalog billing over the official ID fallback and ignores curated namesakes', () => {
    expect(isMembershipCreditPluginEntry({ id: 'kimi-datasource', billing: { type: 'free' } })).toBe(false);
    expect(isMembershipCreditPluginEntry({ id: 'acme', billing: { type: 'membership' } })).toBe(true);
    expect(isMembershipCreditPluginEntry({ id: 'kimi-datasource', tier: 'official' })).toBe(true);
    expect(isMembershipCreditPluginEntry({ id: 'image_generation', tier: 'curated' })).toBe(false);
  });

  it('refreshes the cached token via ensureFresh before checking membership', async () => {
    const ensureFresh = vi
      .spyOn(KimiOAuthToolkit.prototype, 'ensureFresh')
      .mockResolvedValue('refreshed-token');
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer refreshed-token');
      return new Response(
        JSON.stringify({ user_id: 'u_1', user_level: 16, goods_version: 2 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await expect(probePluginInstallMembership(fetchImpl)).resolves.toEqual({
      kind: 'signed-in',
      codeMember: true,
    });
    expect(ensureFresh).toHaveBeenCalledOnce();
  });

  it('treats an unauthorized token or refresh failure as signed out without probing /me', async () => {
    vi.spyOn(KimiOAuthToolkit.prototype, 'ensureFresh').mockRejectedValue(
      new OAuthUnauthorizedError('No token'),
    );
    const fetchImpl = vi.fn() as unknown as typeof fetch;

    await expect(probePluginInstallMembership(fetchImpl)).resolves.toEqual({ kind: 'signed-out' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats HTTP 402 from /me as a signed-in non-member', async () => {
    vi.spyOn(KimiOAuthToolkit.prototype, 'ensureFresh').mockResolvedValue('free-token');
    const fetchImpl = vi.fn(async () => new Response('', { status: 402 })) as unknown as typeof fetch;

    await expect(probePluginInstallMembership(fetchImpl)).resolves.toEqual({
      kind: 'signed-in',
      codeMember: false,
    });
  });

  it('keeps the neutral member fallback when token refresh fails transiently and /me rejects the cached token', async () => {
    vi.spyOn(KimiOAuthToolkit.prototype, 'ensureFresh').mockRejectedValue(new Error('network down'));
    vi.spyOn(KimiOAuthToolkit.prototype, 'getCachedAccessToken').mockResolvedValue('cached-token');
    const fetchImpl = vi.fn(async () => new Response('', { status: 401 })) as unknown as typeof fetch;

    await expect(probePluginInstallMembership(fetchImpl)).resolves.toEqual({
      kind: 'signed-in',
      codeMember: true,
    });
  });
});
