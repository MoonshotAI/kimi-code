<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { QuotaResetCard } from '../../api/types';
import type { QuotaResetCardsController } from '../../composables/useQuotaResetCards';
import {
  formatQuotaResetCardRowTitle,
  formatQuotaResetTimestamp,
} from '@moonshot-ai/app-core/lib';
import { SettingsSubpage } from '@moonshot-ai/app-components';
import { Button, Spinner, StatusDot } from '@moonshot-ai/app-ui';

withDefaults(
  defineProps<{
    controller: QuotaResetCardsController;
    hideHeader?: boolean;
  }>(),
  {
    hideHeader: false,
  },
);

const emit = defineEmits<{
  back: [];
}>();

const { t } = useI18n();

function rowTitle(card: QuotaResetCard): string {
  return formatQuotaResetCardRowTitle(card.cardName, t);
}

function historyHint(card: QuotaResetCard): string {
  if (card.status === 'used') {
    const time = formatQuotaResetTimestamp(card.usedAt ?? card.expiredAt);
    return time === '' ? '' : t('settings.quotaReset.usedAt', { time });
  }
  const time = formatQuotaResetTimestamp(card.expiredAt);
  return time === '' ? '' : t('settings.quotaReset.expiredAt', { time });
}

function statusLabel(card: QuotaResetCard): string {
  return card.status === 'used'
    ? t('settings.quotaReset.statusUsed')
    : t('settings.quotaReset.statusExpired');
}
</script>

<template>
  <component
    :is="hideHeader ? 'div' : SettingsSubpage"
    v-bind="
      hideHeader
        ? {}
        : {
            parentTitle: t('settings.tabs.account'),
            title: t('settings.quotaReset.historyTitle'),
          }
    "
    @back="emit('back')"
  >
    <div v-if="controller.loading.value" class="settings-group">
      <div class="pu-row pu-state">
        <Spinner size="sm" />
      </div>
    </div>

    <div v-else-if="controller.loadError.value !== null" class="settings-group">
      <div class="pu-row pu-state">
        <span class="pu-error-text">{{ controller.loadError.value }}</span>
        <Button variant="secondary" size="xs" @click="void controller.reload()">
          {{ t('settings.quotaReset.retry') }}
        </Button>
      </div>
    </div>

    <p
      v-else-if="controller.historyCards.value.length === 0"
      class="qr-history-empty"
    >
      {{ t('settings.quotaReset.emptyHistory') }}
    </p>

    <template v-else>
      <div class="settings-group settings-group-divided">
        <div
          v-for="card in controller.historyCards.value"
          :key="card.id"
          class="pu-row"
        >
          <span class="pu-main">
            <span class="pu-label">{{ rowTitle(card) }}</span>
            <span v-if="historyHint(card)" class="pu-hint">{{ historyHint(card) }}</span>
          </span>
          <span class="qr-history-status">
            <StatusDot status="idle" size="sm" />
            <span>{{ statusLabel(card) }}</span>
          </span>
        </div>
      </div>

      <div v-if="controller.nextPageToken.value !== undefined" class="qr-history-more">
        <Button
          variant="secondary"
          size="xs"
          :loading="controller.loadingMoreHistory.value"
          @click="void controller.loadMoreHistory()"
        >
          {{ t('settings.quotaReset.loadMore') }}
        </Button>
      </div>

      <p class="qr-history-footer">{{ t('settings.quotaReset.historyFooter') }}</p>
    </template>
  </component>
</template>

<style scoped src="@moonshot-ai/app-components/settings-common.css"></style>

<style scoped src="@moonshot-ai/app-components/plan-usage.css"></style>

<style scoped>
.pu-hint {
  font-variant-numeric: tabular-nums;
}
.qr-history-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  white-space: nowrap;
}
.qr-history-empty {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text-faint);
}
.qr-history-more {
  display: flex;
  justify-content: center;
  margin-top: var(--space-3);
}
.qr-history-footer {
  margin: var(--space-3) 0 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
</style>
