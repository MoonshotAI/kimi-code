<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PinnedEntry, Session, WorkspaceGroup } from '../../types';
import {
  loadMobileSwitcherViewMode,
  saveMobileSwitcherViewMode,
  type SidebarViewMode,
} from '../../core/lib';
import { SESSIONS_EXPAND_BATCH } from '../../client/client';
import { BottomSheet } from '../../features';
import { Button, Icon, Input, isImeKeyEvent, SegmentedControl } from '../../ui';
import MobileSessionRow from './MobileSessionRow.vue';
import MobileSessionGroup from './MobileSessionGroup.vue';

const props = withDefaults(
  defineProps<{
    groups: WorkspaceGroup[];
    flatSessions?: Session[];
    pinnedSessions?: Session[];
    pinnedIds?: string[];
    pinnedEntries?: PinnedEntry[];
    flatHasMore?: boolean;
    flatLoadingMore?: boolean;
    activeWorkspaceId?: string | null;
    activeId?: string;
    attentionBySession?: Record<string, number>;
    unreadBySession?: Record<string, boolean>;
    fixedWorkspaceId?: string | null;
    showSearch?: boolean;
    showModeSwitch?: boolean;
    compact?: boolean;
  }>(),
  {
    flatSessions: () => [],
    pinnedSessions: () => [],
    pinnedIds: () => [],
    pinnedEntries: () => [],
    flatHasMore: false,
    flatLoadingMore: false,
    activeWorkspaceId: null,
    activeId: '',
    attentionBySession: () => ({}),
    unreadBySession: () => ({}),
    fixedWorkspaceId: null,
    showSearch: true,
    showModeSwitch: true,
    compact: false,
  },
);

const emit = defineEmits<{
  select: [sessionId: string];
  createInWorkspace: [workspaceId: string];
  menuProject: [workspaceId: string];
  rename: [id: string, title: string];
  archive: [id: string];
  delete: [id: string];
  togglePin: [id: string];
  toggleUnread: [id: string];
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
const fixedGroup = computed(() =>
  isFixedProject.value ? (props.groups.find((g) => g.workspace.id === props.fixedWorkspaceId) ?? null) : null,
);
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

const pinnedSessionIdSet = computed(() => new Set(props.pinnedIds));
const pinnedWorkspaceIdSet = computed(
  () => new Set(props.pinnedEntries.flatMap((e) => (e.kind === 'workspace' ? [e.group.workspace.id] : []))),
);

type PinnedListItem =
  | { key: string; kind: 'workspace'; group: WorkspaceGroup; items: Session[] }
  | { key: string; kind: 'session'; session: Session };

const visiblePinnedItems = computed<PinnedListItem[]>(() => {
  if (isFixedProject.value) return [];
  const out: PinnedListItem[] = [];
  for (const entry of props.pinnedEntries) {
    if (entry.kind === 'workspace') {
      const items = entry.group.sessions.filter(matchesQuery);
      if (normalizedQuery.value && items.length === 0) continue;
      out.push({ key: entry.key, kind: 'workspace', group: entry.group, items });
    } else {
      if (!matchesQuery(entry.session)) continue;
      out.push({ key: entry.key, kind: 'session', session: entry.session });
    }
  }
  return out;
});

const hasVisiblePinned = computed(() => visiblePinnedItems.value.length > 0);
const pinnedSectionCollapsed = ref(false);

const flatRows = computed<Session[]>(() => {
  if (isFixedProject.value) {
    const group = props.groups.find((g) => g.workspace.id === props.fixedWorkspaceId);
    return [...(group?.sessions ?? [])]
      .filter(matchesQuery)
      .toSorted((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
  }
  return props.flatSessions
    .filter((s) => !pinnedSessionIdSet.value.has(s.id) && !pinnedWorkspaceIdSet.value.has(s.workspaceId ?? ''))
    .filter(matchesQuery)
    .toSorted((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
});

const sortedGroups = computed<WorkspaceGroup[]>(() => {
  const latestMs = (g: WorkspaceGroup): number =>
    g.sessions.length > 0 ? new Date(g.sessions[0]!.updatedAt ?? 0).getTime() : 0;
  return props.groups
    .map((g, index) => ({ g, index, ms: latestMs(g) }))
    .toSorted((a, b) => b.ms - a.ms || a.index - b.index)
    .map((x) => x.g);
});

const filteredGroups = computed<{ group: WorkspaceGroup; items: Session[] }[]>(() => {
  const out: { group: WorkspaceGroup; items: Session[] }[] = [];
  for (const group of sortedGroups.value) {
    if (pinnedWorkspaceIdSet.value.has(group.workspace.id)) continue;
    const items = group.sessions.filter((s) => !pinnedSessionIdSet.value.has(s.id) && matchesQuery(s));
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

const sheetPinned = computed(() => sheetSession.value !== null && pinnedSessionIdSet.value.has(sheetSession.value.id));

function togglePinFromSheet(): void {
  const s = sheetSession.value;
  if (!s) return;
  emit('togglePin', s.id);
  closeSessionSheet();
}

const sheetUnread = computed(() => sheetSession.value !== null && (props.unreadBySession[sheetSession.value.id] ?? false));

function toggleUnreadFromSheet(): void {
  const s = sheetSession.value;
  if (!s) return;
  emit('toggleUnread', s.id);
  closeSessionSheet();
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
function onRenameEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  submitSheetRename();
}

function archiveFromSheet(id: string): void {
  emit('archive', id);
  closeSessionSheet();
}

function deleteFromSheet(id: string): void {
  emit('delete', id);
  closeSessionSheet();
}
</script>

<template>
  <div class="msl" :class="{ 'msl--compact': compact }">
    <div v-if="showSearch || (showModeSwitch && !isFixedProject)" class="msl-controls">
      <label v-if="showSearch" class="msl-search">
        <Icon name="search" size="sm" class="msl-search-icon" aria-hidden="true" />
        <input
          v-model="searchQuery"
          type="search"
          class="m-search-input"
          :placeholder="t('mobile.searchSessions')"
          :aria-label="t('mobile.searchSessions')"
        />
      </label>
      <div v-if="showModeSwitch && !isFixedProject" class="msl-seg">
        <SegmentedControl v-model="viewMode" :options="viewOptions" size="sm" />
      </div>
    </div>

    <div class="msl-scroll">
      <div v-if="hasVisiblePinned" class="msl-pinned">
        <div
          class="grp-hd msl-pinned-hd"
          role="button"
          tabindex="0"
          @click="pinnedSectionCollapsed = !pinnedSectionCollapsed"
          @keydown.enter="pinnedSectionCollapsed = !pinnedSectionCollapsed"
        >
          <Icon class="grp-folder" name="pin" size="md" />
          <span class="grp-name">{{ t('sidebar.pinned') }}</span>
          <span class="grp-sp" />
          <Icon
            class="grp-chev"
            name="chevron-down"
            size="sm"
            :style="{ transform: pinnedSectionCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }"
          />
        </div>
        <div v-show="!pinnedSectionCollapsed" class="msl-pinned-body">
          <template v-for="item in visiblePinnedItems" :key="item.key">
            <MobileSessionGroup
              v-if="item.kind === 'workspace'"
              class="msl-pinned-grp"
              :group="item.group"
              :items="item.items"
              :display-limit="displayLimitFor(item.group)"
              :active-id="activeId"
              :collapsed="isCollapsed(item.group.workspace.id)"
              :attention-by-session="attentionBySession"
              :unread-by-session="unreadBySession"
              @toggle="toggleCollapse(item.group.workspace.id)"
              @create-in-workspace="(id) => emit('createInWorkspace', id)"
              @menu-project="(id) => emit('menuProject', id)"
              @select="(id) => emit('select', id)"
              @session-menu="openSessionSheet"
              @expand="onExpand(item.group)"
              @collapse="onCollapse(item.group.workspace.id)"
            />
            <div v-else class="msl-pinned-row">
              <MobileSessionRow
                :session="item.session"
                :active="item.session.id === activeId"
                :show-project="true"
                :attention-count="attentionBySession[item.session.id] ?? 0"
                :unread="unreadBySession[item.session.id] ?? false"
                @select="(id) => emit('select', id)"
                @menu="openSessionSheet"
              />
            </div>
          </template>
        </div>
      </div>

      <template v-if="effectiveGrouped">
        <div v-if="filteredGroups.length === 0 && !hasVisiblePinned" class="mempty">
          {{ normalizedQuery ? t('mobile.noMatchingSessions') : t('workspace.noWorkspace') }}
        </div>
        <MobileSessionGroup
          v-for="{ group, items } in filteredGroups"
          :key="group.workspace.id"
          :group="group"
          :items="items"
          :display-limit="displayLimitFor(group)"
          :active-id="activeId"
          :collapsed="isCollapsed(group.workspace.id)"
          :attention-by-session="attentionBySession"
          :unread-by-session="unreadBySession"
          @toggle="toggleCollapse(group.workspace.id)"
          @create-in-workspace="(id) => emit('createInWorkspace', id)"
          @menu-project="(id) => emit('menuProject', id)"
          @select="(id) => emit('select', id)"
          @session-menu="openSessionSheet"
          @expand="onExpand(group)"
          @collapse="onCollapse(group.workspace.id)"
        />
      </template>

      <template v-else>
        <div v-if="flatRows.length === 0 && (isFixedProject || !hasVisiblePinned)" class="mempty">
          {{
            normalizedQuery
              ? t('mobile.noMatchingSessions')
              : isFixedProject
                ? t('mobile.noSessionsInProject')
                : t('sidebar.noSessions')
          }}
        </div>
        <div class="slist" :class="{ 'slist--plain': isFixedProject }">
          <MobileSessionRow
            v-for="s in flatRows"
            :key="s.id"
            :session="s"
            :active="s.id === activeId"
            :show-project="!isFixedProject"
            :attention-count="attentionBySession[s.id] ?? 0"
            :unread="unreadBySession[s.id] ?? false"
            @select="(id) => emit('select', id)"
            @menu="openSessionSheet"
          />
        </div>
        <div v-if="isFixedProject && fixedGroup && (fixedGroup.hasMore || fixedGroup.loadingMore)" class="mshow-more-row">
          <button
            type="button"
            class="mshow-more"
            :disabled="fixedGroup.loadingMore"
            @click.stop="emit('loadMore', fixedGroup.workspace.id)"
          >
            {{ fixedGroup.loadingMore ? t('sidebar.loadingMore') : t('sidebar.showMore') }}
          </button>
        </div>
        <div v-else-if="!isFixedProject && flatHasMore" class="mshow-more-row">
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
          <button type="button" class="m-sheet-row" @click="togglePinFromSheet">
            <Icon :name="sheetPinned ? 'unpin' : 'pin'" size="sm" />
            <span>{{ sheetPinned ? t('sidebar.unpin') : t('sidebar.pin') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="toggleUnreadFromSheet">
            <Icon name="mail" size="sm" />
            <span>{{ sheetUnread ? t('sidebar.markRead') : t('sidebar.markUnread') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="startSheetRename">
            <Icon name="pencil" size="sm" />
            <span>{{ t('sidebar.rename') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="sheetSession && archiveFromSheet(sheetSession.id)">
            <Icon name="archive" size="sm" />
            <span>{{ t('sidebar.archive') }}</span>
          </button>
          <button
            type="button"
            class="m-sheet-row is-danger"
            @click="sheetSession && deleteFromSheet(sheetSession.id)"
          >
            <Icon name="trash" size="sm" />
            <span>{{ t('sidebar.delete') }}</span>
          </button>
        </div>
        <div v-else class="msl-sheet-rename">
          <Input v-model="renameInput" size="md" :placeholder="t('sidebar.rename')" @keydown.enter="onRenameEnter" />
          <Button variant="primary" size="md" :disabled="!renameInput.trim()" @click="submitSheetRename">
            {{ t('remoteControl.save') }}
          </Button>
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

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

.slist {
  padding: 2px 20px 20px;
}
.msl-pinned {
  margin-bottom: var(--space-1);
}
.msl-pinned-row {
  padding: 0 20px;
}
.msl-pinned-grp:first-child {
  margin-top: 0;
}

.msl--compact .msl-controls {
  padding: 0 var(--space-3) var(--space-2);
}
.msl--compact .slist {
  padding: 2px 12px 20px;
}
.msl--compact .msl-pinned-row {
  padding: 0 12px;
}

.msl-sheet-menu {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.msl-sheet-rename {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
</style>
