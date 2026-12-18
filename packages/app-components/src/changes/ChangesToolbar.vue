<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChangeFileSummary } from '@moonshot-ai/app-client/composables';
import type { ChangesDisplayPrefs, ChangesDiffLayout } from '@moonshot-ai/app-client/stores';
import {
  focusMenuContainerItem,
  Icon,
  IconButton,
  isImeKeyEvent,
  Kbd,
  Menu,
  MenuItem,
  menuNavigationIndex,
  SegmentedControl,
} from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { fuzzyFilterFiles } from './changesNavigation';

const props = defineProps<{
  files: ChangeFileSummary[];
  prefs: ChangesDisplayPrefs;
  refreshing: boolean;
  anyExpanded: boolean;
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

const displayMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const {
  open: displayOpen,
  menuStyle: displayMenuStyle,
  toggleAnchored: toggleDisplayMenu,
  close: closeDisplayMenu,
} = useAnchoredMenu(displayMenuRef);

const layoutOptions = computed(() => [
  { value: 'unified', label: t('diff.unified'), icon: 'list' },
  { value: 'split', label: t('diff.split'), icon: 'view-switch' },
]);

const matches = computed(() => (jumpOpen.value ? fuzzyFilterFiles(props.files, query.value, 8) : []));
watch(
  () => matches.value.length,
  (len) => {
    if (selectedIndex.value >= len) selectedIndex.value = Math.max(0, len - 1);
  },
);

async function openJump(selectAll = false): Promise<void> {
  closeDisplayMenu();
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

function onDisplayMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  focusMenuContainerItem(displayMenuRef.value?.el, event.key, event.shiftKey);
}

defineExpose({
  openJump,
  closeOverlays: () => { closeJump(); closeDisplayMenu(); },
  isOverlayOpen: () => jumpOpen.value || displayOpen.value,
});

function onInputKeydown(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = menuNavigationIndex(event.key, event.shiftKey, selectedIndex.value, matches.value.length);
    if (next !== null && next >= 0) selectedIndex.value = next;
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
  if (jumpOpen.value && !wrapRef.value?.contains(event.target as Node)) closeJump();
}

watch(jumpOpen, (open) => {
  if (typeof document === 'undefined') return;
  document.removeEventListener('mousedown', onDocPointerdown);
  if (open) document.addEventListener('mousedown', onDocPointerdown);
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
  return { base: path.slice(idx + 1), dir: idx >= 0 ? path.slice(0, idx + 1) : '' };
}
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
          <IconButton
            v-if="jumpOpen && query"
            size="xs"
            tabindex="-1"
            :label="t('diff.dismiss')"
            @click="query = ''; inputRef?.focus()"
          >
            <Icon name="close" size="sm" />
          </IconButton>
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
    </div>

    <div class="ctb-actions">
      <IconButton size="sm" :label="t('diff.refresh')" :tooltip="t('diff.refresh')" @click="emit('refresh')">
        <Icon name="refresh" size="md" :class="{ 'ctb-spin': refreshing }" />
      </IconButton>
      <IconButton
        size="sm"
        :label="t('diff.wordWrap')"
        :tooltip="prefs.wrap ? t('diff.unwrap') : t('diff.wordWrap')"
        :pressed="prefs.wrap"
        @click="emit('updatePrefs', { wrap: !prefs.wrap })"
      >
        <Icon :name="prefs.wrap ? 'text-wrap-disabled' : 'text-wrap'" size="md" />
      </IconButton>
      <SegmentedControl
        class="ctb-seg"
        size="xs"
        :model-value="prefs.layout"
        :options="layoutOptions"
        :aria-label="t('diff.diffLayout')"
        @update:model-value="setLayout"
      />
      <IconButton
        size="sm"
        :label="anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')"
        :tooltip="anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')"
        @click="emit('toggleCollapseAll')"
      >
        <Icon :name="anyExpanded ? 'collapse' : 'expand'" size="md" />
      </IconButton>
      <IconButton
        size="sm"
        :label="t('diff.fileTree')"
        :tooltip="t('diff.fileTree')"
        :pressed="prefs.showTree"
        @click="emit('updatePrefs', { showTree: !prefs.showTree })"
      >
        <Icon name="tree-view" size="md" />
      </IconButton>
      <span class="ctb-vsep" />
      <IconButton
        class="ctb-more"
        size="sm"
        :label="t('diff.displayOptions')"
        :tooltip="t('diff.displayOptions')"
        aria-haspopup="menu"
        :aria-expanded="displayOpen"
        @click="toggleDisplayMenu($event, 'right')"
      >
        <Icon name="dots-horizontal" size="md" />
      </IconButton>
    </div>

    <Transition name="ui-menu-pop">
      <Menu
        v-if="displayOpen"
        ref="displayMenuRef"
        class="ui-menu-floating ctb-display-menu"
        :style="displayMenuStyle"
        @click.stop
        @keydown="onDisplayMenuKeydown"
      >
        <div class="ctb-mh">{{ t('diff.diffLayout') }}</div>
        <MenuItem role="menuitemradio" :aria-checked="prefs.layout === 'unified'" @click="setLayout('unified')">
          {{ t('diff.unified') }}<Icon v-if="prefs.layout === 'unified'" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.layout === 'split'" @click="setLayout('split')">
          {{ t('diff.split') }}<Icon v-if="prefs.layout === 'split'" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.wrap" @click="emit('updatePrefs', { wrap: !prefs.wrap })">
          {{ t('diff.wordWrap') }}<Icon v-if="prefs.wrap" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.wordHighlight" @click="emit('updatePrefs', { wordHighlight: !prefs.wordHighlight })">
          {{ t('diff.highlightWords') }}<Icon v-if="prefs.wordHighlight" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.hideWhitespace" @click="emit('updatePrefs', { hideWhitespace: !prefs.hideWhitespace })">
          {{ t('diff.hideWhitespace') }}<Icon v-if="prefs.hideWhitespace" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem separator />
        <div class="ctb-mh">{{ t('diff.filesGroup') }}</div>
        <MenuItem role="menuitemradio" :aria-checked="prefs.groupByFolder" @click="emit('updatePrefs', { groupByFolder: !prefs.groupByFolder })">
          {{ t('diff.groupByFolder') }}<Icon v-if="prefs.groupByFolder" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.testsLast" @click="emit('updatePrefs', { testsLast: !prefs.testsLast })">
          {{ t('diff.testsLast') }}<Icon v-if="prefs.testsLast" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem role="menuitemradio" :aria-checked="prefs.showTree" @click="emit('updatePrefs', { showTree: !prefs.showTree })">
          {{ t('diff.showFileTree') }}<Icon v-if="prefs.showTree" class="ctb-check" name="check" size="sm" />
        </MenuItem>
        <MenuItem separator />
        <MenuItem @click="closeDisplayMenu(); emit('refresh')">
          <Icon name="refresh" size="sm" />
          {{ t('diff.refresh') }}
        </MenuItem>
      </Menu>
    </Transition>
  </div>
</template>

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
  padding: 0 6px 0 10px;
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
.ctb-qo {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  width: max(100%, min(360px, calc(100cqw - 24px)));
  max-width: calc(100vw - 24px);
  z-index: var(--z-dropdown);
  background: var(--color-menu-bg);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  padding: var(--menu-pad);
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
  padding: var(--menu-item-padding-block) var(--menu-item-padding-inline);
  border: none;
  border-radius: var(--radius-menu-item);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  min-width: 0;
}
.ctb-qi.is-sel,
.ctb-qi:hover {
  background: var(--color-hover);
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
.ctb-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.ctb-seg {
  margin: 0 4px;
  flex: none;
}
.ctb-vsep {
  width: 1px;
  height: 18px;
  background: var(--color-line);
  margin: 0 4px;
}
.ctb-display-menu {
  min-width: 250px;
  max-height: min(420px, 70vh);
  overflow-y: auto;
}
.ctb-mh {
  padding: var(--space-2) var(--menu-item-padding-inline) var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-section-label);
  user-select: none;
}
.ctb-display-menu :deep(.ctb-check) {
  margin-left: auto;
  color: var(--color-text);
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
