<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { QuotaResetCard } from '../../api/types';
import type { QuotaResetCardsController } from '../../composables/useQuotaResetCards';
import {
  extractQuotaResetPercent,
  formatQuotaResetCardRowTitle,
  formatQuotaResetTimestamp,
} from '@moonshot-ai/app-core/lib';
import { Button, Dialog, Icon, Spinner, Tooltip } from '@moonshot-ai/app-ui';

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
  <section class="sec qr-sec">
    <div class="qr-sec-head">
      <div class="qr-sec-title-wrap">
        <h3 class="sec-title qr-sec-title">{{ t('settings.quotaReset.title') }}</h3>
        <span
          v-if="controller.availableCards.value.length > 0"
          class="qr-sec-count"
        >
          {{ t('settings.quotaReset.availableCount', { count: controller.availableCards.value.length }) }}
        </span>
      </div>
      <button
        type="button"
        class="qr-history-link"
        data-settings-subpage-origin="quotaResetHistory"
        @click="emit('openHistory', $event.currentTarget)"
      >
        <span>{{ t('settings.quotaReset.historyLink') }}</span>
        <Icon name="chevron-right" size="sm" aria-hidden="true" />
      </button>
    </div>

    <div class="settings-group settings-group-divided">
      <div v-if="controller.loading.value" class="pu-row pu-state">
        <Spinner size="sm" />
      </div>

      <div v-else-if="controller.loadError.value !== null" class="pu-row pu-state">
        <span class="pu-error-text">{{ controller.loadError.value }}</span>
        <Button variant="secondary" size="xs" @click="void controller.reload()">
          {{ t('settings.quotaReset.retry') }}
        </Button>
      </div>

      <div
        v-else-if="controller.availableCards.value.length === 0"
        class="pu-row pu-state pu-empty"
      >
        {{ t('settings.quotaReset.emptyAvailable') }}
      </div>

      <div
        v-for="card in controller.availableCards.value"
        v-else
        :key="card.id"
        class="pu-row"
      >
        <span class="pu-main">
          <span class="pu-label">{{ rowTitle(card) }}</span>
          <span v-if="expireHint(card)" class="pu-hint">{{ expireHint(card) }}</span>
        </span>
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
      </div>
    </div>
  </section>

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

<style scoped src="@moonshot-ai/app-components/settings-common.css"></style>

<style scoped src="@moonshot-ai/app-components/plan-usage.css"></style>

<style scoped>
.qr-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.qr-sec-title-wrap {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}
.qr-sec-title {
  margin: 0;
}
.qr-sec-count {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.qr-history-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--duration-fast) var(--ease-out);
}
.qr-history-link:hover {
  color: var(--color-text);
}
.qr-history-link:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.pu-hint {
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
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}
.qr-no-quota-msg {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}
</style>
