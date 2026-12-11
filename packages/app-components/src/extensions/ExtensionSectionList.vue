<script setup lang="ts" generic="T">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';
import ExtensionGroupHeader from './ExtensionGroupHeader.vue';
import ExtensionSearchEmpty from './ExtensionSearchEmpty.vue';

export interface ExtensionSection<T> {
  key: string;
  title: string;
  rows: readonly T[];
  showEmpty?: boolean;
}

const props = withDefaults(defineProps<{
  sections: readonly ExtensionSection<T>[];
  rowKey: (row: T) => string;
  emptyCustomText: string;
  emptyCustomAction?: string;
  searching?: boolean;
  searchQuery?: string;
  searchTarget?: string;
  groupAttr?: string;
}>(), {
  emptyCustomAction: undefined,
  searching: false,
  searchQuery: '',
  searchTarget: '',
  groupAttr: undefined,
});

const emit = defineEmits<{ emptyAction: [] }>();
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
      <ExtensionGroupHeader :title="section.title" :count="section.rows.length" />
      <div v-if="section.rows.length === 0" class="ext-section__empty">
        <span class="ext-section__empty-text">{{ emptyCustomText }}</span>
        <Button
          v-if="emptyCustomAction"
          size="xs"
          variant="secondary"
          @click="emit('emptyAction')"
        >
          {{ emptyCustomAction }}
        </Button>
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
      :target="searchTarget"
      :hint="t('extensions.searchEmptyScopedHint')"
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

.ext-section__empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 50px;
  margin: 0;
  padding: 12px 0;
  border-top: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}

.ext-section__empty-text {
  min-width: 0;
  color: var(--color-text-faint);
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.ext-list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}
</style>
