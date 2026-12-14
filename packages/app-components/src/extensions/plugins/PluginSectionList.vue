<script setup lang="ts">
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import ExtensionGroupHeader from '../ExtensionGroupHeader.vue';
import PluginRow from './PluginRow.vue';
import type { PluginRowAttention } from './usePluginRowStates';

export interface PluginListSection {
  key: string;
  title: string;
  rows: readonly PluginViewModel[];
}

withDefaults(defineProps<{
  sections: readonly PluginListSection[];
  installed?: boolean;
  layout?: 'card' | 'flat' | 'grid';
  showCount?: boolean;
  showEmptyCustom?: boolean;
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
}>(), {
  layout: 'card',
  showCount: false,
  showEmptyCustom: false,
  attentionFor: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

function onRowAction(row: PluginViewModel, attention?: PluginRowAttention): void {
  if (attention?.openDetails) {
    emit('details', row);
    return;
  }
  attention?.run?.();
}
</script>

<template>
  <section
    v-for="section in sections"
    v-show="section.rows.length > 0 || (showEmptyCustom && section.key === 'custom')"
    :key="section.key"
    class="pp-section"
    :class="{
      'pp-installed-section': installed,
      'pp-section--grid': layout === 'grid',
      'pp-section--flat': layout === 'flat',
    }"
    :data-origin="installed ? section.key : undefined"
  >
    <ExtensionGroupHeader :title="section.title" :count="showCount ? section.rows.length : undefined" />
    <div
      v-if="layout === 'card'"
      class="settings-group settings-group-divided"
    >
      <PluginRow
        v-for="row in section.rows"
        :key="row.id"
        :row="row"
        @details="emit('details', row)"
        @installed="emit('installed', row)"
      />
    </div>
    <div
      v-else-if="section.rows.length > 0"
      class="pp-plain-list"
      :class="{ 'pp-plain-list--grid': layout === 'grid' }"
    >
      <PluginRow
        v-for="row in section.rows"
        :key="row.id"
        :row="row"
        flat
        :grid="layout === 'grid'"
        :dimmed="installed && row.installedPlugin !== undefined && !row.installedPlugin.enabled"
        :status-text="attentionFor?.(row)?.text"
        :status-tone="attentionFor?.(row)?.tone"
        :status-loading="attentionFor?.(row)?.loading"
        :authorized="attentionFor?.(row)?.authorized"
        :action-label="attentionFor?.(row)?.actionLabel"
        :action-tone="attentionFor?.(row)?.actionTone"
        :action-busy="attentionFor?.(row)?.busy"
        :authorization-url="attentionFor?.(row)?.authorizationUrl"
        :show-cancel="attentionFor?.(row)?.cancel !== undefined"
        @details="emit('details', row)"
        @installed="emit('installed', row)"
        @action="onRowAction(row, attentionFor?.(row))"
        @cancel-action="attentionFor?.(row)?.cancel?.()"
      />
    </div>
    <slot v-else name="empty" />
  </section>
</template>

<style scoped>
.pp-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.pp-section--grid {
  gap: 20px;
}

.pp-section--flat {
  gap: 6px;
}

.settings-group {
  overflow: hidden;
  border-radius: var(--radius-xl);
  background: var(--color-surface);
}

.settings-group.settings-group-divided > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.pp-plain-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.pp-plain-list--grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 32px;
}

.pp-plain-list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.pp-plain-list--grid > *:nth-child(2) {
  border-top: none;
}

@media (max-width: 960px) {
  .pp-plain-list--grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .pp-plain-list--grid > *:nth-child(2) {
    border-top: var(--p-hairline) solid var(--color-line);
  }
}
</style>
