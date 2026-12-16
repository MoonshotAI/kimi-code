<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PinnedEntry, Session, WorkspaceGroup } from '../../types';
import {
  loadMobileSwitcherViewMode,
  saveMobileSwitcherViewMode,
  type SidebarViewMode,
} from '@moonshot-ai/app-core/lib';
import { SESSIONS_EXPAND_BATCH } from '@moonshot-ai/app-client/client';
import { BottomSheet } from '@moonshot-ai/app-components';
import { Button, Icon, Input, SegmentedControl } from '@moonshot-ai/app-ui';
import MobileSessionRow from './MobileSessionRow.vue';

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
            <div v-if="item.kind === 'workspace'" class="grp msl-pinned-grp">
              <div
                class="grp-hd"
                role="button"
                tabindex="0"
                @click="toggleCollapse(item.group.workspace.id)"
                @keydown.enter="toggleCollapse(item.group.workspace.id)"
              >
                <Icon class="grp-folder" name="folder-closed" size="md" />
                <span class="grp-name">{{ item.group.workspace.name }}</span>
                <span class="grp-sp" />
                <button
                  type="button"
                  class="grp-add"
                  :aria-label="t('workspace.newInGroup')"
                  @click.stop="emit('createInWorkspace', item.group.workspace.id)"
                >
                  <Icon name="plus" size="sm" />
                </button>
                <button
                  type="button"
                  class="grp-more"
                  :aria-label="t('sidebar.options')"
                  @click.stop="emit('menuProject', item.group.workspace.id)"
                >
                  <Icon name="dots-horizontal" size="sm" />
                </button>
                <Icon
                  class="grp-chev"
                  name="chevron-down"
                  size="sm"
                  :style="{ transform: isCollapsed(item.group.workspace.id) ? 'rotate(-90deg)' : 'rotate(0deg)' }"
                />
              </div>
              <div v-show="!isCollapsed(item.group.workspace.id)" class="grp-body">
                <div v-if="item.items.length === 0" class="mempty small">{{ t('sidebar.noSessions') }}</div>
                <MobileSessionRow
                  v-for="s in visibleSessions(item.group, item.items)"
                  :key="s.id"
                  :session="s"
                  :active="s.id === activeId"
                  :show-project="false"
                  :attention-count="attentionBySession[s.id] ?? 0"
                  @select="(id) => emit('select', id)"
                  @menu="openSessionSheet"
                />
                <div v-if="canExpand(item.group, item.items) || canCollapse(item.group)" class="mshow-more-row">
                  <button
                    v-if="canExpand(item.group, item.items)"
                    type="button"
                    class="mshow-more"
                    :disabled="item.group.loadingMore"
                    @click.stop="onExpand(item.group)"
                  >
                    {{ item.group.loadingMore ? t('sidebar.loadingMore') : t('sidebar.showMore') }}
                  </button>
                  <button
                    v-if="canCollapse(item.group)"
                    type="button"
                    class="mshow-more"
                    @click.stop="onCollapse(item.group.workspace.id)"
                  >
                    {{ t('sidebar.showLess') }}
                  </button>
                </div>
              </div>
            </div>
            <div v-else class="msl-pinned-row">
              <MobileSessionRow
                :session="item.session"
                :active="item.session.id === activeId"
                :show-project="true"
                :attention-count="attentionBySession[item.session.id] ?? 0"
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
        <div v-for="{ group, items } in filteredGroups" :key="group.workspace.id" class="grp">
          <div
            class="grp-hd"
            role="button"
            tabindex="0"
            @click="toggleCollapse(group.workspace.id)"
            @keydown.enter="toggleCollapse(group.workspace.id)"
          >
            <Icon class="grp-folder" name="folder-closed" size="md" />
            <span class="grp-name">{{ group.workspace.name }}</span>
            <span class="grp-sp" />
            <button
              type="button"
              class="grp-add"
              :aria-label="t('workspace.newInGroup')"
              @click.stop="emit('createInWorkspace', group.workspace.id)"
            >
              <Icon name="plus" size="sm" />
            </button>
            <button
              type="button"
              class="grp-more"
              :aria-label="t('sidebar.options')"
              @click.stop="emit('menuProject', group.workspace.id)"
            >
              <Icon name="dots-horizontal" size="sm" />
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
            <MobileSessionRow
              v-for="s in visibleSessions(group, items)"
              :key="s.id"
              :session="s"
              :active="s.id === activeId"
              :show-project="false"
              :attention-count="attentionBySession[s.id] ?? 0"
              @select="(id) => emit('select', id)"
              @menu="openSessionSheet"
            />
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
          <Input v-model="renameInput" size="md" :placeholder="t('sidebar.rename')" @keydown.enter="submitSheetRename" />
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
.grp-sp {
  flex: 1;
  min-width: 0;
}
.grp-add,
.grp-more {
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.grp-more:active {
  background: var(--color-hover);
}
.grp-chev {
  flex: none;
  color: var(--color-text-faint);
  transition: transform 0.18s ease;
}
.grp-body {
  padding: 0 20px 0 52px;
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
