<script lang="ts">
export interface BranchSelectRow {
  key: string;
  name: string;
  selected: boolean;
  /** A second line under the name, such as what the row adds. */
  description?: string;
  remote?: string;
  /** Marks the branch icon with a dot, as for the main directory's local changes. */
  dot?: boolean;
  /** The `data-row` value; the branch name when left out. */
  dataRow?: string;
}

export interface BranchSelectGroup {
  key: string;
  /** Group heading; a group without one shows its rows only. */
  label?: string;
  rows: BranchSelectRow[];
}

/** Rows drawn at first and added each time the list nears its end; search always covers every branch. */
export const BRANCH_ROWS_PAGE = 150;

export function matchesBranchQuery(query: string, name: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length === 0 || name.toLowerCase().includes(needle);
}
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { useIsMobile } from '../../client/composables';
import { Icon, isImeKeyEvent, MenuItem, MenuSearch, StatusDot, menuNavigationIndex } from '../../ui';

const props = defineProps<{
  groups: BranchSelectGroup[];
  label: string;
  placeholder: string;
  emptyText: string;
}>();

const emit = defineEmits<{
  select: [row: BranchSelectRow];
}>();

const query = defineModel<string>('query', { default: '' });
const isMobile = useIsMobile();

const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const listRef = ref<HTMLElement | null>(null);
const fadeTop = ref(false);
const fadeBottom = ref(false);

const rows = computed<BranchSelectRow[]>(() => props.groups.flatMap((group) => group.rows));
const activeIndex = ref(rows.value.findIndex((row) => row.selected));
const limit = ref(activeIndex.value < BRANCH_ROWS_PAGE ? BRANCH_ROWS_PAGE : activeIndex.value + BRANCH_ROWS_PAGE);

interface ShownGroup {
  key: string;
  label?: string;
  rows: { row: BranchSelectRow; index: number }[];
}

const shownGroups = computed<ShownGroup[]>(() => {
  const result: ShownGroup[] = [];
  let index = 0;
  for (const group of props.groups) {
    if (index >= limit.value) break;
    const shown: ShownGroup['rows'] = [];
    for (const row of group.rows) {
      if (index < limit.value) shown.push({ row, index });
      index += 1;
    }
    if (shown.length > 0) result.push({ key: group.key, label: group.label, rows: shown });
  }
  return result;
});

const baseId = useId();
const listId = `${baseId}-list`;

function rowId(index: number): string {
  return `${baseId}-option-${index}`;
}

const activeDescendant = computed(() => (activeIndex.value >= 0 && activeIndex.value < rows.value.length ? rowId(activeIndex.value) : undefined));

function showMore(): void {
  const el = listRef.value;
  if (el === null || limit.value >= rows.value.length) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < Math.max(el.clientHeight, 200)) limit.value += BRANCH_ROWS_PAGE;
}

function updateFades(): void {
  const el = listRef.value;
  if (el === null) {
    fadeTop.value = false;
    fadeBottom.value = false;
    return;
  }
  fadeTop.value = el.scrollTop > 1;
  fadeBottom.value = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

function onScroll(): void {
  updateFades();
  showMore();
}

function revealActive(): void {
  const list = listRef.value;
  const row =
    list?.querySelector<HTMLElement>('.wsb-row.is-active') ??
    list?.querySelector<HTMLElement>('.wsb-row[aria-selected="true"]');
  row?.scrollIntoView?.({ block: 'nearest' });
}

onMounted(async () => {
  await nextTick();
  if (!isMobile.value) searchRef.value?.focus();
  revealActive();
  updateFades();
});

watch(query, () => {
  limit.value = BRANCH_ROWS_PAGE;
  activeIndex.value = rows.value.length > 0 ? 0 : -1;
});

watch(rows, () => {
  if (activeIndex.value >= rows.value.length) activeIndex.value = rows.value.length - 1;
  void nextTick(updateFades);
});

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || isImeKeyEvent(event)) return;
  event.preventDefault();
  const row = rows.value[activeIndex.value];
  if (row !== undefined) emit('select', row);
}

function onSearchNavigate(key: 'ArrowDown' | 'ArrowUp'): void {
  const next = menuNavigationIndex(key, false, activeIndex.value, rows.value.length);
  if (next === null) return;
  activeIndex.value = next;
  if (next >= limit.value) limit.value = next + 1 + BRANCH_ROWS_PAGE;
  void nextTick(revealActive);
}

/** Arrow keys anywhere in the panel move through the rows and bring focus back to the search. */
function onPanelKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
  event.preventDefault();
  onSearchNavigate(event.key);
  searchRef.value?.focus();
}

defineExpose({ onPanelKeydown });
</script>

<template>
  <MenuSearch
    ref="searchRef"
    v-model="query"
    class="wsb-search"
    :divider="!isMobile"
    :placeholder="placeholder"
    :active-descendant="activeDescendant"
    :controls="listId"
    @keydown="onSearchKeydown"
    @navigate="onSearchNavigate"
  />
  <div
    :id="listId"
    ref="listRef"
    class="wsb-list"
    :class="{ 'fade-top': fadeTop, 'fade-bottom': fadeBottom }"
    role="listbox"
    :aria-label="label"
    @scroll.passive="onScroll"
  >
    <div v-if="rows.length === 0" class="wsb-empty">{{ emptyText }}</div>
    <div
      v-for="group in shownGroups"
      :key="group.key"
      role="group"
      :aria-labelledby="group.label === undefined ? undefined : `${baseId}-${group.key}`"
    >
      <div v-if="group.label !== undefined" :id="`${baseId}-${group.key}`" class="wsb-group">{{ group.label }}</div>
      <MenuItem
        v-for="{ row, index } in group.rows"
        :id="rowId(index)"
        :key="row.key"
        class="wsb-row"
        :class="{ 'has-desc': row.description !== undefined }"
        role="option"
        tabindex="-1"
        :selected="row.selected"
        :active="!isMobile && activeIndex === index"
        :data-row="row.dataRow ?? row.name"
        @mousemove="activeIndex = index"
        @click.stop="emit('select', row)"
      >
        <template #icon>
          <span class="wsb-glyph">
            <Icon name="worktree-branch" size="md" />
            <StatusDot v-if="row.dot" class="wsb-dot" status="unread" size="sm" />
          </span>
        </template>
        <span class="wsb-row-text">
          <span class="wsb-row-name">{{ row.name }}</span>
          <span v-if="row.description !== undefined" class="wsb-row-desc">{{ row.description }}</span>
        </span>
        <span v-if="row.remote" class="wsb-row-remote" data-remote>{{ row.remote }}</span>
      </MenuItem>
    </div>
  </div>
</template>

<style scoped>
.wsb-glyph {
  position: relative;
  display: inline-flex;
  flex: none;
  line-height: 0;
}
.wsb-dot {
  position: absolute;
  top: calc(-1 * var(--space-05));
  right: calc(-1 * var(--space-05));
}
.wsb-list {
  --wsb-row-h: 30px;
  flex: 0 1 auto;
  min-height: 0;
  max-height: calc(var(--wsb-row-h) * 9.5);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.wsb-list.fade-top {
  mask-image: linear-gradient(to bottom, transparent, black var(--menu-scroll-fade));
}
.wsb-list.fade-bottom {
  mask-image: linear-gradient(to top, transparent, black var(--menu-scroll-fade));
}
.wsb-list.fade-top.fade-bottom {
  mask-image: linear-gradient(
    to bottom,
    transparent,
    black var(--menu-scroll-fade),
    black calc(100% - var(--menu-scroll-fade)),
    transparent
  );
}
.wsb-empty {
  padding: var(--space-3) var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  text-align: center;
  user-select: none;
}
.wsb-group {
  padding: var(--space-2) var(--space-2) var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-section-label);
  user-select: none;
}
.wsb-row {
  min-height: var(--wsb-row-h);
}
.wsb-row.ui-menu-item.has-desc {
  align-items: flex-start;
}
.wsb-row.has-desc > .wsb-glyph,
.wsb-row.has-desc > :deep(.ui-menu-item__check) {
  margin-top: calc((var(--text-base) * var(--leading-normal) - var(--p-ic-md)) / 2);
}
.wsb-row-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.wsb-row-name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wsb-row-desc {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  overflow-wrap: anywhere;
}
.wsb-row-remote {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 40%;
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  text-overflow: ellipsis;
  white-space: nowrap;
}
:global(.cp-panel.wsb-panel) {
  width: min(320px, calc(100vw - var(--space-8)));
  overflow: hidden;
}
:global(.cp-sheet.wsb-panel .wsb-search) {
  flex: none;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
}
:global(.cp-sheet.wsb-panel .wsb-search:focus-within) {
  border-color: var(--color-line-strong);
  background: var(--color-surface-raised);
}
:global(.cp-sheet.wsb-panel .wsb-search__input) {
  font-size: 16px;
  line-height: 24px;
}
:global(.cp-sheet.wsb-panel .wsb-list) {
  --wsb-row-h: 44px;
  flex: 0 1 auto;
  min-height: 0;
  max-height: none;
  margin-inline: calc(-1 * var(--space-1));
}
:global(.cp-sheet.wsb-panel .wsb-group) {
  padding: var(--space-2) var(--space-3) var(--space-1);
}
:global(.cp-sheet.wsb-panel .wsb-row.ui-menu-item) {
  gap: var(--space-3);
  min-height: var(--wsb-row-h);
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-lg);
}
:global(.cp-sheet.wsb-panel .wsb-row.ui-menu-item:active) {
  background: var(--color-hover);
}
:global(.cp-sheet.wsb-panel .wsb-row-name) {
  font-size: var(--text-base);
}
:global(.cp-sheet.wsb-panel .wsb-row-remote) {
  font-size: var(--text-sm);
}
</style>
