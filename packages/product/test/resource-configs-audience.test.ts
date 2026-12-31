import type { ManagedUserInfoResult } from '@moonshot-ai/kimi-code-account';
import { describe, expect, it } from 'vitest';

import {
  audienceFromUserInfo,
  meetsResourceConfigAudience,
  type ResourceConfigAudience,
} from '#/resource-configs/node/index';

const loggedIn: ResourceConfigAudience = {
  login: 'logged_in',
  userLevel: 27,
  goodsVersion: 1,
  accountRegion: 'cn',
};
const anonymous: ResourceConfigAudience = { login: 'anonymous' };
const unknown: ResourceConfigAudience = { login: 'unknown' };

describe('meetsResourceConfigAudience', () => {
  it('matches everyone when kfc_audience is absent', () => {
    for (const ctx of [loggedIn, anonymous, unknown]) {
      expect(meetsResourceConfigAudience(undefined, ctx)).toBe(true);
      expect(meetsResourceConfigAudience(null, ctx)).toBe(true);
    }
  });

  it('rejects a malformed kfc_audience instead of guessing', () => {
    for (const ctx of [loggedIn, anonymous, unknown]) {
      expect(meetsResourceConfigAudience('all', ctx)).toBe(false);
      expect(meetsResourceConfigAudience(42, ctx)).toBe(false);
      expect(meetsResourceConfigAudience([], ctx)).toBe(false);
    }
  });

  describe('login', () => {
    it('matches everyone when missing, empty, or all', () => {
      for (const login of [undefined, null, '', 'all']) {
        expect(meetsResourceConfigAudience({ login }, loggedIn)).toBe(true);
        expect(meetsResourceConfigAudience({ login }, anonymous)).toBe(true);
        expect(meetsResourceConfigAudience({ login }, unknown)).toBe(true);
      }
    });

    it('matches logged_in only against a logged-in user', () => {
      expect(meetsResourceConfigAudience({ login: 'logged_in' }, loggedIn)).toBe(true);
      expect(meetsResourceConfigAudience({ login: 'logged_in' }, anonymous)).toBe(false);
      expect(meetsResourceConfigAudience({ login: 'logged_in' }, unknown)).toBe(false);
    });

    it('matches anonymous only against an anonymous user', () => {
      expect(meetsResourceConfigAudience({ login: 'anonymous' }, loggedIn)).toBe(false);
      expect(meetsResourceConfigAudience({ login: 'anonymous' }, anonymous)).toBe(true);
      expect(meetsResourceConfigAudience({ login: 'anonymous' }, unknown)).toBe(false);
    });

    it('rejects an unrecognized login value for everyone', () => {
      for (const ctx of [loggedIn, anonymous, unknown]) {
        expect(meetsResourceConfigAudience({ login: 'vip' }, ctx)).toBe(false);
      }
    });
  });

  describe('tiers', () => {
    it('matches everyone when missing, empty, or not an array', () => {
      for (const tiers of [undefined, null, [], 'paid']) {
        expect(meetsResourceConfigAudience({ tiers }, loggedIn)).toBe(true);
        expect(meetsResourceConfigAudience({ tiers }, anonymous)).toBe(true);
      }
    });

    it('matches when the user level is in the list', () => {
      expect(meetsResourceConfigAudience({ tiers: [15, 27] }, loggedIn)).toBe(true);
      expect(meetsResourceConfigAudience({ tiers: [15, 20] }, loggedIn)).toBe(false);
    });

    it('never matches a user without a user level', () => {
      expect(meetsResourceConfigAudience({ tiers: [27] }, anonymous)).toBe(false);
      expect(meetsResourceConfigAudience({ tiers: [27] }, unknown)).toBe(false);
    });

    it('ignores non-numeric entries', () => {
      expect(meetsResourceConfigAudience({ tiers: ['x', 27] }, loggedIn)).toBe(true);
      expect(meetsResourceConfigAudience({ tiers: ['x'] }, loggedIn)).toBe(true);
    });
  });

  describe('goods_version', () => {
    it('matches everyone when missing', () => {
      for (const ctx of [loggedIn, anonymous, unknown]) {
        expect(meetsResourceConfigAudience({}, ctx)).toBe(true);
        expect(meetsResourceConfigAudience({ goods_version: null }, ctx)).toBe(true);
      }
    });

    it('matches only the same goods version', () => {
      expect(meetsResourceConfigAudience({ goods_version: 1 }, loggedIn)).toBe(true);
      expect(meetsResourceConfigAudience({ goods_version: 2 }, loggedIn)).toBe(false);
    });

    it('never matches a user without a goods version', () => {
      expect(meetsResourceConfigAudience({ goods_version: 1 }, anonymous)).toBe(false);
      expect(meetsResourceConfigAudience({ goods_version: 1 }, unknown)).toBe(false);
    });

    it('rejects values outside 1 and 2 for everyone', () => {
      for (const ctx of [loggedIn, anonymous, unknown]) {
        expect(meetsResourceConfigAudience({ goods_version: 3 }, ctx)).toBe(false);
        expect(meetsResourceConfigAudience({ goods_version: '1' }, ctx)).toBe(false);
      }
    });
  });

  describe('region', () => {
    it('matches everyone when missing, empty, or all', () => {
      for (const region of [undefined, null, '', 'all']) {
        expect(meetsResourceConfigAudience({ region }, loggedIn)).toBe(true);
        expect(meetsResourceConfigAudience({ region }, anonymous)).toBe(true);
      }
    });

    it('matches only the same account region', () => {
      expect(meetsResourceConfigAudience({ region: 'cn' }, loggedIn)).toBe(true);
      expect(meetsResourceConfigAudience({ region: 'oversea' }, loggedIn)).toBe(false);
      expect(meetsResourceConfigAudience({ region: 'oversea' }, { ...loggedIn, accountRegion: 'oversea' })).toBe(true);
    });

    it('normalizes case and surrounding whitespace', () => {
      expect(meetsResourceConfigAudience({ region: ' CN ' }, loggedIn)).toBe(true);
    });

    it('never matches a user without an account region', () => {
      expect(meetsResourceConfigAudience({ region: 'cn' }, anonymous)).toBe(false);
      expect(meetsResourceConfigAudience({ region: 'cn' }, unknown)).toBe(false);
    });

    it('rejects an unrecognized region value for everyone', () => {
      for (const ctx of [loggedIn, anonymous, unknown]) {
        expect(meetsResourceConfigAudience({ region: 'mars' }, ctx)).toBe(false);
      }
    });
  });

  it('requires every present constraint to match', () => {
    const audience = { login: 'logged_in', tiers: [27], goods_version: 1, region: 'cn' };
    expect(meetsResourceConfigAudience(audience, loggedIn)).toBe(true);
    expect(meetsResourceConfigAudience(audience, { ...loggedIn, userLevel: 10 })).toBe(false);
    expect(meetsResourceConfigAudience(audience, { ...loggedIn, goodsVersion: 2 })).toBe(false);
    expect(meetsResourceConfigAudience(audience, { ...loggedIn, accountRegion: 'oversea' })).toBe(false);
    expect(meetsResourceConfigAudience(audience, anonymous)).toBe(false);
  });
});

describe('audienceFromUserInfo', () => {
  function ok(userInfo: { userLevel: number; goodsVersion?: number; region: string }): ManagedUserInfoResult {
    return {
      kind: 'ok',
      userInfo: {
        userId: 'user-1',
        nickname: 'Example',
        status: 'active',
        userLevelName: 'Level',
        domain: 0,
        domainName: 'default',
        ...userInfo,
      },
    };
  }

  it('treats a missing user as anonymous', () => {
    expect(audienceFromUserInfo(null)).toEqual({ login: 'anonymous' });
  });

  it('builds a logged-in audience from the user info', () => {
    expect(audienceFromUserInfo(ok({ userLevel: 27, goodsVersion: 1, region: 'REGION_CN' }))).toEqual({
      login: 'logged_in',
      userLevel: 27,
      goodsVersion: 1,
      accountRegion: 'cn',
    });
  });

  it('leaves the account region unset when the region is unrecognized', () => {
    expect(audienceFromUserInfo(ok({ userLevel: 10, region: 'REGION_SOMEWHERE' }))).toEqual({
      login: 'logged_in',
      userLevel: 10,
      goodsVersion: undefined,
      accountRegion: undefined,
    });
  });

  it('maps REGION_OVERSEA to the oversea account region', () => {
    expect(audienceFromUserInfo(ok({ userLevel: 10, region: 'REGION_OVERSEA' }))).toMatchObject({
      login: 'logged_in',
      accountRegion: 'oversea',
    });
  });

  it('treats 401, 402, and 403 as anonymous', () => {
    for (const status of [401, 402, 403]) {
      expect(audienceFromUserInfo({ kind: 'error', status, message: 'denied' })).toEqual({ login: 'anonymous' });
    }
  });

  it('treats other failures as unknown', () => {
    expect(audienceFromUserInfo({ kind: 'error', status: 500, message: 'boom' })).toEqual({ login: 'unknown' });
    expect(audienceFromUserInfo({ kind: 'error', message: 'timeout' })).toEqual({ login: 'unknown' });
  });
});
