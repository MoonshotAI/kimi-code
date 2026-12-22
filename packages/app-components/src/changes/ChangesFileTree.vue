<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import { Icon, Input } from '@moonshot-ai/app-ui';
import { buildChangeTreeRows, type ChangeTreeRow } from './changesNavigation';
import { isOnScreen, useSlide } from './changesMotion';

const props = defineProps<{
  files: ChangeFileSummary[];
  currentPath: string | null;
  collapsedDirs: ReadonlySet<string>;
}>();

const filter = defineModel<string>('filter', { default: '' });

const emit = defineEmits<{
  select: [path: string];
  toggleDir: [path: string, collapsed: boolean];
}>();

const { t } = useI18n();
const filterRef = ref<InstanceType<typeof Input>>();
defineExpose({ focusFilter: () => filterRef.value?.el?.focus({ preventScroll: true }) });
const rows = computed(() => buildChangeTreeRows(props.files, filter.value, props.collapsedDirs));
const listRef = ref<HTMLElement>();

const slide = useSlide({ kind: 'height', fade: true, skip: (el) => filter.value.trim() !== '' || !isOnScreen(el) });
const rowSlide = {
  ...slide,
  onLeave(el: Element, done: () => void): void {
    (el as HTMLElement).inert = true;
    slide.onLeave(el, done);
  },
};

function toggleDir(row: ChangeTreeRow): void {
  if (filter.value.trim() === '') emit('toggleDir', row.path, row.expanded === true);
}

function onTreeKeydown(event: KeyboardEvent): void {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const items = [...(listRef.value?.querySelectorAll<HTMLElement>('.ctree-row:not([inert])') ?? [])];
  const index = items.indexOf(event.target as HTMLElement);
  const row = rows.value[index];
  if (!row) return;
  if (event.key === 'ArrowDown') items[index + 1]?.focus();
  else if (event.key === 'ArrowUp') items[index - 1]?.focus();
  else if (event.key === 'ArrowRight' && row.kind === 'dir') {
    if (row.expanded) items[index + 1]?.focus();
    else toggleDir(row);
  } else if (event.key === 'ArrowLeft') {
    if (row.kind === 'dir' && row.expanded && filter.value.trim() === '') toggleDir(row);
    else items[rows.value.findLastIndex((item, i) => i < index && item.depth < row.depth)]?.focus();
  } else return;
  event.preventDefault();
}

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
      <Input
        ref="filterRef"
        v-model="filter"
        size="xs"
        :placeholder="t('diff.filterFiles')"
        :aria-label="t('diff.filterFiles')"
        autocomplete="off"
      />
    </div>
    <div ref="listRef" class="ctree-list" @keydown="onTreeKeydown">
      <TransitionGroup v-bind="rowSlide">
        <template v-for="row in rows" :key="row.key">
          <button
            v-if="row.kind === 'dir'"
            type="button"
            class="ctree-row is-dir"
            :style="{ paddingLeft: `${10 + row.depth * 12}px` }"
            :data-tip="row.path"
            data-tip-when="cut"
            :aria-expanded="row.expanded"
            @click="toggleDir(row)"
          >
            <Icon name="chevron-down" size="sm" />
            <span class="ctree-name">{{ row.label }}</span>
          </button>
          <button
            v-else
            type="button"
            class="ctree-row is-file"
            :class="{ 'is-current': currentPath === row.file!.path }"
            :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
            :data-tip="row.file!.path"
            data-tip-when="cut"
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
      </TransitionGroup>
      <div v-if="rows.length === 0" class="ctree-empty">{{ t('diff.noMatchingFiles') }}</div>
    </div>
  </aside>
</template>

<style scoped>
.ctree {
  flex: 1;
  min-width: 0;
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.ctree-filter {
  padding: 8px;
  border-bottom: 1px solid var(--color-line);
  flex: none;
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
  background: var(--color-selected);
}
.ctree-row.is-dir {
  color: var(--color-text-muted);
}
.ctree-row.is-dir :deep(svg) {
  flex: none;
  transition: transform var(--duration-fast) var(--ease-out);
}
.ctree-row.is-dir[aria-expanded='false'] :deep(svg) {
  transform: rotate(-90deg);
}
button.ctree-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 1px var(--color-accent);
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
  flex: none;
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
