<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useIsMobile, type ChangeFileSummary } from '../../client/composables';
import type { ChangesDisplayPrefs, ChangesDiffLayout } from '../../client/stores';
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
  Tooltip,
} from '../../ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { baseOfPath, fuzzyFilterFiles } from './changesNavigation';

const props = defineProps<{
  files: ChangeFileSummary[];
  prefs: ChangesDisplayPrefs;
  refreshing: boolean;
  refreshed?: boolean;
  anyExpanded: boolean;
  compact?: boolean;
  effectiveLayout: 'unified' | 'split';
  treeVisible: boolean;
}>();

const emit = defineEmits<{
  jumpTo: [path: string];
  refresh: [];
  updatePrefs: [patch: Partial<ChangesDisplayPrefs>];
  toggleCollapseAll: [];
  toggleTree: [];
}>();

const { t } = useI18n();
const isMobile = useIsMobile();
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
} = useAnchoredMenu(displayMenuRef, undefined, { followSize: true });

const layoutOptions = computed(() => [
  { value: 'unified', label: t('diff.unified'), icon: 'list' },
  { value: 'split', label: t('diff.split'), icon: 'view-switch' },
]);

const layoutLabel = computed(() => (props.effectiveLayout === 'split' ? t('diff.split') : t('diff.unified')));
const layoutTooltip = computed(() =>
  props.prefs.layout === 'auto' ? t('diff.layoutAutoTooltip', { layout: layoutLabel.value }) : t('diff.diffLayout'),
);

function toggleTreeFromMenu(): void {
  closeDisplayMenu();
  emit('toggleTree');
}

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
  const base = baseOfPath(path);
  return { base, dir: path.slice(0, path.length - base.length) };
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
          <Kbd v-else-if="!isMobile" keys="mod+f" />
        </div>
        <Menu v-if="jumpOpen" id="changes-jump-list" class="ctb-qo" role="listbox" :aria-label="t('diff.changedFiles')">
          <div v-if="matches.length === 0" class="ctb-qo-empty">{{ t('diff.noMatchingFiles') }}</div>
          <MenuItem
            v-for="(match, i) in matches"
            v-else
            :key="match.file.path"
            class="ctb-qi"
            :data-tip="match.file.path"
            data-tip-when="cut"
            role="option"
            :active="i === selectedIndex"
            :aria-selected="i === selectedIndex"
            @mouseenter="selectedIndex = i"
            @click="closeJump(); emit('jumpTo', match.file.path)"
          >
            <span class="ctb-dot" :class="`is-${match.file.status}`" />
            <span class="ctb-qn">
              <template v-for="(s, si) in highlightSlices(pathParts(match.file.path).base, match.indices, pathParts(match.file.path).dir.length)" :key="si"><b v-if="s.hit">{{ s.ch }}</b><template v-else>{{ s.ch }}</template></template>
            </span>
            <span class="ctb-qd">
              <template v-for="(s, si) in highlightSlices(pathParts(match.file.path).dir, match.indices, 0)" :key="si"><b v-if="s.hit">{{ s.ch }}</b><template v-else>{{ s.ch }}</template></template>
            </span>
          </MenuItem>
        </Menu>
      </div>
    </div>

    <div class="ctb-actions">
      <IconButton size="sm" :label="t('diff.refresh')" :tooltip="t('diff.refresh')" @click="emit('refresh')">
        <span class="ctb-refresh" :class="{ 'is-done': refreshed }">
          <Icon name="refresh" size="md" :class="{ 'ctb-spin': refreshing }" />
          <Icon name="check" size="md" />
        </span>
      </IconButton>
      <span class="cp-sr-only" role="status">{{ refreshed ? t('diff.refreshed') : '' }}</span>
      <template v-if="!compact">
        <IconButton
          size="sm"
          :label="t('diff.wordWrap')"
          :tooltip="prefs.wrap ? t('diff.unwrap') : t('diff.wordWrap')"
          :pressed="prefs.wrap"
          @click="emit('updatePrefs', { wrap: !prefs.wrap })"
        >
          <Icon :name="prefs.wrap ? 'text-wrap-disabled' : 'text-wrap'" size="md" />
        </IconButton>
        <Tooltip :text="layoutTooltip">
          <SegmentedControl
            class="ctb-seg"
            :class="{ 'is-auto': prefs.layout === 'auto' }"
            size="xs"
            :model-value="effectiveLayout"
            :options="layoutOptions"
            :aria-label="layoutTooltip"
            @update:model-value="setLayout"
          />
        </Tooltip>
      </template>
      <IconButton
        size="sm"
        :label="anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')"
        :tooltip="anyExpanded ? t('diff.collapseAll') : t('diff.expandAll')"
        @click="emit('toggleCollapseAll')"
      >
        <Icon :name="anyExpanded ? 'collapse' : 'expand'" size="md" />
      </IconButton>
      <IconButton
        v-if="!compact"
        class="ctb-tree"
        size="sm"
        :label="t('diff.fileTree')"
        :tooltip="t('diff.fileTree')"
        :pressed="treeVisible"
        @click="emit('toggleTree')"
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
        <div class="cp-mh">{{ t('diff.layoutGroup') }}</div>
        <MenuItem role="menuitemradio" :aria-checked="prefs.layout === 'auto'" @click="setLayout('auto')">
          <span class="cm-mark"><Icon v-if="prefs.layout === 'auto'" name="check" size="sm" /></span>
          {{ t('diff.layoutAutoCurrent', { layout: layoutLabel }) }}
        </MenuItem>
        <template v-if="compact">
          <MenuItem role="menuitemradio" :aria-checked="prefs.layout === 'unified'" @click="setLayout('unified')">
            <span class="cm-mark"><Icon v-if="prefs.layout === 'unified'" name="check" size="sm" /></span>
            {{ t('diff.unified') }}
          </MenuItem>
          <MenuItem role="menuitemradio" :aria-checked="prefs.layout === 'split'" @click="setLayout('split')">
            <span class="cm-mark"><Icon v-if="prefs.layout === 'split'" name="check" size="sm" /></span>
            {{ t('diff.split') }}
          </MenuItem>
        </template>
        <MenuItem separator />
        <div class="cp-mh">{{ t('diff.displayGroup') }}</div>
        <MenuItem v-if="compact" role="menuitemcheckbox" :aria-checked="prefs.wrap" @click="emit('updatePrefs', { wrap: !prefs.wrap })">
          <span class="cm-box" :class="{ 'is-on': prefs.wrap }"><Icon name="check" size="sm" /></span>
          {{ t('diff.wordWrap') }}
        </MenuItem>
        <MenuItem role="menuitemcheckbox" :aria-checked="prefs.wordHighlight" @click="emit('updatePrefs', { wordHighlight: !prefs.wordHighlight })">
          <span class="cm-box" :class="{ 'is-on': prefs.wordHighlight }"><Icon name="check" size="sm" /></span>
          {{ t('diff.highlightWords') }}
        </MenuItem>
        <MenuItem role="menuitemcheckbox" :aria-checked="prefs.hideWhitespace" @click="emit('updatePrefs', { hideWhitespace: !prefs.hideWhitespace })">
          <span class="cm-box" :class="{ 'is-on': prefs.hideWhitespace }"><Icon name="check" size="sm" /></span>
          {{ t('diff.hideWhitespace') }}
        </MenuItem>
        <MenuItem separator />
        <div class="cp-mh">{{ t('diff.filesGroup') }}</div>
        <MenuItem v-if="compact" role="menuitemcheckbox" :aria-checked="treeVisible" @click="toggleTreeFromMenu">
          <span class="cm-box" :class="{ 'is-on': treeVisible }"><Icon name="check" size="sm" /></span>
          {{ t('diff.showFileTree') }}
        </MenuItem>
        <MenuItem role="menuitemcheckbox" :aria-checked="prefs.groupByFolder" @click="emit('updatePrefs', { groupByFolder: !prefs.groupByFolder })">
          <span class="cm-box" :class="{ 'is-on': prefs.groupByFolder }"><Icon name="check" size="sm" /></span>
          {{ t('diff.groupByFolder') }}
        </MenuItem>
        <MenuItem role="menuitemcheckbox" :aria-checked="prefs.testsLast" @click="emit('updatePrefs', { testsLast: !prefs.testsLast })">
          <span class="cm-box" :class="{ 'is-on': prefs.testsLast }"><Icon name="check" size="sm" /></span>
          {{ t('diff.testsLast') }}
        </MenuItem>
      </Menu>
    </Transition>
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
  border-bottom: 1px solid var(--color-line);
  position: relative;
  z-index: 20;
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
  max-height: 280px;
  overflow-y: auto;
}
.ctb-qo-empty {
  padding: 12px;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
  text-align: center;
}

.ctb-qn {
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 0 1 auto;
}
.ctb-qd {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1 1000 0;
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
  max-height: min(420px, calc(100vh - 16px));
  overflow-y: auto;
}
.ctb-display-menu > * {
  flex: none;
}
.ctb-refresh {
  display: grid;
  place-items: center;
}
.ctb-refresh > :deep(*) {
  grid-area: 1 / 1;
}
.ctb-refresh > :deep(:last-child) {
  color: var(--color-success);
}
.ctb-refresh > :deep(:last-child),
.ctb-refresh.is-done > :deep(:first-child) {
  opacity: 0;
  scale: 0.5;
}
.ctb-refresh.is-done > :deep(:last-child) {
  opacity: 1;
  scale: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .ctb-refresh > :deep(*) {
    transition: opacity var(--duration-base) var(--ease-out), scale var(--duration-base) var(--ease-out);
  }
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
