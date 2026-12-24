import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { MANAGED_KIMI_CODE_PROVIDER_ID, type AppModel, type ManagedQuota } from '@moonshot-ai/app-core/api';
import { quotaUsageRows } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '@moonshot-ai/app-client/client';
import { authStore, modelsStore } from '@moonshot-ai/app-client/stores';
import { findModel } from './roleModels';
import { clockTime } from './threadPresentation';

const MANAGED_MODEL_PREFIX = 'kimi-code/';

export interface QuotaEnd {
  resetAt?: string;
}

export function quotaEnd(quota: ManagedQuota): QuotaEnd | undefined {
  const spent = quotaUsageRows(quota).filter(({ entry }) => entry.usedRatio >= 1);
  if (spent.length === 0) return undefined;
  const wallet = quota.extraUsage;
  const hasExtra = wallet !== null && wallet.balanceCents > 0
    && (!wallet.monthlyChargeLimitEnabled || wallet.monthlyUsedCents < wallet.monthlyChargeLimitCents);
  if (hasExtra) return undefined;
  const resets = spent.map(({ entry }) => entry.resetAt);
  if (resets.includes(undefined)) return {};
  return { resetAt: (resets as string[]).toSorted((a, b) => Date.parse(a) - Date.parse(b)).at(-1) };
}

export function useModelAvailability(models: () => readonly AppModel[]) {
  const { t, locale } = useI18n();
  const auth = authStore();
  const catalogue = modelsStore();
  const spent = ref<QuotaEnd>();

  async function refresh(): Promise<void> {
    if (!auth.signedIn) return;
    const result = await getClientApi().getUsage().catch(() => undefined);
    if (result?.kind === 'ok') spent.value = quotaEnd(result.quota);
  }

  function signedOut(provider: string): boolean {
    if (provider === MANAGED_KIMI_CODE_PROVIDER_ID) return auth.authChecked && !auth.signedIn;
    return catalogue.providers.find((item) => item.id === provider)?.status === 'unconfigured';
  }

  function problemOf(id: string): string | undefined {
    const model = findModel(id, models());
    if (model === undefined) {
      if (id.startsWith(MANAGED_MODEL_PREFIX) && signedOut(MANAGED_KIMI_CODE_PROVIDER_ID)) return t('projectDetails.roleModels.signedOut');
      return models().length === 0 ? undefined : t('projectDetails.roleModels.removed');
    }
    if (signedOut(model.provider)) return t('projectDetails.roleModels.signedOut');
    if (model.provider !== MANAGED_KIMI_CODE_PROVIDER_ID || spent.value === undefined) return undefined;
    const { resetAt } = spent.value;
    return resetAt === undefined
      ? t('projectDetails.roleModels.outOfQuota')
      : t('projectDetails.roleModels.outOfQuotaUntil', { time: clockTime(locale.value, resetAt) });
  }

  return { problemOf, signedOut, refresh };
}
