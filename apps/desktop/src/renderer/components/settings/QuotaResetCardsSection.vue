<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { QuotaResetCard } from '../../api/types';
import type { QuotaResetCardsController } from '../../composables/useQuotaResetCards';
import {
  extractQuotaResetPercent,
  formatQuotaResetCardRowTitle,
  formatQuotaResetTimestamp,
} from '../../core/lib';
import { BlockState, SettingsRow, SettingsSection } from '../../features/settings/ui';
import { Button, Dialog, Icon, Link, Tooltip } from '../../ui';

const props = withDefaults(
  defineProps<{
    controller: QuotaResetCardsController;
    planUnsupported?: boolean;
  }>(),
  {
    planUnsupported: false,
  },
);

const emit = defineEmits<{
  openHistory: [origin: EventTarget | null];
}>();

const { t } = useI18n();

const isPlanUnsupported = computed(
  () => props.planUnsupported || props.controller.eligibilityUnsupported.value,
);

const availableDescription = computed(() =>
  props.controller.availableCards.value.length > 0
    ? t('settings.quotaReset.availableCount', { count: props.controller.availableCards.value.length })
    : undefined,
);

const confirmCard = computed(() => props.controller.confirmCard.value);
const noQuotaCard = computed(() => props.controller.noQuotaCard.value);
const submittingUse = computed(() => props.controller.submittingUse.value);

const confirmTitle = computed(() =>
  confirmCard.value === null
    ? ''
    : t('settings.quotaReset.confirmTitle', {
        name: formatQuotaResetCardRowTitle(confirmCard.value.cardName, t),
      }),
);

const noQuotaTitle = computed(() =>
  noQuotaCard.value === null
    ? ''
    : t('settings.quotaReset.confirmTitle', {
        name: formatQuotaResetCardRowTitle(noQuotaCard.value.cardName, t),
      }),
);

const confirmMonthlyRule = computed(() => {
  if (confirmCard.value === null) return '';
  const pct = extractQuotaResetPercent(confirmCard.value.cardName);
  return pct !== null
    ? t('settings.quotaReset.ruleMonthly', { pct })
    : t('settings.quotaReset.ruleMonthlyFallback');
});

function rowTitle(card: QuotaResetCard): string {
  return formatQuotaResetCardRowTitle(card.cardName, t);
}

function expireHint(card: QuotaResetCard): string {
  const formatted = formatQuotaResetTimestamp(card.expiredAt);
  return formatted === '' ? '' : t('settings.quotaReset.expireAt', { time: formatted });
}

function onConfirmOpenChange(open: boolean): void {
  if (!open) props.controller.dismissConfirm();
}

function onNoQuotaOpenChange(open: boolean): void {
  if (!open) props.controller.dismissNoQuota();
}
</script>

<template>
  <SettingsSection
    class="qr-sec"
    :title="t('settings.quotaReset.title')"
    :description="availableDescription"
  >
    <template #action>
      <Link
        variant="muted"
        class="qr-history-link"
        data-settings-subpage-origin="quotaResetHistory"
        @click="emit('openHistory', $event.currentTarget)"
      >
        <span>{{ t('settings.quotaReset.historyLink') }}</span>
        <Icon name="chevron-right" size="sm" aria-hidden="true" />
      </Link>
    </template>

    <BlockState v-if="controller.loading.value" state="loading" />

    <BlockState
      v-else-if="controller.loadError.value !== null"
      state="error"
      :title="controller.loadError.value"
      :retry-label="t('settings.quotaReset.retry')"
      @retry="void controller.reload()"
    />

    <BlockState
      v-else-if="controller.availableCards.value.length === 0"
      state="empty"
      :title="t('settings.quotaReset.emptyAvailable')"
    />

    <template v-else>
      <SettingsRow
        v-for="card in controller.availableCards.value"
        :key="card.id"
        :variant="expireHint(card) ? 'two-line' : 'one-line'"
        :label="rowTitle(card)"
        :description="expireHint(card)"
      >
        <template #trail>
          <Tooltip
            v-if="isPlanUnsupported"
            :text="t('settings.quotaReset.planUnsupportedTooltip')"
            placement="left"
            arrow
          >
            <span class="qr-disabled-btn-wrap" tabindex="0">
              <Button variant="secondary" size="xs" disabled>
                {{ t('settings.quotaReset.useAction') }}
              </Button>
            </span>
          </Tooltip>
          <Button
            v-else
            variant="secondary"
            size="xs"
            :loading="controller.checkingCardId.value === card.id"
            :disabled="
              controller.checkingCardId.value !== null &&
              controller.checkingCardId.value !== card.id
            "
            @click="void controller.requestUseCard(card)"
          >
            {{ t('settings.quotaReset.useAction') }}
          </Button>
        </template>
      </SettingsRow>
    </template>
  </SettingsSection>

  <Dialog
    :open="confirmCard !== null"
    :title="confirmTitle"
    size="md"
    height="auto"
    hide-close
    :close-on-esc="!submittingUse"
    :close-on-overlay="!submittingUse"
    initial-focus=".qr-confirm-submit"
    @update:open="onConfirmOpenChange"
  >
    <ul class="qr-confirm-rules">
      <li>{{ confirmMonthlyRule }}</li>
      <li>{{ t('settings.quotaReset.ruleWindows') }}</li>
      <li>{{ t('settings.quotaReset.ruleSchedule') }}</li>
    </ul>
    <template #foot>
      <Button
        class="qr-confirm-cancel"
        variant="secondary"
        :disabled="submittingUse"
        @click="controller.dismissConfirm()"
      >
        {{ t('common.cancel') }}
      </Button>
      <Button
        class="qr-confirm-submit"
        variant="primary"
        :loading="submittingUse"
        @click="void controller.confirmUseCard()"
      >
        {{ t('common.confirm') }}
      </Button>
    </template>
  </Dialog>

  <Dialog
    :open="noQuotaCard !== null"
    :title="noQuotaTitle"
    size="md"
    height="auto"
    hide-close
    initial-focus=".qr-no-quota-ack"
    @update:open="onNoQuotaOpenChange"
  >
    <p class="qr-no-quota-msg">{{ t('settings.quotaReset.noQuotaUsedMessage') }}</p>
    <template #foot>
      <Button
        class="qr-no-quota-ack"
        variant="secondary"
        @click="controller.dismissNoQuota()"
      >
        {{ t('settings.quotaReset.gotIt') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.qr-history-link {
  gap: var(--space-05);
  font-size: var(--text-xs);
  line-height: 18px;
}
.qr-sec :deep(.settings-row__hint) {
  font-variant-numeric: tabular-nums;
}
.qr-disabled-btn-wrap {
  display: inline-flex;
  border-radius: var(--radius-md);
}
.qr-disabled-btn-wrap:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.qr-disabled-btn-wrap :deep(.ui-button:disabled) {
  pointer-events: none;
}
.qr-confirm-rules {
  margin: 0;
  padding-inline-start: 18px;
  list-style-type: disc;
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}
.qr-no-quota-msg {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}
</style>
