import type { ManagedUserInfoResult } from '@moonshot-ai/kimi-code-account';

import type { ResourceConfigAudience } from '../common/audience';

function mapAccountRegion(region: string): 'cn' | 'oversea' | undefined {
  const normalized = region.trim().toUpperCase();
  if (normalized === 'REGION_CN') return 'cn';
  if (normalized === 'REGION_OVERSEA') return 'oversea';
  return undefined;
}

export function audienceFromUserInfo(result: ManagedUserInfoResult | null): ResourceConfigAudience {
  if (result === null) return { login: 'anonymous' };
  if (result.kind === 'error') {
    const rejected = result.status === 401 || result.status === 402 || result.status === 403;
    return { login: rejected ? 'anonymous' : 'unknown' };
  }
  const { userLevel, goodsVersion, region } = result.userInfo;
  return { login: 'logged_in', userLevel, goodsVersion, accountRegion: mapAccountRegion(region) };
}
