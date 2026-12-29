import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ManagedUserInfoResult } from '@moonshot-ai/kimi-code-account';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  clientBannerDefinition,
  currentResourceConfigSystem,
  resourceConfigShownStateFile,
  selectResourceConfigItem,
  writeResourceConfigShownState,
  type ClientBanner,
} from '#/resource-configs/node/index';

const now = new Date('2026-06-15T12:00:00+08:00');

const loggedIn: ManagedUserInfoResult = {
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
    goodsVersion: 1,
  },
};

let cacheDir: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'kimi-client-banner-'));
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

function tip(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { banner_id: 'test-banner', banner_enabled: true, banner_maintext: 'Main', ...overrides };
}

async function select(
  json: unknown,
  options: { random?: () => number; system?: string; at?: Date } = {},
): Promise<ClientBanner | null> {
  const item = await selectResourceConfigItem(clientBannerDefinition, {
    clientVersion: '0.14.0',
    cacheDir,
    fetchConfig: async () => json,
    getUserInfo: async () => loggedIn,
    now: options.at ?? now,
    random: options.random ?? (() => 0),
    system: options.system ?? 'mac',
  });
  return item?.content ?? null;
}

describe('client_banner selection', () => {
  it('returns null when banner_tips is missing, not an array, or empty', async () => {
    expect(await select({})).toBeNull();
    expect(await select({ banner_tips: 'nope' })).toBeNull();
    expect(await select({ banner_tips: [] })).toBeNull();
  });

  it('returns null when the config could not be fetched', async () => {
    expect(await select(undefined)).toBeNull();
  });

  it('returns the single enabled tip with its fields mapped', async () => {
    const result = await select({
      banner_tips: [tip({ banner_title: 'New', banner_maintext: 'Active', banner_subtext: 'Details' })],
    });
    expect(result).toMatchObject({ tag: 'New', mainText: 'Active', subText: 'Details', display: 'always' });
    expect(result?.key).toEqual(expect.any(String));
    expect(result?.ttlHours).toBeUndefined();
  });

  it('skips entries that are not enabled or not objects', async () => {
    const result = await select({
      banner_tips: [
        'garbage',
        null,
        tip({ banner_enabled: false, banner_maintext: 'Hidden' }),
        tip({ banner_enabled: 'yes', banner_maintext: 'Not true' }),
        tip({ banner_maintext: 'Visible' }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Visible' });
  });

  it('keeps an entry with only a title and no main text', async () => {
    const result = await select({ banner_tips: [tip({ banner_title: 'Title only', banner_maintext: '' })] });
    expect(result).toMatchObject({ tag: 'Title only', mainText: null });
  });

  it('skips entries when both title and main text are empty', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_title: '', banner_maintext: '' }),
        tip({ banner_title: null, banner_maintext: '  ' }),
        tip({ banner_maintext: 'Visible' }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Visible' });
  });

  it('filters entries by min, max, and exact version', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_maintext: 'Too new', banner_min_version: '0.15.0' }),
        tip({ banner_maintext: 'Too old', banner_max_version: '0.14.0' }),
        tip({ banner_maintext: 'Pinned elsewhere', banner_version: '0.13.0' }),
        tip({ banner_maintext: 'Matching', banner_min_version: '0.13.0', banner_max_version: '0.15.0' }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Matching' });
  });

  it('filters out entries with a non-semver version constraint', async () => {
    expect(await select({ banner_tips: [tip({ banner_max_version: 'not-a-version' })] })).toBeNull();
    expect(await select({ banner_tips: [tip({ banner_version: 'not-a-version' })] })).toBeNull();
  });

  it('filters entries by platform', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_maintext: 'Desktop', banner_platform: 'desktop' }),
        tip({ banner_maintext: 'Web', banner_platform: 'web' }),
        tip({ banner_maintext: 'Cli', banner_platform: 'cli' }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Cli' });
  });

  it('matches any system when banner_system is missing, empty, or not an array', async () => {
    for (const banner_system of [undefined, null, [], 'mac']) {
      const result = await select({ banner_tips: [tip({ banner_system })] }, { system: 'linux' });
      expect(result, `banner_system=${String(banner_system)}`).not.toBeNull();
    }
  });

  it('matches only when the current system is in banner_system', async () => {
    const json = { banner_tips: [tip({ banner_system: ['mac', 'linux'] })] };
    expect(await select(json, { system: 'mac' })).not.toBeNull();
    expect(await select(json, { system: 'linux' })).not.toBeNull();
    expect(await select(json, { system: 'win' })).toBeNull();
  });

  it('normalizes case and whitespace of banner_system entries', async () => {
    expect(await select({ banner_tips: [tip({ banner_system: [' MAC '] })] }, { system: 'mac' })).not.toBeNull();
  });

  it('ignores non-string banner_system entries', async () => {
    expect(await select({ banner_tips: [tip({ banner_system: [42, 'mac'] })] }, { system: 'mac' })).not.toBeNull();
    expect(await select({ banner_tips: [tip({ banner_system: [42] })] }, { system: 'win' })).not.toBeNull();
  });

  it('filters entries by system among multiple tips', async () => {
    const result = await select(
      {
        banner_tips: [
          tip({ banner_maintext: 'Mac only', banner_system: ['mac'] }),
          tip({ banner_maintext: 'Windows only', banner_system: ['win'] }),
        ],
      },
      { system: 'win' },
    );
    expect(result).toMatchObject({ mainText: 'Windows only' });
  });

  it.each([
    ['win32', 'Windows only'],
    ['darwin', 'Mac only'],
  ] as const)('shows a client running on %s the entry for its system', async (platform, mainText) => {
    const result = await select(
      {
        banner_tips: [
          tip({ banner_maintext: 'Mac only', banner_system: ['mac'] }),
          tip({ banner_maintext: 'Windows only', banner_system: ['win'] }),
        ],
      },
      { system: currentResourceConfigSystem(platform) },
    );
    expect(result).toMatchObject({ mainText });
  });

  it('shows entries when platform is missing, empty, all, or cli', async () => {
    for (const banner_platform of [undefined, null, '', '  ', 'all', 'cli', 'ALL', ' CLI ']) {
      const result = await select({ banner_tips: [tip({ banner_platform })] });
      expect(result, `platform=${String(banner_platform)}`).not.toBeNull();
    }
  });

  it('filters entries by their time window', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_maintext: 'Expired', banner_end_time: '2026-06-01T00:00:00+08:00' }),
        tip({ banner_maintext: 'Future', banner_start_time: '2026-07-01T00:00:00+08:00' }),
        tip({
          banner_maintext: 'Current',
          banner_start_time: '2026-06-01T00:00:00+08:00',
          banner_end_time: '2026-06-30T00:00:00+08:00',
        }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Current' });
  });

  it('treats missing or empty time fields as always valid', async () => {
    expect(await select({ banner_tips: [tip({ banner_start_time: '', banner_end_time: null })] })).not.toBeNull();
  });

  it('falls back to UTC when timestamps have no timezone', async () => {
    const result = await select({
      banner_tips: [tip({ banner_start_time: '2026-06-15T04:00:00', banner_end_time: '2026-06-15T20:00:00' })],
    });
    expect(result).not.toBeNull();
  });

  it('picks randomly among all matching entries', async () => {
    const json = {
      banner_tips: [
        tip({ banner_id: 'a', banner_maintext: 'First' }),
        tip({ banner_id: 'b', banner_maintext: 'Second' }),
        tip({ banner_id: 'c', banner_maintext: 'Third' }),
      ],
    };
    expect(await select(json, { random: () => 0 })).toMatchObject({ mainText: 'First' });
    expect(await select(json, { random: () => 0.5 })).toMatchObject({ mainText: 'Second' });
    expect(await select(json, { random: () => 0.99 })).toMatchObject({ mainText: 'Third' });
  });

  it('skips entries whose audience does not match the user', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_maintext: 'Other tiers', kfc_audience: { login: 'all', tiers: [15, 20], region: 'all' } }),
        tip({ banner_maintext: 'Anonymous only', kfc_audience: { login: 'anonymous' } }),
        tip({ banner_maintext: 'Oversea only', kfc_audience: { region: 'oversea' } }),
        tip({ banner_maintext: 'Mine', kfc_audience: { login: 'logged_in', tiers: [27], region: 'cn' } }),
      ],
    });
    expect(result).toMatchObject({ mainText: 'Mine' });
  });

  it('still selects banners for everyone when the user lookup fails', async () => {
    const item = await selectResourceConfigItem(clientBannerDefinition, {
      clientVersion: '0.14.0',
      cacheDir,
      fetchConfig: async () => ({
        banner_tips: [
          tip({ banner_id: 'members', kfc_audience: { login: 'logged_in' } }),
          tip({ banner_id: 'everyone' }),
        ],
      }),
      getUserInfo: async () => {
        throw new Error('credential storage broken');
      },
      now,
      random: () => 0,
      system: 'mac',
    });
    expect(item?.id).toBe('everyone');
  });

  it('uses banner_id as the banner key', async () => {
    expect(await select({ banner_tips: [tip({ banner_id: 'active-1' })] })).toMatchObject({ key: 'active-1' });
  });

  it('skips entries without a valid banner_id', async () => {
    const result = await select({
      banner_tips: [
        tip({ banner_id: '', banner_maintext: 'Empty id' }),
        tip({ banner_id: '  ', banner_maintext: 'Blank id' }),
        tip({ banner_id: null, banner_maintext: 'Missing id' }),
        tip({ banner_id: 'kept', banner_maintext: 'Kept' }),
      ],
    });
    expect(result).toMatchObject({ key: 'kept' });
  });

  it('parses cooldown display and ttl hours per entry', async () => {
    const result = await select({
      banner_tips: [tip({ banner_id: 'c', banner_display: 'cooldown', banner_display_ttl_hours: 72 })],
    });
    expect(result).toMatchObject({ key: 'c', display: 'cooldown', ttlHours: 72 });
  });

  it('falls back to 24 hours when cooldown ttl is invalid', async () => {
    const result = await select({ banner_tips: [tip({ banner_display: 'cooldown', banner_display_ttl_hours: 0 })] });
    expect(result).toMatchObject({ display: 'cooldown', ttlHours: 24 });
  });

  it('falls back to always for unknown display values', async () => {
    const result = await select({ banner_tips: [tip({ banner_display: '24h' })] });
    expect(result).toMatchObject({ display: 'always' });
    expect(result?.ttlHours).toBeUndefined();
  });

  it('treats an empty tag as null and missing subtext as null', async () => {
    const result = await select({ banner_tips: [tip({ banner_title: '', banner_maintext: 'No tag' })] });
    expect(result).toMatchObject({ tag: null, mainText: 'No tag', subText: null });
  });
});

describe('client_banner display frequency', () => {
  const boundaryNow = new Date('2026-06-16T12:00:00.000Z');

  async function selectWithShown(
    json: unknown,
    shown: Record<string, { lastShownAt: string }>,
    random: () => number = () => 0,
  ): Promise<ClientBanner | null> {
    await writeResourceConfigShownState(resourceConfigShownStateFile(clientBannerDefinition, cacheDir), {
      version: 1,
      shown,
    });
    return select(json, { random, at: boundaryNow });
  }

  it('reads the shown records from cache/resource-configs/cli/client_banner.json', () => {
    expect(resourceConfigShownStateFile(clientBannerDefinition, cacheDir)).toBe(
      join(cacheDir, 'resource-configs', 'cli', 'client_banner.json'),
    );
  });

  it('skips entries that were already shown and picks a displayable one', async () => {
    const result = await selectWithShown(
      {
        banner_tips: [
          tip({ banner_id: 'shown-once', banner_maintext: 'Shown', banner_display: 'once' }),
          tip({ banner_id: 'fresh', banner_maintext: 'Fresh' }),
        ],
      },
      { 'shown-once': { lastShownAt: '2026-06-16T00:00:00.000Z' } },
    );
    expect(result).toMatchObject({ key: 'fresh', display: 'always' });
  });

  it('keeps a cooldown entry once its ttl elapsed', async () => {
    const result = await selectWithShown(
      {
        banner_tips: [
          tip({ banner_id: 'cool', banner_display: 'cooldown', banner_display_ttl_hours: 24 }),
        ],
      },
      { cool: { lastShownAt: '2026-06-15T12:00:00.000Z' } },
    );
    expect(result).toMatchObject({ key: 'cool', display: 'cooldown', ttlHours: 24 });
  });

  it('returns null when every matching entry was already shown', async () => {
    const result = await selectWithShown(
      { banner_tips: [tip({ banner_id: 'shown-once', banner_display: 'once' })] },
      { 'shown-once': { lastShownAt: '2026-06-16T00:00:00.000Z' } },
    );
    expect(result).toBeNull();
  });

  it('randomly chooses only among displayable candidates', async () => {
    const result = await selectWithShown(
      {
        banner_tips: [
          tip({ banner_id: 'shown-once', banner_maintext: 'Shown', banner_display: 'once' }),
          tip({ banner_id: 'fresh-a', banner_maintext: 'Fresh A' }),
          tip({ banner_id: 'fresh-b', banner_maintext: 'Fresh B' }),
        ],
      },
      { 'shown-once': { lastShownAt: '2026-06-16T00:00:00.000Z' } },
      () => 0.99,
    );
    expect(result).toMatchObject({ key: 'fresh-b' });
  });
});
