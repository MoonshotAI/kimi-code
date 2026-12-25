<script setup lang="ts">
import { ShowMoreRow } from '../../ui';
import { computed } from 'vue';
import type {
  PluginViewModel,
  PluginRowAttention,
  SectionExpansion,
  SectionExpansionView,
} from '../../client/composables';
import GroupHeader from './GroupHeader.vue';
import PluginRow from './PluginRow.vue';

export interface PluginListSection {
  key: string;
  title: string;
  rows: readonly PluginViewModel[];
}

const props = withDefaults(defineProps<{
  sections: readonly PluginListSection[];
  installed?: boolean;
  layout?: 'card' | 'flat' | 'grid' | 'list';
  highlight?: string;
  showEmptyCustom?: boolean;
  attentionFor?: (row: PluginViewModel) => PluginRowAttention | undefined;
  expansion?: SectionExpansion;
}>(), {
  layout: 'card',
  highlight: '',
  showEmptyCustom: false,
  attentionFor: undefined,
  expansion: undefined,
});

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();

const sectionViews = computed(() =>
  props.sections.map((section) => ({
    section,
    view: props.expansion?.view(section.key, section.rows) ?? {
      rows: section.rows,
      hiddenCount: 0,
      expanded: false,
      collapsible: false,
    } satisfies SectionExpansionView<PluginViewModel>,
  })),
);

function onRowAction(attention?: PluginRowAttention): void {
  attention?.run?.();
}
</script>

<template>
  <section
    v-for="{ section, view } in sectionViews"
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
    <GroupHeader v-if="section.title" :title="section.title" />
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
        v-for="row in view.rows"
        :key="row.id"
        :row="row"
        flat
        :grid="layout === 'grid'"
        :marketplace="layout === 'grid' || layout === 'list'"
        :highlight="highlight"
        :status-badge="attentionFor?.(row)?.badge"
        :action-label="attentionFor?.(row)?.actionLabel"
        :action-busy="attentionFor?.(row)?.busy"
        :authorization-url="attentionFor?.(row)?.authorizationUrl"
        :show-cancel="attentionFor?.(row)?.cancel !== undefined"
        @details="emit('details', row)"
        @installed="emit('installed', row)"
        @action="onRowAction(attentionFor?.(row))"
        @cancel-action="attentionFor?.(row)?.cancel?.()"
      />
      <ShowMoreRow
        v-if="view.collapsible"
        class="pp-show-more"
        :expanded="view.expanded"
        :count="view.hiddenCount"
        @toggle="expansion?.toggle(section.key)"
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

.pp-plain-list > * + *:not(.pp-show-more) {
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
