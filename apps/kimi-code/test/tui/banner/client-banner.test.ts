import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ManagedUserInfoResult } from '@moonshot-ai/kimi-code-account';
import { RESOURCE_CONFIGS_PATH } from '@moonshot-ai/kimi-code-product/client-configs/node';
import {
  clientBannerDefinition,
  readResourceConfigShownState,
  resourceConfigShownStateFile,
} from '@moonshot-ai/kimi-code-product/resource-configs/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientBannerLoader } from '#/tui/banner/client-banner';
import { clientConfigs } from '#/utils/client-configs';
import { getCacheDir } from '#/utils/paths';

const membersOnly = {
  banner_id: 'members',
  banner_enabled: true,
  banner_maintext: 'Members',
  kfc_audience: { login: 'logged_in', tiers: [27] },
};
const everyone = { banner_id: 'everyone', banner_enabled: true, banner_maintext: 'Everyone' };

const member: ManagedUserInfoResult = {
  kind: 'ok',
  userInfo: {
    userId: 'user-1',
    nickname: 'Example',
    status: 'active',
    region: 'REGION_CN',
    userLevel: 27,
    userLevelName: 'Level 27',
    domain: 0,
    domainName: 'default',
  },
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kimi-client-banner-'));
  vi.stubEnv('KIMI_CODE_HOME', dir);
  vi.spyOn(clientConfigs, 'fetch').mockResolvedValue({ banner_tips: [membersOnly, everyone] });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('ClientBannerLoader', () => {
  it('asks resource_configs for client_banner', async () => {
    const auth = { getCachedAccessToken: vi.fn(async () => undefined), getManagedUserInfo: vi.fn() };

    await new ClientBannerLoader('0.14.0', auth).load();

    expect(clientConfigs.fetch).toHaveBeenCalledWith('client_banner', expect.anything(), {
      path: RESOURCE_CONFIGS_PATH,
    });
  });

  it('treats a user without an access token as anonymous', async () => {
    const auth = { getCachedAccessToken: vi.fn(async () => undefined), getManagedUserInfo: vi.fn(async () => member) };

    const item = await new ClientBannerLoader('0.14.0', auth).load();

    expect(item?.id).toBe('everyone');
  });

  it('matches audience banners with the signed-in user info', async () => {
    const auth = {
      getCachedAccessToken: vi.fn(async () => 'token'),
      getManagedUserInfo: vi.fn(async () => member),
    };
    vi.spyOn(Math, 'random').mockReturnValue(0);

    const item = await new ClientBannerLoader('0.14.0', auth).load();

    expect(item?.id).toBe('members');
  });

  it('still loads banners for everyone when the access-token lookup fails', async () => {
    const auth = {
      getCachedAccessToken: vi.fn(async () => {
        throw new Error('credential storage broken');
      }),
      getManagedUserInfo: vi.fn(),
    };

    const item = await new ClientBannerLoader('0.14.0', auth).load();

    expect(item?.id).toBe('everyone');
  });

  it('records a shown banner under the CLI resource-configs cache', async () => {
    const auth = { getCachedAccessToken: vi.fn(async () => undefined), getManagedUserInfo: vi.fn() };

    await new ClientBannerLoader('0.14.0', auth).markShown('everyone');

    const file = resourceConfigShownStateFile(clientBannerDefinition, getCacheDir());
    expect(file).toBe(join(dir, 'cache', 'resource-configs', 'cli', 'client_banner.json'));
    expect((await readResourceConfigShownState(file)).shown['everyone']?.lastShownAt).toEqual(expect.any(String));
  });
});
