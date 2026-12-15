import { resolveKimiHome } from '@moonshot-ai/kimi-code-sdk/lite';
import {
  fetchManagedUserInfo,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthUnauthorizedError,
} from '@moonshot-ai/kimi-code-account';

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

function normalizedBillingType(billing: unknown): string {
  const raw =
    typeof billing === 'object' && billing !== null && 'type' in billing
      ? (billing as { type?: unknown }).type
      : billing;
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isMembershipCreditPluginEntry(
  entry: Pick<PluginMarketplaceEntry, 'id' | 'billing' | 'tier' | 'distribution'>,
): boolean {
  const billing = normalizedBillingType(entry.billing);
  if (billing === 'free') return false;
  if (MEMBERSHIP_BILLING_TYPES.has(billing)) return true;
  const category = entry.distribution?.category ?? entry.tier;
  return category === 'official' && MEMBERSHIP_PLUGIN_IDS_PENDING_CATALOG_BILLING.has(entry.id);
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
  let refreshUnavailable = false;
  try {
    token = await toolkit.ensureFresh(KIMI_CODE_PROVIDER_NAME, { oauthRef: auth.oauthRef });
  } catch (error) {
    if (error instanceof OAuthUnauthorizedError) return { kind: 'signed-out' };
    refreshUnavailable = true;
    try {
      token = await toolkit.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME, auth.oauthRef);
    } catch {
      return { kind: 'signed-out' };
    }
  }
  if (token === undefined) return { kind: 'signed-out' };
  const baseUrl = auth.baseUrl ?? currentKimiProfile().baseUrl;
  try {
    const result = await fetchManagedUserInfo(`${baseUrl.replace(/\/+$/, '')}/me`, token, {
      timeoutMs: USERINFO_TIMEOUT_MS,
      fetchImpl,
    });
    if (result.kind === 'error') {
      if (result.status === 401) {
        return refreshUnavailable
          ? { kind: 'signed-in', codeMember: true }
          : { kind: 'signed-out' };
      }
      if (result.status === 402) return { kind: 'signed-in', codeMember: false };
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
