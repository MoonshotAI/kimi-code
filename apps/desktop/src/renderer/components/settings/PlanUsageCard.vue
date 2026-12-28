<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BoosterWallet, ManagedQuotaResult } from '../../api/types';
import {
  formatQuotaLabel,
  formatResetAt,
  moneyParts,
  monthlyBreakdown,
  quotaUsageRows,
  usagePercent,
  usageSeverity,
} from '../../core/lib';
import PlanUpgradeCard from '../../features/settings/PlanUpgradeCard.vue';
import {
  BlockState,
  SettingsRow,
  SettingsSection,
  UsageMeter,
  type UsageMeterSegment,
} from '../../features/settings/ui';
import { track } from '../../lib/track';

const props = defineProps<{
  onFetchUsage: () => Promise<ManagedQuotaResult>;
  active: boolean;
}>();

const { t, locale } = useI18n();

const loading = ref(true);
const result = ref<ManagedQuotaResult | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    result.value = await props.onFetchUsage();
  } finally {
    loading.value = false;
  }
}

onMounted(load);

const quota = computed(() => (result.value?.kind === 'ok' ? result.value.quota : null));
const wallet = computed<BoosterWallet | null>(() => quota.value?.extraUsage ?? null);
const usageRows = computed(() => (quota.value === null ? [] : quotaUsageRows(quota.value)));
const breakdown = computed(() => (quota.value === null ? null : monthlyBreakdown(quota.value)));
const hasUsageRows = computed(() => usageRows.value.length > 0);
const errorMessage = computed(() =>
  result.value?.kind === 'error' ? result.value.message : t('settings.planUsage.loadFailed'),
);

const isFreeAccountError = computed(
  () =>
    result.value?.kind === 'error' &&
    (result.value.status === 402 || result.value.status === 403),
);

const hasMonthlyLimit = computed(
  () => wallet.value !== null && wallet.value.monthlyChargeLimitEnabled && wallet.value.monthlyChargeLimitCents > 0,
);

const monthlySegments = computed<UsageMeterSegment[]>(() => {
  const split = breakdown.value;
  if (split === null) return [];
  return [
    {
      label: 'Kimi',
      ratio: split.kimiRatio,
      tone: 'primary',
      tooltip: t('settings.planUsage.segmentUsage', { name: 'Kimi', pct: usagePercent(split.kimiRatio) }),
    },
    {
      label: 'Code',
      ratio: split.codeRatio,
      tone: 'accent',
      tooltip: t('settings.planUsage.segmentUsage', { name: 'Code', pct: usagePercent(split.codeRatio) }),
    },
  ];
});

const usageBucket = computed<'ok' | 'warn' | 'danger' | null>(() => {
  if (quota.value === null) return null;
  const buckets = usageRows.value.map((row) => usageSeverity(row.entry.usedRatio));
  const w = wallet.value;
  if (w !== null && hasMonthlyLimit.value) {
    buckets.push(usageSeverity(w.monthlyUsedCents / w.monthlyChargeLimitCents));
  }
  if (buckets.length === 0) return null;
  if (buckets.includes('danger')) return 'danger';
  if (buckets.includes('warn')) return 'warn';
  return 'ok';
});

let viewTracked = false;
watch(
  [() => props.active, usageBucket],
  ([active, bucket]) => {
    if (!active || bucket === null || viewTracked) return;
    viewTracked = true;
    track('plan_usage_card_viewed', { usage_bucket: bucket });
  },
  { immediate: true },
);

function money(cents: number, currency: string): string {
  const parts = moneyParts(cents, currency);
  return `${parts.symbol}${parts.number}`;
}

function resetHint(resetAt: string | undefined): string {
  return resetAt === undefined ? '' : formatResetAt(resetAt, t, locale.value);
}

defineExpose({
  reload: load,
  isFreeAccountError,
});
</script>

<template>
  <PlanUpgradeCard v-if="isFreeAccountError" />
  <template v-else>
    <SettingsSection :title="t('settings.planUsage.title')">
      <BlockState v-if="loading" status="loading" />

      <BlockState
        v-else-if="quota === null"
        status="error"
        :title="errorMessage"
        :retry-label="t('settings.planUsage.retry')"
        @retry="load"
      />

      <BlockState v-else-if="!hasUsageRows" status="empty" :title="t('settings.planUsage.empty')" />

      <template v-else>
        <SettingsRow
          v-for="row in usageRows"
          :key="row.key"
          :lines="resetHint(row.entry.resetAt) ? 'two' : 'one'"
          :label="formatQuotaLabel(row.key, t)"
          :description="resetHint(row.entry.resetAt)"
        >
          <template #trail>
            <UsageMeter
              v-if="row.key === 'monthTotal' && breakdown !== null"
              :segments="monthlySegments"
              :value-text="t('settings.planUsage.usedPct', { pct: usagePercent(row.entry.usedRatio) })"
              :label="formatQuotaLabel(row.key, t)"
            />
            <UsageMeter
              v-else
              :ratio="row.entry.usedRatio"
              :value-text="t('settings.planUsage.usedPct', { pct: usagePercent(row.entry.usedRatio) })"
              :label="formatQuotaLabel(row.key, t)"
            />
          </template>
        </SettingsRow>
      </template>
    </SettingsSection>

    <SettingsSection v-if="wallet !== null" :title="t('settings.planUsage.boosterTitle')">
      <SettingsRow :label="t('settings.planUsage.monthlyUsed')">
        <template #trail>
          <UsageMeter
            v-if="hasMonthlyLimit"
            :ratio="wallet.monthlyUsedCents / wallet.monthlyChargeLimitCents"
            :value-text="`${money(wallet.monthlyUsedCents, wallet.currency)} / ${money(wallet.monthlyChargeLimitCents, wallet.currency)}`"
            :label="t('settings.planUsage.monthlyUsed')"
          />
          <span v-else class="pu-value">{{ money(wallet.monthlyUsedCents, wallet.currency) }}</span>
        </template>
      </SettingsRow>
      <SettingsRow :label="t('settings.planUsage.boosterLimit')">
        <template #trail>
          <span class="pu-value">
            <template v-if="hasMonthlyLimit">{{ money(wallet.monthlyChargeLimitCents, wallet.currency) }}</template>
            <template v-else>{{ t('settings.planUsage.unlimited') }}</template>
          </span>
        </template>
      </SettingsRow>
      <SettingsRow :label="t('settings.planUsage.boosterBalance')">
        <template #trail>
          <span class="pu-value">{{ money(wallet.balanceCents, wallet.currency) }}</span>
        </template>
      </SettingsRow>
    </SettingsSection>
  </template>
</template>

<style scoped>
.pu-value {
  flex: none;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
