<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button } from '../../ui';
import HistoryRow from './HistoryRow.vue';
import RowContent, { type RowRenderer } from './transcriptRowContent';

defineProps<{
  item: unknown;
  index: number;
  count: number;
  state: Map<string, unknown>;
  navigable: boolean;
  revision?: string;
  render: RowRenderer;
  navigate: (index: number) => void;
}>();

const { t } = useI18n();
</script>

<template>
  <HistoryRow :state="state" role="listitem" :aria-posinset="index + 1" :aria-setsize="count" tabindex="-1">
    <Button v-if="navigable && index > 0" class="history-navigation history-previous" variant="secondary" size="xs" @click="navigate(index - 1)">{{ t('conversation.historyPrevious') }}</Button>
    <RowContent :item="item" :index="index" :revision="revision" :render="render" />
    <Button v-if="navigable && index < count - 1" class="history-navigation history-next" variant="secondary" size="xs" @click="navigate(index + 1)">{{ t('conversation.historyNext') }}</Button>
  </HistoryRow>
</template>

<style scoped>
.history-navigation { position: absolute; inset-inline-start: var(--space-1); z-index: var(--z-raised); user-select: none; }
.history-previous { top: var(--space-1); }
.history-next { bottom: var(--space-1); }
.history-navigation:not(:focus) { width: 1px; height: 1px; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
