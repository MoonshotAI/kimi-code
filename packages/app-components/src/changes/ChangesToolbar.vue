<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import type { ChangesDisplayPrefs, ChangesDiffLayout } from '@moonshot-ai/app-client/stores';
import { Icon, IconButton, Kbd, Menu, MenuItem, Tooltip } from '@moonshot-ai/app-ui';
import { fuzzyFilterFiles } from './changesNavigation';

const props = defineProps<{
  files: ChangeFileSummary[];
  prefs: ChangesDisplayPrefs;
  refreshing: boolean;
  anyExpanded: boolean;
  largeDiff: boolean;
  narrow: boolean;
  boundaryRect: { left: number; top: number; width: number; height: number };
}>();

const emit = defineEmits<{
  jumpTo: [path: string];
  refresh: [];
  updatePrefs: [patch: Partial<ChangesDisplayPrefs>];
  toggleCollapseAll: [];
}>();

const { t } = useI18n();
const jumpOpen = ref(false);
const query = ref('');
const selectedIndex = ref(0);
const inputRef = ref<HTMLInputElement>();
const wrapRef = ref<HTMLElement>();
const displayOpen = ref(false);
const moreBtn = ref<HTMLElement>();

const matches = computed(() => (jumpOpen.value ? fuzzyFilterFiles(props.files, query.value, 8) : []));
watch(
  () => matches.value.length,
  (len) => {
    if (selectedIndex.value >= len) selectedIndex.value = Math.max(0, len - 1);
  },
);

async function openJump(selectAll = false): Promise<void> {
  displayOpen.value = false;
  if (!jumpOpen.value) {
    jumpOpen.value = true;
    selectedIndex.value = 0;
    await nextTick();
  }
  inputRef.value?.focus();
  if (selectAll) inputRef.value?.select();
}

function closeJump(): void {
  jumpOpen.value = false;
  query.value = '';
}

defineExpose({ openJump, closeOverlays: () => { closeJump(); displayOpen.value = false; }, isOverlayOpen: () => jumpOpen.value || displayOpen.value });

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const len = matches.value.length;
    if (len === 0) return;
    selectedIndex.value = event.key === 'ArrowDown'
      ? Math.min(len - 1, selectedIndex.value + 1)
      : Math.max(0, selectedIndex.value - 1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const hit = matches.value[selectedIndex.value];
    if (hit) {
      closeJump();
      emit('jumpTo', hit.file.path);
    }
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeJump();
    inputRef.value?.blur();
  }
}

function onDocPointerdown(event: MouseEvent): void {
  const target = event.target as Node;
  if (jumpOpen.value && !wrapRef.value?.contains(target)) closeJump();
  if (displayOpen.value && !moreBtn.value?.contains(target) && !(event.target as Element).closest?.('.ctb-display-menu')) {
    displayOpen.value = false;
  }
}

watch([jumpOpen, displayOpen], ([j, d]) => {
  if (typeof document === 'undefined') return;
  document.removeEventListener('mousedown', onDocPointerdown);
  if (j || d) document.addEventListener('mousedown', onDocPointerdown);
});

function setLayout(layout: string): void {
  emit('updatePrefs', { layout: layout as ChangesDiffLayout });
}

function highlightSlices(text: string, indices: number[], offset: number): Array<{ ch: string; hit: boolean }> {
  const set = new Set(indices.filter((i) => i >= offset && i < offset + text.length).map((i) => i - offset));
  return [...text].map((ch, i) => ({ ch, hit: set.has(i) }));
}

function pathParts(path: string): { base: string; dir: string } {
  const idx = path.lastIndexOf('/');
  return { base: idx >= 0 ? path.slice(idx + 1) : path, dir: idx >= 0 ? path.slice(0, idx + 1) : '' };
}

const displayMenuStyle = computed(() => {
  const rect = moreBtn.value?.getBoundingClientRect();
  if (!rect) return {};
  const right = Math.max(8, props.boundaryRect.left + props.boundaryRect.width - rect.right);
  const top = rect.bottom - props.boundaryRect.top + 4;
  return { right: `${right}px`, top: `${top}px`, minWidth: '240px' };
});
</script>

<template>
  <div class="ctb">
    <div class="ctb-main">
      <div ref="wrapRef" class="ctb-jump-wrap">
        <div class="ctb-jump" :class="{ 'is-open': jumpOpen }">
          <Icon name="search" size="sm" />
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            role="combobox"
            :aria-expanded="jumpOpen"
            aria-controls="changes-jump-list"
            aria-autocomplete="list"
            :placeholder="t('diff.jumpToFile')"
            :aria-label="t('diff.jumpToFile')"
            autocomplete="off"
            spellcheck="false"
            @focus="openJump()"
            @input="selectedIndex = 0; jumpOpen = true"
            @keydown="onInputKeydown"
          />
          <button v-if="jumpOpen && query" type="button" class="ctb-clear" tabindex="-1" :aria-label="t('diff.dismiss')" @click="query = ''; inputRef?.focus()">
            <Icon name="close" size="sm" />
          </button>
          <Kbd v-else keys="mod+f" />
        </div>
        <div v-if="jumpOpen" id="changes-jump-list" class="ctb-qo" role="listbox" :aria-label="t('diff.changedFiles')">
          <div v-if="matches.length === 0" class="ctb-qo-empty">{{ t('diff.noMatchingFiles') }}</div>
          <button
            v-for="(match, i) in matches"
            v-else
            :key="match.file.path"
            type="button"
            class="ctb-qi"
            :class="{ 'is-sel': i === selectedIndex }"
            role="option"
            :aria-selected="i === selectedIndex"
            @mouseenter="selectedIndex = i"
            @click="closeJump(); emit('jumpTo', match.file.path)"
          >
            <span class="ctb-dot" :class="`is-${match.file.status}`" />
            <span class="ctb-qn">
              <template v-for="(s, si) in highlightSlices(pathParts(match.file.path).base, match.indices, match.file.path.lastIndexOf('/') + 1)" :key="si"><b v-if="s.hit">{{ s.ch }}</b><template v-else>{{ s.ch }}</template></template>
            </span>
            <span class="ctb-qd">
              <template v-for="(s, si) in highlightSlices(pathParts(match.file.path).dir, match.indices, 0)" :key="si"><b v-if="s.hit">{{ s.ch }}</b><template v-else>{{ s.ch }}</template></template>
            </span>
          </button>
        </div>
      </div>
      <span v-if="largeDiff" class="ctb-chip">{{ t('diff.largeDiff') }}</span>
    </div>

    <div class="ctb-actions">
      <Tooltip :text="t('diff.refresh')">
        <IconButton size="sm" :label="t('diff.refresh')" @click="emit('refresh')">
          <Icon name="refresh" size="md" :class="{ 'ctb-spin': refreshing }" />
        </IconButton>
      </Tooltip>
      <Tooltip :text="prefs.wrap ? t('diff.unwrap') : t('diff.wordWrap')">
        <IconButton size="sm" :label="t('diff.wordWrap')" :aria-pressed="prefs.wrap" @click="emit('updatePrefs', { wrap: !prefs.wrap })">
          <Icon :name="prefs.wrap ? 'text-wrap-disabled' : 'text-wrap'" size="md" />
        </IconButton>
      </Tooltip>
      <span class="ctb-seg" role="group" :aria-label="t('diff.diffLayout')">
        <Tooltip :text="t('diff.unified')">
          <button type="button" :aria-pressed="prefs.layout === 'unified'" :aria-label="t('diff.unified')" @click="setLayout('unified')">
            <Icon name="list" size="sm" />
          </button>
        </Tooltip>
        <Tooltip :text="t('diff.split')">
          <button type="button" :aria-pressed="prefs.layout === 'split'" :aria-label="t('diff.split')" @click="setLayout('split')">
            <Icon name="view-switch" size="sm" />
          </button>
        </Tooltip>
      </span>
      <Tooltip :text="anyExpanded ? t('diff.collapseAll') : largeDiff ? t('diff.tooManyFilesToExpand') : t('diff.expandAll')">
        <IconButton
          size="sm"
          :label="anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')"
          :disabled="!anyExpanded && largeDiff"
          @click="emit('toggleCollapseAll')"
        >
          <Icon :name="anyExpanded ? 'collapse' : 'expand'" size="md" />
        </IconButton>
      </Tooltip>
      <Tooltip :text="narrow ? t('diff.needsWiderPanel') : t('diff.fileTree')">
        <IconButton
          size="sm"
          :label="t('diff.fileTree')"
          :aria-pressed="prefs.showTree && !narrow"
          :disabled="narrow"
          @click="emit('updatePrefs', { showTree: !prefs.showTree })"
        >
          <Icon name="tree-view" size="md" />
        </IconButton>
      </Tooltip>
      <span class="ctb-vsep" />
      <Tooltip :text="t('diff.displayOptions')">
        <span ref="moreBtn" class="ctb-more">
          <IconButton size="sm" :label="t('diff.displayOptions')" aria-haspopup="menu" @click="displayOpen = !displayOpen">
            <Icon name="dots-horizontal" size="md" />
          </IconButton>
        </span>
      </Tooltip>
    </div>

    <Menu v-if="displayOpen" class="ctb-display-menu" :style="displayMenuStyle" @click.stop>
      <div class="cp-mh">{{ t('diff.diffLayout') }}</div>
      <MenuItem role="menuitemradio" :selected="prefs.layout === 'unified'" @click="setLayout('unified')">{{ t('diff.unified') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.layout === 'split'" @click="setLayout('split')">{{ t('diff.split') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.wrap" @click="emit('updatePrefs', { wrap: !prefs.wrap })">{{ t('diff.wordWrap') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.wordHighlight" @click="emit('updatePrefs', { wordHighlight: !prefs.wordHighlight })">{{ t('diff.highlightWords') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.hideWhitespace" @click="emit('updatePrefs', { hideWhitespace: !prefs.hideWhitespace })">{{ t('diff.hideWhitespace') }}</MenuItem>
      <MenuItem separator />
      <div class="cp-mh">{{ t('diff.filesGroup') }}</div>
      <MenuItem role="menuitemradio" :selected="prefs.groupByFolder" @click="emit('updatePrefs', { groupByFolder: !prefs.groupByFolder })">{{ t('diff.groupByFolder') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.testsLast" @click="emit('updatePrefs', { testsLast: !prefs.testsLast })">{{ t('diff.testsLast') }}</MenuItem>
      <MenuItem role="menuitemradio" :selected="prefs.showTree && !narrow" :disabled="narrow" @click="!narrow && emit('updatePrefs', { showTree: !prefs.showTree })">
        {{ t('diff.showFileTree') }}
      </MenuItem>
      <MenuItem separator />
      <MenuItem @click="displayOpen = false; emit('refresh')">
        <Icon name="refresh" size="sm" />
        {{ t('diff.refresh') }}
      </MenuItem>
    </Menu>
  </div>
</template>

<style src="./changesMenu.css"></style>

<style scoped>
.ctb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 12px 8px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  position: relative;
  z-index: 10;
}
.ctb-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 0;
  min-width: 0;
}
.ctb-jump-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 320px;
}
.ctb-jump {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 30px;
  padding: 0 8px 0 10px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: var(--p-hairline) solid transparent;
  color: var(--color-text-muted);
}
.ctb-jump:hover {
  border-color: var(--color-line);
}
.ctb-jump:focus-within {
  background: var(--color-bg);
  border-color: var(--color-accent);
  color: var(--color-text);
}
.ctb-jump input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  padding: 0;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--color-text);
}
.ctb-jump input::placeholder {
  color: var(--color-text-muted);
}
.ctb-clear {
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
  padding: 0;
}
.ctb-qo {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: max(100%, min(360px, calc(100cqw - 24px)));
  max-width: calc(100vw - 24px);
  z-index: 40;
  background: var(--color-surface-raised);
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-menu);
  overflow: hidden;
  padding: 4px;
  max-height: 280px;
  overflow-y: auto;
}
.ctb-qo-empty {
  padding: 12px;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
  text-align: center;
}
.ctb-qi {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 6px 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  min-width: 0;
}
.ctb-qi.is-sel,
.ctb-qi:hover {
  background: var(--color-fill-2, var(--color-surface));
}
.ctb-qn {
  font-weight: var(--weight-medium);
  white-space: nowrap;
  flex: none;
}
.ctb-qd {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.ctb-qi b {
  color: var(--color-link);
}
.ctb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.ctb-dot.is-modified { background: var(--color-warning); }
.ctb-dot.is-added { background: var(--color-success); }
.ctb-dot.is-deleted,
.ctb-dot.is-conflicted { background: var(--color-danger); }
.ctb-dot.is-renamed { background: var(--color-accent); }
.ctb-chip {
  font-size: 11px;
  font-weight: var(--weight-medium);
  color: var(--color-warning);
  background: var(--color-warning-soft);
  border: var(--p-hairline) solid var(--color-warning-bd);
  border-radius: var(--radius-sm);
  padding: 1px 6px;
  white-space: nowrap;
  flex: none;
}
.ctb-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.ctb-actions :deep(.ui-icon-button[aria-pressed='true']) {
  background: var(--color-fill-2, var(--color-surface));
  color: var(--color-text);
}
.ctb-seg {
  display: inline-flex;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  padding: 1px;
  gap: 1px;
  margin: 0 4px;
}
.ctb-seg button {
  width: 28px;
  height: 24px;
  border: none;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  padding: 0;
}
.ctb-seg button[aria-pressed='true'] {
  background: var(--color-fill-2, var(--color-surface));
  color: var(--color-text);
}
.ctb-vsep {
  width: 1px;
  height: 18px;
  background: var(--color-line);
  margin: 0 4px;
}
.ctb-more {
  display: inline-flex;
}
.ctb-display-menu {
  position: absolute;
  z-index: 40;
  max-height: min(420px, 70vh);
  overflow-y: auto;
}
.ctb-spin {
  animation: ctb-rotate 0.8s linear infinite;
}
@keyframes ctb-rotate {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .ctb-spin { animation: none; }
}
</style>
