<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session, WorkspaceGroup } from '../../types';
import {
  loadMobileSwitcherViewMode,
  saveMobileSwitcherViewMode,
  type SidebarViewMode,
} from '@moonshot-ai/app-core/lib';
import { SESSIONS_EXPAND_BATCH } from '@moonshot-ai/app-client/client';
import { BottomSheet } from '@moonshot-ai/app-components';
import { Button, Icon, Input, SegmentedControl } from '@moonshot-ai/app-ui';

const props = withDefaults(
  defineProps<{
    groups: WorkspaceGroup[];
    flatSessions?: Session[];
    pinnedSessions?: Session[];
    flatHasMore?: boolean;
    flatLoadingMore?: boolean;
    activeWorkspaceId?: string | null;
    activeId?: string;
    attentionBySession?: Record<string, number>;
    fixedWorkspaceId?: string | null;
    showSearch?: boolean;
    showModeSwitch?: boolean;
    compact?: boolean;
  }>(),
  {
    flatSessions: () => [],
    pinnedSessions: () => [],
    flatHasMore: false,
    flatLoadingMore: false,
    activeWorkspaceId: null,
    activeId: '',
    attentionBySession: () => ({}),
    fixedWorkspaceId: null,
    showSearch: true,
    showModeSwitch: true,
    compact: false,
  },
);

const emit = defineEmits<{
  select: [sessionId: string];
  createInWorkspace: [workspaceId: string];
  rename: [id: string, title: string];
  archive: [id: string];
  delete: [id: string];
  loadMore: [workspaceId: string];
  ensureFlatSessions: [];
  loadMoreFlatSessions: [];
}>();

const { t } = useI18n();

const viewMode = ref<SidebarViewMode>(loadMobileSwitcherViewMode());
const viewOptions = computed(() => [
  { value: 'flat', label: t('mobile.viewFlat') },
  { value: 'grouped', label: t('mobile.viewGrouped') },
]);
watch(viewMode, (mode) => saveMobileSwitcherViewMode(mode));

const searchQuery = ref('');
const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());

const isFixedProject = computed(() => props.fixedWorkspaceId !== null && props.fixedWorkspaceId !== '');
const effectiveGrouped = computed(
  () => !isFixedProject.value && props.showModeSwitch && viewMode.value === 'grouped',
);

watch(
  () => props.groups.length,
  () => {
    if (viewMode.value === 'flat') emit('ensureFlatSessions');
  },
  { immediate: true },
);
watch(viewMode, (mode) => {
  if (mode === 'flat') emit('ensureFlatSessions');
});

function matchesQuery(s: Session): boolean {
  const q = normalizedQuery.value;
  if (!q) return true;
  return (
    s.title.toLowerCase().includes(q) ||
    (s.lastPrompt ?? '').toLowerCase().includes(q) ||
    (s.workspaceName ?? '').toLowerCase().includes(q)
  );
}

const flatRows = computed<Session[]>(() => {
  if (isFixedProject.value) {
    const group = props.groups.find((g) => g.workspace.id === props.fixedWorkspaceId);
    return [...(group?.sessions ?? [])]
      .filter(matchesQuery)
      .sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
  }
  const seen = new Set<string>();
  const merged: Session[] = [];
  for (const s of [...props.flatSessions, ...props.pinnedSessions]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    merged.push(s);
  }
  return merged
    .filter(matchesQuery)
    .sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
});

const sortedGroups = computed<WorkspaceGroup[]>(() => {
  const latestMs = (g: WorkspaceGroup): number =>
    g.sessions.length > 0 ? new Date(g.sessions[0]!.updatedAt ?? 0).getTime() : 0;
  return props.groups
    .map((g, index) => ({ g, index, ms: latestMs(g) }))
    .sort((a, b) => b.ms - a.ms || a.index - b.index)
    .map((x) => x.g);
});

const filteredGroups = computed<{ group: WorkspaceGroup; items: Session[] }[]>(() => {
  const out: { group: WorkspaceGroup; items: Session[] }[] = [];
  for (const group of sortedGroups.value) {
    const items = group.sessions.filter(matchesQuery);
    if (normalizedQuery.value && items.length === 0) continue;
    out.push({ group, items });
  }
  return out;
});

const collapsedIds = ref<Set<string>>(new Set());

function isCollapsed(id: string): boolean {
  return collapsedIds.value.has(id) && normalizedQuery.value.length === 0;
}

function toggleCollapse(id: string): void {
  const next = new Set(collapsedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsedIds.value = next;
}

const visibleLimits = ref<Map<string, number>>(new Map());

function displayLimitFor(g: WorkspaceGroup): number {
  return visibleLimits.value.get(g.workspace.id) ?? g.initialCount;
}

function visibleSessions(group: WorkspaceGroup, items: Session[]): Session[] {
  const head = items.slice(0, displayLimitFor(group));
  if (props.activeId && !head.some((s) => s.id === props.activeId)) {
    const active = items.find((s) => s.id === props.activeId);
    if (active) return [...head, active];
  }
  return head;
}

function canExpand(group: WorkspaceGroup, items: Session[]): boolean {
  return items.length > displayLimitFor(group) || group.hasMore || group.loadingMore;
}

function canCollapse(group: WorkspaceGroup): boolean {
  return displayLimitFor(group) > group.initialCount;
}

function onExpand(group: WorkspaceGroup): void {
  const next = displayLimitFor(group) + SESSIONS_EXPAND_BATCH;
  const limits = new Map(visibleLimits.value);
  limits.set(group.workspace.id, next);
  visibleLimits.value = limits;
  if (group.sessions.length < next && group.hasMore) {
    emit('loadMore', group.workspace.id);
  }
}

function onCollapse(id: string): void {
  if (!visibleLimits.value.has(id)) return;
  const limits = new Map(visibleLimits.value);
  limits.delete(id);
  visibleLimits.value = limits;
}

function isApproval(s: Session): boolean {
  return s.pendingInteraction === 'approval' || (props.attentionBySession[s.id] ?? 0) > 0;
}

function previewOf(s: Session): string {
  return s.lastPrompt?.trim() || '';
}

const sheetSession = ref<Session | null>(null);
const sheetMode = ref<'menu' | 'rename'>('menu');
const renameInput = ref('');

function openSessionSheet(s: Session): void {
  sheetSession.value = s;
  sheetMode.value = 'menu';
  renameInput.value = s.title;
}

function closeSessionSheet(): void {
  sheetSession.value = null;
}

function startSheetRename(): void {
  if (!sheetSession.value) return;
  renameInput.value = sheetSession.value.title;
  sheetMode.value = 'rename';
}

function submitSheetRename(): void {
  const s = sheetSession.value;
  const title = renameInput.value.trim();
  if (!s || !title) return;
  emit('rename', s.id, title);
  closeSessionSheet();
}

const LONG_PRESS_MS = 480;
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let suppressClick = false;
let startX = 0;
let startY = 0;

function clearPressTimer(): void {
  if (pressTimer !== undefined) {
    clearTimeout(pressTimer);
    pressTimer = undefined;
  }
}

function onRowPointerDown(s: Session, e: PointerEvent): void {
  suppressClick = false;
  if (e.button !== 0) return;
  clearPressTimer();
  startX = e.clientX;
  startY = e.clientY;
  pressTimer = setTimeout(() => {
    pressTimer = undefined;
    suppressClick = true;
    openSessionSheet(s);
  }, LONG_PRESS_MS);
}

function onRowPointerMove(e: PointerEvent): void {
  if (pressTimer === undefined) return;
  if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) clearPressTimer();
}

function onRowClick(s: Session): void {
  clearPressTimer();
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  emit('select', s.id);
}

onUnmounted(clearPressTimer);
</script>

<template>
  <div class="msl" :class="{ 'msl--compact': compact }">
    <div v-if="showSearch || (showModeSwitch && !isFixedProject)" class="msl-controls">
      <label v-if="showSearch" class="msl-search">
        <Icon name="search" size="sm" class="msl-search-icon" aria-hidden="true" />
        <input
          v-model="searchQuery"
          type="search"
          class="msl-search-input"
          :placeholder="t('mobile.searchSessions')"
          :aria-label="t('mobile.searchSessions')"
        />
      </label>
      <div v-if="showModeSwitch && !isFixedProject" class="msl-seg">
        <SegmentedControl v-model="viewMode" :options="viewOptions" size="sm" />
      </div>
    </div>

    <div class="msl-scroll">
      <template v-if="effectiveGrouped">
        <div v-if="filteredGroups.length === 0" class="mempty">
          {{ normalizedQuery ? t('mobile.noMatchingSessions') : t('workspace.noWorkspace') }}
        </div>
        <div v-for="{ group, items } in filteredGroups" :key="group.workspace.id" class="grp">
          <div
            class="grp-hd"
            role="button"
            tabindex="0"
            @click="toggleCollapse(group.workspace.id)"
            @keydown.enter="toggleCollapse(group.workspace.id)"
          >
            <Icon v-if="isCollapsed(group.workspace.id)" class="grp-folder" name="folder-closed" size="sm" />
            <Icon v-else class="grp-folder" name="folder" size="sm" />
            <span class="grp-name">{{ group.workspace.name }}</span>
            <span class="grp-count">{{ items.length }}</span>
            <span class="grp-sp" />
            <button
              type="button"
              class="grp-add"
              :aria-label="t('workspace.newInGroup')"
              @click.stop="emit('createInWorkspace', group.workspace.id)"
            >
              <Icon name="plus" size="sm" />
            </button>
            <Icon
              class="grp-chev"
              name="chevron-down"
              size="sm"
              :style="{ transform: isCollapsed(group.workspace.id) ? 'rotate(-90deg)' : 'rotate(0deg)' }"
            />
          </div>

          <div v-show="!isCollapsed(group.workspace.id)" class="grp-body">
            <div v-if="items.length === 0" class="mempty small">{{ t('sidebar.noSessions') }}</div>
            <template v-for="s in visibleSessions(group, items)" :key="s.id">
              <div class="s-item" :class="{ cur: s.id === activeId }">
                <button
                  type="button"
                  class="s-row-btn"
                  @click="onRowClick(s)"
                  @pointerdown="onRowPointerDown(s, $event)"
                  @pointerup="clearPressTimer"
                  @pointerleave="clearPressTimer"
                  @pointercancel="clearPressTimer"
                  @pointermove="onRowPointerMove"
                  @contextmenu.prevent
                >
                  <span class="s-top">
                    <span class="s-title">{{ s.title }}</span>
                    <span v-if="isApproval(s)" class="tag-warn">{{ t('mobile.approvalLabel') }}</span>
                    <span v-else-if="s.busy" class="tag-run"><i class="mini-spin" aria-hidden="true" />{{ t('mobile.runningLabel') }}</span>
                    <span v-else class="s-time">{{ s.time }}</span>
                  </span>
                  <span v-if="previewOf(s)" class="s-sub">
                    <span class="s-prev">{{ previewOf(s) }}</span>
                  </span>
                </button>
              </div>
            </template>
            <div v-if="canExpand(group, items) || canCollapse(group)" class="mshow-more-row">
              <button
                v-if="canExpand(group, items)"
                type="button"
                class="mshow-more"
                :disabled="group.loadingMore"
                @click.stop="onExpand(group)"
              >
                {{ group.loadingMore ? t('sidebar.loadingMore') : t('sidebar.showMore') }}
              </button>
              <button
                v-if="canCollapse(group)"
                type="button"
                class="mshow-more"
                @click.stop="onCollapse(group.workspace.id)"
              >
                {{ t('sidebar.showLess') }}
              </button>
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <div v-if="flatRows.length === 0" class="mempty">
          {{
            normalizedQuery
              ? t('mobile.noMatchingSessions')
              : isFixedProject
                ? t('mobile.noSessionsInProject')
                : t('sidebar.noSessions')
          }}
        </div>
        <div class="slist" :class="{ 'slist--plain': isFixedProject }">
          <div
            v-for="s in flatRows"
            :key="s.id"
            class="s-item"
            :class="{ cur: s.id === activeId }"
          >
            <button
              type="button"
              class="s-row-btn"
              @click="onRowClick(s)"
              @pointerdown="onRowPointerDown(s, $event)"
              @pointerup="clearPressTimer"
              @pointerleave="clearPressTimer"
              @pointercancel="clearPressTimer"
              @pointermove="onRowPointerMove"
              @contextmenu.prevent
            >
              <span class="s-top">
                <span class="s-title">{{ s.title }}</span>
                <span v-if="isApproval(s)" class="tag-warn">{{ t('mobile.approvalLabel') }}</span>
                <span v-else-if="s.busy" class="tag-run"><i class="mini-spin" aria-hidden="true" />{{ t('mobile.runningLabel') }}</span>
                <span v-else class="s-time">{{ s.time }}</span>
              </span>
              <span v-if="!isFixedProject || previewOf(s)" class="s-sub">
                <span v-if="!isFixedProject" class="srow-sub">{{ s.workspaceName ?? s.cwdLabel ?? '-' }}</span>
                <span v-if="previewOf(s)" class="s-prev">{{ previewOf(s) }}</span>
              </span>
            </button>
          </div>
        </div>
        <div v-if="!isFixedProject && flatHasMore" class="mshow-more-row">
          <button
            type="button"
            class="mshow-more"
            :disabled="flatLoadingMore"
            @click.stop="emit('loadMoreFlatSessions')"
          >
            {{ flatLoadingMore ? t('sidebar.loadingMore') : t('sidebar.showMore') }}
          </button>
        </div>
      </template>
    </div>

    <Teleport to="body">
      <BottomSheet
        :model-value="sheetSession !== null"
        :title="sheetMode === 'rename' ? t('sidebar.rename') : sheetSession?.title"
        :show-back="sheetMode === 'rename'"
        @update:model-value="(open) => { if (!open) closeSessionSheet(); }"
        @back="sheetMode = 'menu'"
      >
        <div v-if="sheetMode === 'menu'" class="msl-sheet-menu">
          <button type="button" class="msl-menu-row" @click="startSheetRename">
            <Icon name="pencil" size="sm" />
            <span>{{ t('sidebar.rename') }}</span>
          </button>
          <button
            type="button"
            class="msl-menu-row"
            @click="sheetSession && emit('archive', sheetSession.id); closeSessionSheet()"
          >
            <Icon name="archive" size="sm" />
            <span>{{ t('sidebar.archive') }}</span>
          </button>
          <button
            type="button"
            class="msl-menu-row danger"
            @click="sheetSession && emit('delete', sheetSession.id); closeSessionSheet()"
          >
            <Icon name="trash" size="sm" />
            <span>{{ t('sidebar.delete') }}</span>
          </button>
        </div>
        <div v-else class="msl-sheet-rename">
          <Input v-model="renameInput" size="md" :placeholder="t('sidebar.rename')" @keydown.enter="submitSheetRename" />
          <Button variant="primary" size="md" :disabled="!renameInput.trim()" @click="submitSheetRename">
            {{ t('remoteControl.save') }}
          </Button>
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped>
.msl {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  background: var(--color-bg);
}
.msl-controls {
  flex: none;
  padding: 0 var(--space-4) var(--space-2);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.msl-search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 36px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
}
.msl-search-icon {
  flex: none;
  color: var(--color-text-faint);
}
.msl-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  color: var(--color-text);
}
.msl-search-input::-webkit-search-cancel-button {
  display: none;
}
.msl-search-input::placeholder {
  color: var(--color-text-faint);
}
.msl-seg {
  display: flex;
}
.msl-seg :deep(.ui-seg) {
  display: flex;
  width: 100%;
}
.msl-seg :deep(.ui-seg__item) {
  flex: 1;
  justify-content: center;
}

.msl-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.msl-scroll::-webkit-scrollbar {
  display: none;
}

.mempty {
  padding: var(--space-6) var(--space-4);
  text-align: center;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
}
.mempty.small {
  padding: var(--space-2) 0 var(--space-3);
  text-align: left;
  font-size: var(--text-xs);
}

.slist {
  padding: 2px 20px 20px;
}
.grp {
  margin-top: var(--space-1);
}
.grp-hd {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 12px 20px 6px;
  box-sizing: border-box;
  cursor: pointer;
  user-select: none;
}
.grp-folder {
  flex: none;
  color: var(--color-text-muted);
}
.grp-name {
  flex: none;
  max-width: 62%;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.grp-count {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.grp-sp {
  flex: 1;
  min-width: 0;
}
.grp-add {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.grp-chev {
  flex: none;
  color: var(--color-text-faint);
  transition: transform 0.18s ease;
}
.grp-body {
  padding: 0 20px 0 52px;
}

.s-item {
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.s-item:last-child {
  border-bottom-color: transparent;
}
.s-item.cur {
  background: var(--color-accent-soft);
  border-radius: var(--radius-lg);
  border-bottom-color: transparent;
  margin: 2px -8px;
}
.s-row-btn {
  display: block;
  width: 100%;
  padding: 11px 0;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
  user-select: none;
  -webkit-touch-callout: none;
  box-sizing: border-box;
}
.s-item.cur .s-row-btn {
  padding-left: 10px;
  padding-right: 10px;
}
.s-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.s-title {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 500;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-item.cur .s-title {
  color: var(--color-accent-hover);
}
.s-time {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.s-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  min-width: 0;
}
.srow-sub {
  flex: none;
  max-width: 110px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.s-item.cur .srow-sub {
  background: var(--color-bg);
}
.s-prev {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tag-warn {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-warning);
  background: var(--color-warning-soft);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  line-height: 15px;
}
.tag-run {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--color-accent);
}
.mini-spin {
  width: 11px;
  height: 11px;
  border-radius: var(--radius-full);
  border: 1.5px solid var(--color-accent-bd);
  border-top-color: var(--color-accent);
  animation: mslSpin 0.85s linear infinite;
}
@keyframes mslSpin {
  to { transform: rotate(360deg); }
}

.mshow-more-row {
  display: flex;
  align-items: center;
  padding: var(--space-1) 0;
}
.mshow-more {
  min-height: 34px;
  padding: 0 var(--space-2);
  background: none;
  border: none;
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  cursor: pointer;
}
.mshow-more:active {
  background: var(--color-hover);
}

/* Compact left column on wide foldable */
.msl--compact .msl-controls {
  padding: 0 var(--space-3) var(--space-2);
}
.msl--compact .slist {
  padding: 2px 12px 20px;
}
.msl--compact .grp-hd {
  padding: 10px 14px 5px;
}
.msl--compact .grp-body {
  padding: 0 12px 0 36px;
}

.msl-sheet-menu {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.msl-menu-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 50px;
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  cursor: pointer;
  text-align: left;
}
.msl-menu-row.danger {
  color: var(--color-danger);
}
.msl-sheet-rename {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
</style>
