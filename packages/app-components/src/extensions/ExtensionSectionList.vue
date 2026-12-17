<script setup lang="ts" generic="T">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import ExtensionGroupHeader from './ExtensionGroupHeader.vue';
import ExtensionSearchEmpty from './ExtensionSearchEmpty.vue';
import './extensionsRow.css';

export interface ExtensionSection<T> {
  key: string;
  title: string;
  rows: readonly T[];
  showEmpty?: boolean;
}

const props = withDefaults(defineProps<{
  sections: readonly ExtensionSection<T>[];
  rowKey: (row: T) => string;
  emptyCustomText?: string;
  emptyCustomHint?: string;
  searching?: boolean;
  searchQuery?: string;
  searchTitle?: string;
  searchTarget?: string;
  searchHint?: string;
  groupAttr?: string;
}>(), {
  emptyCustomText: undefined,
  emptyCustomHint: undefined,
  searching: false,
  searchQuery: '',
  searchTitle: undefined,
  searchTarget: '',
  searchHint: undefined,
  groupAttr: undefined,
});

const { t } = useI18n();
const visibleSections = computed(() =>
  props.searching
    ? props.sections.filter((section) => section.rows.length > 0)
    : props.sections.filter((section) => section.showEmpty || section.rows.length > 0),
);
const hasVisibleRows = computed(() => visibleSections.value.some((section) => section.rows.length > 0));
</script>

<template>
  <div class="ext-sections">
    <section
      v-for="section in visibleSections"
      :key="section.key"
      class="ext-section"
      v-bind="groupAttr !== undefined ? { [groupAttr]: section.key } : {}"
    >
      <ExtensionGroupHeader :title="section.title" />
      <div v-if="section.rows.length === 0" class="ext-inline-empty">
        <p class="ext-inline-empty__title">{{ emptyCustomText }}</p>
        <p v-if="emptyCustomHint" class="ext-inline-empty__hint">{{ emptyCustomHint }}</p>
      </div>
      <div v-else class="ext-list">
        <template v-for="row in section.rows" :key="rowKey(row)">
          <slot name="row" :row="row" />
        </template>
      </div>
    </section>

    <ExtensionSearchEmpty
      v-if="searching && !hasVisibleRows"
      :query="searchQuery"
      :title="searchTitle"
      :target="searchTarget"
      :hint="searchHint ?? t('extensions.searchEmptyScopedHint')"
    />
  </div>
</template>

<style scoped>
.ext-sections {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding-top: 8px;
}

.ext-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ext-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.ext-list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}
</style>
