<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { QuotaResetCard } from '../../api/types';
import type { QuotaResetCardsController } from '../../composables/useQuotaResetCards';
import {
  formatQuotaResetCardRowTitle,
  formatQuotaResetTimestamp,
} from '../../core/lib';
import SettingsSubpage from '../../features/settings/SettingsSubpage.vue';
import { BlockState, SettingsRow, SettingsSection, StatusLabel } from '../../features/settings/ui';
import { Button } from '../../ui';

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
            dense: true,
          }
    "
    @back="emit('back')"
  >
    <BlockState v-if="controller.loading.value" status="loading" />

    <BlockState
      v-else-if="controller.loadError.value !== null"
      status="error"
      :title="controller.loadError.value"
      :retry-label="t('settings.quotaReset.retry')"
      @retry="void controller.reload()"
    />

    <BlockState
      v-else-if="controller.historyCards.value.length === 0"
      status="empty"
      inline
      :title="t('settings.quotaReset.emptyHistory')"
    />

    <template v-else>
      <SettingsSection class="qr-history-list">
        <SettingsRow
          v-for="card in controller.historyCards.value"
          :key="card.id"
          :lines="historyHint(card) ? 'two' : 'one'"
          :label="rowTitle(card)"
          :description="historyHint(card)"
        >
          <template #trail>
            <StatusLabel status="muted" :label="statusLabel(card)" />
          </template>
        </SettingsRow>
      </SettingsSection>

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

<style scoped>
.qr-history-list :deep(.settings-row__hint) {
  font-variant-numeric: tabular-nums;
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
