import { resolveKimiHome } from '@moonshot-ai/kimi-code-sdk/lite';
import {
  fetchManagedUserInfo,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
} from '@moonshot-ai/kimi-code-oauth';

import { currentKimiManagedRuntimeAuth, currentKimiProfile } from '#/utils/region';
import type { PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

const MEMBERSHIP_PLUGIN_IDS_PENDING_CATALOG_BILLING: ReadonlySet<string> = new Set([
  'kimi-datasource',
  'code-image-generation',
  'image_generation',
]);

const MEMBERSHIP_BILLING_TYPES: ReadonlySet<string> = new Set([
  'membership',
  'member',
  'subscription',
  'credit',
  'credits',
  'metered',
  'pay_per_use',
  'paid',
]);

const USERINFO_TIMEOUT_MS = 5_000;

export type PluginInstallMembershipState =
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'signed-in'; readonly codeMember: boolean };

function readBillingType(billing: unknown): string {
  if (typeof billing === 'string') return billing.trim().toLowerCase();
  if (typeof billing !== 'object' || billing === null || !('type' in billing)) return '';
  const type = billing.type;
  return typeof type === 'string' ? type.trim().toLowerCase() : '';
}

export function isMembershipCreditPluginEntry(
  entry: Pick<PluginMarketplaceEntry, 'id' | 'billing' | 'tier' | 'distribution'>,
): boolean {
  const billingType = readBillingType(entry.billing);
  if (billingType === 'free') return false;
  if (MEMBERSHIP_BILLING_TYPES.has(billingType)) return true;
  const official = entry.distribution?.category !== undefined
    ? entry.distribution.category === 'official'
    : entry.tier === 'official';
  return official && MEMBERSHIP_PLUGIN_IDS_PENDING_CATALOG_BILLING.has(entry.id);
}

export function isCodeMembershipPlan(userLevel: number, goodsVersion?: number): boolean {
  return userLevel > (goodsVersion === 2 ? 15 : 10);
}

export function pluginMembershipUpgradeUrl(): string {
  return `${currentKimiProfile().siteBase}/code/#pricing`;
}

export async function probePluginInstallMembership(
  fetchImpl: typeof fetch = fetch,
): Promise<PluginInstallMembershipState> {
  const auth = currentKimiManagedRuntimeAuth();
  const toolkit = new KimiOAuthToolkit({ homeDir: resolveKimiHome() });
  let token: string | undefined;
  try {
    token = await toolkit.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
  } catch {
    return { kind: 'signed-out' };
  }
  if (token === undefined) return { kind: 'signed-out' };
  const baseUrl = auth.baseUrl ?? currentKimiProfile().baseUrl;
  try {
    const result = await fetchManagedUserInfo(`${baseUrl.replace(/\/+$/, '')}/me`, token, {
      timeoutMs: USERINFO_TIMEOUT_MS,
      fetchImpl,
    });
    if (result.kind === 'error') {
      if (result.status === 401) return { kind: 'signed-out' };
      return { kind: 'signed-in', codeMember: true };
    }
    return {
      kind: 'signed-in',
      codeMember: isCodeMembershipPlan(result.userInfo.userLevel, result.userInfo.goodsVersion),
    };
  } catch {
    return { kind: 'signed-in', codeMember: true };
  }
}
