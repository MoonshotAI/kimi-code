<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import { Icon } from '@moonshot-ai/app-ui';
import { buildChangeTreeRows } from './changesNavigation';

const props = defineProps<{
  files: ChangeFileSummary[];
  currentPath: string | null;
}>();

const emit = defineEmits<{
  select: [path: string];
}>();

const { t } = useI18n();
const filter = ref('');
const rows = computed(() => buildChangeTreeRows(props.files, filter.value));

const STATUS_DOT: Record<ChangeFileSummary['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  conflicted: 'C',
  untracked: 'A',
};
</script>

<template>
  <aside class="ctree" :aria-label="t('diff.fileTree')">
    <div class="ctree-filter">
      <input
        v-model="filter"
        type="text"
        :placeholder="t('diff.filterFiles')"
        :aria-label="t('diff.filterFiles')"
        autocomplete="off"
      />
    </div>
    <div class="ctree-list">
      <template v-for="row in rows" :key="row.key">
        <div
          v-if="row.kind === 'dir'"
          class="ctree-row is-dir"
          :style="{ paddingLeft: `${10 + row.depth * 12}px` }"
          :title="row.label"
        >
          <Icon name="chevron-down" size="sm" />
          <span class="ctree-name">{{ row.label }}</span>
        </div>
        <button
          v-else
          type="button"
          class="ctree-row is-file"
          :class="{ 'is-current': currentPath === row.file!.path }"
          :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
          :title="row.file!.path"
          @click="emit('select', row.file!.path)"
        >
          <span class="ctree-dot" :class="`is-${STATUS_DOT[row.file!.status]}`" />
          <span class="ctree-name">{{ row.label }}</span>
          <span v-if="row.file!.additions !== null && row.file!.deletions !== null" class="ctree-cnt">
            <span v-if="row.file!.additions! > 0" class="ctree-add">+{{ row.file!.additions }}</span>
            <span v-if="row.file!.deletions! > 0" class="ctree-del">−{{ row.file!.deletions }}</span>
          </span>
        </button>
      </template>
      <div v-if="rows.length === 0" class="ctree-empty">{{ t('diff.noMatchingFiles') }}</div>
    </div>
  </aside>
</template>

<style scoped>
.ctree {
  width: 240px;
  flex: none;
  border-left: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.ctree-filter {
  padding: 8px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  flex: none;
}
.ctree-filter input {
  width: 100%;
  height: 28px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--color-text);
  padding: 0 8px;
  font: inherit;
  font-size: var(--text-xs);
  outline: none;
}
.ctree-filter input:focus {
  border-color: var(--color-accent);
}
.ctree-list {
  flex: 1;
  overflow: auto;
  padding: 4px 0 10px;
}
.ctree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding-right: 8px;
  font-size: var(--text-xs);
  width: 100%;
  text-align: left;
  color: var(--color-text);
}
button.ctree-row {
  border: none;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}
button.ctree-row:hover {
  background: var(--color-hover);
}
button.ctree-row.is-current {
  background: var(--color-fill-2, var(--color-hover));
}
.ctree-row.is-dir {
  color: var(--color-text-muted);
}
.ctree-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ctree-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.ctree-dot.is-M { background: var(--color-warning); }
.ctree-dot.is-A { background: var(--color-success); }
.ctree-dot.is-D,
.ctree-dot.is-C { background: var(--color-danger); }
.ctree-dot.is-R { background: var(--color-accent); }
.ctree-cnt {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  display: inline-flex;
  gap: 4px;
}
.ctree-add { color: var(--color-diff-add-fg); }
.ctree-del { color: var(--color-diff-del-fg); }
.ctree-empty {
  padding: 14px 12px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
</style>
