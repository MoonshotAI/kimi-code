<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ConversationStatus, PermissionMode, PinnedEntry, Session, WorkspaceGroup } from '../../types';
import type { FsBrowseResult } from '../../core/api';
import {
  copyTextToClipboard,
  isRcLocation,
  readDeviceIdFromLocation,
  stripRcDevicePrefix,
  type MainView,
} from '../../core/lib';
import { toast } from '../../client/client';
import { useIsWideMobile } from '../../client/composables';
import { projectsStore } from '../../client/stores';
import { AddWorkspaceDialog, BottomSheet } from '../../features';
import { Avatar, Button, Icon, Input, isImeKeyEvent } from '../../ui';
import { useRemoteControl } from '../../composables/useRemoteControl';
import { ProjectShellKey } from '../projects/useProjectShell';
import { projectMenuKind } from '../../features/projects/useTowerProjectList';
import MobileTabBar, { type MobileTabKey } from './MobileTabBar.vue';
import MobileSessionListView from './MobileSessionListView.vue';
import MobileTowerView from './MobileTowerView.vue';
import MobileProjectsView from './MobileProjectsView.vue';
import MobileDevicesView from './MobileDevicesView.vue';
import MobileDeviceDetail from './MobileDeviceDetail.vue';
import MobileChatHeader from './MobileChatHeader.vue';
import { buildMobileUrl, parseMobileLocation, type NarrowDetail, type OverlayPage } from './mobileRoute';

const props = withDefaults(
  defineProps<{
    groups: WorkspaceGroup[];
    flatSessions: Session[];
    pinnedSessions: Session[];
    flatHasMore?: boolean;
    flatLoadingMore?: boolean;
    activeWorkspaceId: string | null;
    activeId: string;
    mainView?: MainView;
    pinnedIds?: string[];
    pinnedEntries?: PinnedEntry[];
    status: ConversationStatus;
    sessionTitle: string;
    workspaceName?: string;
    userAvatar?: string;
    addProjectError?: string | null;
    allowForkAndSideChat?: boolean;
    addWorkspaces: (paths: string[]) => Promise<boolean>;
    browseFs: (path: string | undefined, signal: AbortSignal) => Promise<FsBrowseResult>;
    searchFs: (root: string, query: string, signal: AbortSignal) => Promise<{ path: string; label: string }[]>;
    getFsHome: () => Promise<{ home: string; recentRoots: string[] }>;
    mkdirFs?: (path: string) => Promise<{ path: string }>;
  }>(),
  {
    flatHasMore: false,
    flatLoadingMore: false,
    pinnedIds: () => [],
    pinnedEntries: () => [],
    workspaceName: '',
    userAvatar: '',
    addProjectError: null,
    allowForkAndSideChat: true,
  },
);

const emit = defineEmits<{
  'update:chatVisible': [visible: boolean];
  selectSession: [sessionId: string];
  newSession: [];
  createInWorkspace: [workspaceId: string];
  renameSession: [id: string, title: string];
  archiveSession: [id: string];
  deleteSession: [id: string];
  deleteWorkspace: [workspaceId: string];
  renameWorkspace: [workspaceId: string, name: string];
  loadMore: [workspaceId: string];
  ensureFlatSessions: [];
  loadMoreFlatSessions: [];
  openSettings: [];
  setPermission: [mode: PermissionMode];
  togglePin: [id: string];
  toggleUnread: [id: string];
  togglePinWorkspace: [workspaceId: string];
  fork: [];
  openSideChat: [];
}>();

const { t } = useI18n();

type WideOverlay =
  | { kind: 'deviceDetail'; deviceId: string }
  | { kind: 'addProject' };

const isWideMobile = useIsWideMobile();
const initialNav =
  typeof window !== 'undefined'
    ? parseMobileLocation({ pathname: window.location.pathname, search: window.location.search })
    : { narrow: null, activeTab: 'sessions' as MobileTabKey };
const activeTab = ref<MobileTabKey>(initialNav.activeTab);
const narrowDetail = ref<NarrowDetail | null>(initialNav.narrow);
const wideProjectFilterId = ref<string | null>(null);
const wideOverlay = ref<WideOverlay | null>(null);

const rc = useRemoteControl();
const projectShell = inject(ProjectShellKey, null);
const activeProjectId = computed(() => projectShell?.projectId.value);

let savedViewportContent: string | null | undefined;

function onZoomGestureStart(event: Event): void {
  event.preventDefault();
}

function onMultiTouchMove(event: TouchEvent): void {
  if (event.touches.length > 1) event.preventDefault();
}

let skipNextUrlSync = false;
let restoringHistory = false;

function targetNarrowForUrl(): NarrowDetail | null {
  if (isWideMobile.value) {
    return props.activeId ? { kind: 'chat', sessionId: props.activeId } : null;
  }
  if (narrowDetail.value?.kind === 'chat') {
    const sessionId = narrowDetail.value.sessionId || props.activeId;
    return sessionId ? { kind: 'chat', sessionId } : { kind: 'chat' };
  }
  return narrowDetail.value;
}

function writeMobileUrl(mode: 'push' | 'replace'): void {
  if (typeof window === 'undefined' || !window.history) return;
  const target = buildMobileUrl(
    { pathname: window.location.pathname, search: window.location.search, hash: window.location.hash },
    targetNarrowForUrl(),
    activeTab.value,
  );
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === target) return;
  const state = { ...window.history.state };
  if (mode === 'push') window.history.pushState(state, '', target);
  else window.history.replaceState(state, '', target);
}

function onPopState(): void {
  if (typeof window === 'undefined') return;
  skipNextUrlSync = true;
  restoringHistory = true;
  setTimeout(() => {
    restoringHistory = false;
  }, 0);
  const parsed = parseMobileLocation({
    pathname: window.location.pathname,
    search: window.location.search,
  });
  activeTab.value = parsed.activeTab;
  narrowDetail.value = parsed.narrow;
}

watch(
  () => [props.mainView, props.activeId] as const,
  ([mainView, activeId], prev) => {
    if (narrowDetail.value?.kind === 'chat' && activeId && narrowDetail.value.sessionId !== activeId) {
      narrowDetail.value = { kind: 'chat', sessionId: activeId };
    }
    if (narrowDetail.value?.kind === 'chat' && !activeId && prev[1] && mainView === 'chat' && !restoringHistory) {
      narrowDetail.value = { kind: 'chat' };
    }
    if (isWideMobile.value || narrowDetail.value !== null || mainView !== 'chat') return;
    const prevActiveId = prev[1];
    if (activeId && activeId !== prevActiveId) {
      activeTab.value = activeProjectId.value !== undefined ? 'tower' : 'sessions';
      narrowDetail.value = { kind: 'chat', sessionId: activeId };
    } else if (!activeId && prevActiveId && !restoringHistory) {
      activeTab.value = 'sessions';
      narrowDetail.value = { kind: 'chat' };
    }
  },
);

watch(
  [narrowDetail, activeTab, () => props.activeId],
  () => {
    if (skipNextUrlSync) {
      skipNextUrlSync = false;
      return;
    }
    writeMobileUrl('replace');
  },
  { flush: 'post' },
);

onMounted(() => {
  void rc.open();
  if (typeof window !== 'undefined') {
    if (!isRcLocation(window.location) && readDeviceIdFromLocation(window.location) !== undefined) {
      window.history.replaceState(
        { ...window.history.state },
        '',
        stripRcDevicePrefix(window.location.pathname) + window.location.search + window.location.hash,
      );
    }
    window.addEventListener('popstate', onPopState);
  }
  if (typeof document === 'undefined') return;
  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewportMeta) {
    savedViewportContent = viewportMeta.getAttribute('content');
    const base = (savedViewportContent ?? 'width=device-width, initial-scale=1')
      .replace(/,?\s*user-scalable=(no|yes)/gi, '')
      .replace(/,?\s*maximum-scale=[^,]+/gi, '')
      .replace(/,\s*,/g, ',')
      .replace(/^,\s*|\s*,$/g, '');
    viewportMeta.setAttribute('content', `${base}, maximum-scale=1, user-scalable=no`);
  }
  document.body.classList.add('m-disable-zoom');
  document.addEventListener('gesturestart', onZoomGestureStart, { passive: false });
  document.addEventListener('touchmove', onMultiTouchMove, { passive: false });
});

watch(
  isWideMobile,
  (wide) => {
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('m-duo-wide', wide);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('popstate', onPopState);
  }
  if (typeof document !== 'undefined') {
    document.body.classList.remove('m-duo-wide');
    document.body.classList.remove('m-disable-zoom');
    document.removeEventListener('gesturestart', onZoomGestureStart);
    document.removeEventListener('touchmove', onMultiTouchMove);
    const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (viewportMeta && savedViewportContent !== undefined) {
      if (savedViewportContent === null) viewportMeta.removeAttribute('content');
      else viewportMeta.setAttribute('content', savedViewportContent);
    }
  }
});

const narrowInChat = computed(() => !isWideMobile.value && narrowDetail.value?.kind === 'chat');
const narrowAtRoot = computed(() => !isWideMobile.value && narrowDetail.value === null);

const chatVisibleInShell = computed(() =>
  isWideMobile.value ? true : narrowDetail.value?.kind === 'chat',
);

watch(
  chatVisibleInShell,
  (visible) => emit('update:chatVisible', visible),
  { immediate: true },
);

const currentDeviceLabel = computed(() => {
  const devices = rc.devices.value ?? [];
  const byStatus = devices.find((d) => d.device_id === rc.status.value?.device_id);
  if (byStatus) return byStatus.alias;
  if (devices.length === 1) return devices[0]!.alias;
  return rc.status.value?.device_name || '';
});

const rootTitle = computed(() => {
  if (activeTab.value === 'tower') return t('mobile.tabTower');
  if (activeTab.value === 'projects') return t('mobile.tabProjects');
  if (activeTab.value === 'devices') return t('mobile.tabDevices');
  return t('mobile.tabSessions');
});

const chatHeaderTitle = computed(() => {
  if (!props.activeId) return t('mobile.newChatTitle');
  return props.sessionTitle || t('mobile.tabSessions');
});

const chatHeaderSubtitle = computed(() => {
  const parts = [props.workspaceName, currentDeviceLabel.value].filter((s) => s.trim().length > 0);
  return parts.join(' · ');
});

function onSelectTab(tab: MobileTabKey): void {
  activeTab.value = tab;
  wideProjectFilterId.value = null;
  narrowDetail.value = null;
  writeMobileUrl('replace');
}

function backToList(tab?: MobileTabKey): void {
  if (tab !== undefined) activeTab.value = tab;
  narrowDetail.value = null;
  writeMobileUrl('replace');
}

function onPickSession(sessionId: string): void {
  emit('selectSession', sessionId);
  if (!isWideMobile.value) {
    narrowDetail.value = { kind: 'chat', sessionId };
    writeMobileUrl('push');
  } else {
    wideOverlay.value = null;
  }
}

function onCreateSession(): void {
  emit('newSession');
  if (!isWideMobile.value) {
    narrowDetail.value = { kind: 'chat' };
    writeMobileUrl('push');
  } else {
    wideOverlay.value = null;
  }
}

function onCreateInWorkspace(workspaceId: string): void {
  emit('createInWorkspace', workspaceId);
  if (!isWideMobile.value) {
    narrowDetail.value = { kind: 'chat' };
    writeMobileUrl('push');
  } else {
    wideProjectFilterId.value = null;
    wideOverlay.value = null;
  }
}

function onOpenProject(workspaceId: string): void {
  if (isWideMobile.value) {
    wideProjectFilterId.value = workspaceId;
    activeTab.value = 'projects';
  } else {
    narrowDetail.value = { kind: 'projectSessions', workspaceId };
    writeMobileUrl('push');
  }
}

function onOpenDevice(deviceId: string): void {
  if (isWideMobile.value) {
    wideOverlay.value = { kind: 'deviceDetail', deviceId };
  } else {
    narrowDetail.value = { kind: 'deviceDetail', deviceId };
    writeMobileUrl('push');
  }
}

function openAddProject(): void {
  if (isWideMobile.value) {
    wideOverlay.value = { kind: 'addProject' };
  } else {
    narrowDetail.value = { kind: 'addProject' };
    writeMobileUrl('push');
  }
}

function closeOverlay(): void {
  if (isWideMobile.value) {
    wideOverlay.value = null;
  } else {
    backToList();
  }
}

const towerViewRef = ref<InstanceType<typeof MobileTowerView> | null>(null);
const towerMenuId = ref<string | null>(null);
const towerMenuRestoreFocus = ref(true);
const towerMenuTarget = computed(() =>
  towerMenuId.value === null ? undefined : projectsStore().projects.find((p) => p.id === towerMenuId.value),
);
const towerMenuKind = computed(() =>
  towerMenuId.value === null ? 'project' : projectMenuKind(projectsStore().projects, towerMenuId.value),
);

function onOpenTowerProject(projectId: string): void {
  void projectShell?.openProject(projectId);
  if (isWideMobile.value) {
    wideOverlay.value = null;
    return;
  }
  const chatId = projectsStore().projects.find((p) => p.id === projectId)?.coordinatorSessionId;
  if (chatId !== undefined) {
    narrowDetail.value = { kind: 'chat', sessionId: chatId };
    writeMobileUrl('push');
  }
}

function openNewTowerProject(): void {
  if (projectShell) projectShell.newProjectOpen.value = true;
}

function openTowerMenu(projectId: string): void {
  towerMenuRestoreFocus.value = true;
  towerMenuId.value = projectId;
}

function closeTowerMenu(): void {
  towerMenuId.value = null;
}

function onTowerMenuAct(action: 'settings' | 'rename' | 'archive' | 'restore' | 'locate' | 'delete'): void {
  const id = towerMenuId.value;
  if (action === 'rename') towerMenuRestoreFocus.value = false;
  closeTowerMenu();
  if (!id || !projectShell) return;
  if (action === 'settings') projectShell.openSettings(id);
  else if (action === 'rename') towerViewRef.value?.startRename(id);
  else if (action === 'archive') void projectShell.archiveProject(id);
  else if (action === 'restore') void projectShell.restoreProject(id);
  else if (action === 'locate') void projectShell.locateProject(id);
  else projectShell.deletingId.value = id;
}

const wsMenuId = ref<string | null>(null);
const wsMenuMode = ref<'menu' | 'rename'>('menu');
const wsRenameValue = ref('');

const wsMenuTarget = computed(() =>
  props.groups.find((g) => g.workspace.id === wsMenuId.value)?.workspace,
);

const wsMenuTargetPinned = computed(() =>
  props.pinnedEntries.some((e) => e.kind === 'workspace' && e.group.workspace.id === wsMenuId.value),
);

function openProjectMenu(workspaceId: string): void {
  const group = props.groups.find((g) => g.workspace.id === workspaceId);
  wsMenuId.value = workspaceId;
  wsMenuMode.value = 'menu';
  wsRenameValue.value = group?.workspace.name ?? '';
}

function closeProjectMenu(): void {
  wsMenuId.value = null;
}

function onProjectMenuCreateSession(): void {
  const id = wsMenuId.value;
  closeProjectMenu();
  if (id) onCreateInWorkspace(id);
}

function togglePinProjectMenu(): void {
  const id = wsMenuId.value;
  closeProjectMenu();
  if (id) emit('togglePinWorkspace', id);
}

function openProjectRename(): void {
  if (!wsMenuTarget.value) return;
  wsRenameValue.value = wsMenuTarget.value.name;
  wsMenuMode.value = 'rename';
}

function submitProjectRename(): void {
  const name = wsRenameValue.value.trim();
  if (!wsMenuId.value || !name) return;
  emit('renameWorkspace', wsMenuId.value, name);
  closeProjectMenu();
}
function onRenameEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  submitProjectRename();
}

async function copyProjectPath(): Promise<void> {
  const root = wsMenuTarget.value?.root;
  if (!root) return;
  const ok = await copyTextToClipboard(root);
  closeProjectMenu();
  if (ok) toast({ variant: 'success', title: t('remoteControl.copied') });
}

function removeProject(): void {
  const id = wsMenuId.value;
  closeProjectMenu();
  if (!id) return;
  if (narrowDetail.value?.kind === 'projectSessions' && narrowDetail.value.workspaceId === id) {
    backToList('projects');
  }
  emit('deleteWorkspace', id);
}

const activeOverlay = computed<OverlayPage | null>(() => {
  if (isWideMobile.value) return wideOverlay.value;
  const d = narrowDetail.value;
  if (!d || d.kind === 'chat') return null;
  return d;
});

const overlayTitle = computed(() => {
  const o = activeOverlay.value;
  if (!o) return '';
  if (o.kind === 'addProject') return t('workspace.addTitle');
  if (o.kind === 'deviceDetail') return t('mobile.deviceDetailTitle');
  const g = props.groups.find((x) => x.workspace.id === o.workspaceId);
  return g?.workspace.name ?? t('mobile.tabProjects');
});

const filteredProjectName = computed(() => {
  if (!wideProjectFilterId.value) return '';
  return props.groups.find((g) => g.workspace.id === wideProjectFilterId.value)?.workspace.name ?? '';
});

const adding = ref(false);

async function onAddProjects(paths: string[]): Promise<void> {
  if (adding.value || paths.length === 0) return;
  adding.value = true;
  try {
    const ok = await props.addWorkspaces(paths);
    if (ok) {
      wideProjectFilterId.value = null;
      closeOverlay();
      activeTab.value = 'projects';
    }
  } finally {
    adding.value = false;
  }
}

const listSharedProps = computed(() => ({
  groups: props.groups,
  flatSessions: props.flatSessions,
  pinnedSessions: props.pinnedSessions,
  pinnedIds: props.pinnedIds,
  pinnedEntries: props.pinnedEntries,
  flatHasMore: props.flatHasMore,
  flatLoadingMore: props.flatLoadingMore,
  activeWorkspaceId: props.activeWorkspaceId,
  activeId: props.activeId,
  onSelect: onPickSession,
  onCreateInWorkspace: onCreateInWorkspace,
  onMenuProject: openProjectMenu,
  onRename: (id: string, title: string) => emit('renameSession', id, title),
  onArchive: (id: string) => emit('archiveSession', id),
  onDelete: (id: string) => emit('deleteSession', id),
  onTogglePin: (id: string) => emit('togglePin', id),
  onToggleUnread: (id: string) => emit('toggleUnread', id),
  onLoadMore: (id: string) => emit('loadMore', id),
  onEnsureFlatSessions: () => emit('ensureFlatSessions'),
  onLoadMoreFlatSessions: () => emit('loadMoreFlatSessions'),
}));

defineExpose({ openAddProject });
</script>

<template>
  <div class="ms-chrome" :class="{ 'ms-chrome--wide': isWideMobile }">
    <aside v-show="isWideMobile || narrowDetail === null" class="ms-sidebar">
      <template v-if="isWideMobile && wideProjectFilterId">
        <div class="ms-filter-head">
          <button type="button" class="ms-filter-pill" @click="wideProjectFilterId = null; activeTab = 'sessions'">
            <Icon name="chevron-left" size="sm" />
            <span>{{ filteredProjectName }}</span>
          </button>
          <button
            type="button"
            class="ms-icon-btn"
            :aria-label="t('sidebar.newChat')"
            @click="onCreateInWorkspace(wideProjectFilterId)"
          >
            <Icon name="chat-new" size="md" />
          </button>
        </div>
        <div class="ms-list-body">
          <MobileSessionListView
            v-bind="listSharedProps"
            compact
            :fixed-workspace-id="wideProjectFilterId"
            :show-mode-switch="false"
            :show-search="false"
          />
        </div>
      </template>

      <template v-else>
        <div class="ms-list-head">
          <div class="ms-lh-top">
            <button
              type="button"
              class="ms-avatar-btn"
              :aria-label="t('mobile.settingsTitle')"
              @click="emit('openSettings')"
            >
              <Avatar :src="userAvatar || undefined" size="lg" shape="circle" aria-hidden="true" />
            </button>
            <h1 class="ms-big-title">{{ rootTitle }}</h1>
            <button
              v-if="activeTab === 'sessions'"
              type="button"
              class="ms-head-circle"
              :aria-label="t('sidebar.newChat')"
              @click="onCreateSession"
            >
              <Icon name="chat-new" size="lg" />
            </button>
            <button
              v-else-if="activeTab === 'tower'"
              type="button"
              class="ms-head-circle"
              :aria-label="t('projects.sidebar.new')"
              data-testid="mobile-new-tower-project"
              @click="openNewTowerProject"
            >
              <Icon name="plus" size="md" />
            </button>
            <button
              v-else-if="activeTab === 'projects'"
              type="button"
              class="ms-head-circle"
              :aria-label="t('workspace.addTitle')"
              @click="openAddProject"
            >
              <Icon name="plus" size="md" />
            </button>
            <button
              v-else
              type="button"
              class="ms-head-circle"
              :aria-label="t('remoteControl.refreshDevices')"
              @click="void rc.refreshDevices(); void rc.loadStatus()"
            >
              <Icon name="refresh" size="sm" />
            </button>
          </div>
        </div>

        <div class="ms-list-body">
          <div v-show="activeTab === 'sessions'" class="ms-tab-pane">
            <div class="ms-new-chat-bar">
              <button type="button" class="ms-new-chat-btn" @click="onCreateSession">
                <Icon name="chat-new" size="md" class="ms-new-chat-icon" />
                <span>{{ t('sidebar.newChat') }}</span>
              </button>
            </div>
            <MobileSessionListView
              v-bind="listSharedProps"
              :compact="isWideMobile"
            />
          </div>
          <div v-show="activeTab === 'tower'" class="ms-tab-pane">
            <MobileTowerView
              ref="towerViewRef"
              :active="activeTab === 'tower'"
              :active-project-id="activeProjectId"
              :menu-project-id="towerMenuId"
              :compact="isWideMobile"
              @open="onOpenTowerProject"
              @new="openNewTowerProject"
              @menu="openTowerMenu"
              @rename="(id, name) => void projectShell?.renameProject(id, name)"
              @restore="(id) => void projectShell?.restoreProject(id)"
            />
          </div>
          <div v-show="activeTab === 'projects'" class="ms-tab-pane">
            <MobileProjectsView :groups="groups" @open-project="onOpenProject" @menu="openProjectMenu" />
          </div>
          <div v-show="activeTab === 'devices'" class="ms-tab-pane">
            <MobileDevicesView :controller="rc" @open-device="onOpenDevice" />
          </div>
        </div>
      </template>
    </aside>

    <div v-show="!isWideMobile && narrowDetail === null" class="ms-bottom-tabs">
      <MobileTabBar :model-value="activeTab" @update:model-value="onSelectTab" />
    </div>

    <aside v-show="isWideMobile" class="ms-rail">
      <MobileTabBar :model-value="activeTab" vertical @update:model-value="onSelectTab" />
      <button
        type="button"
        class="ms-rail-avatar"
        :aria-label="t('mobile.settingsTitle')"
        @click="emit('openSettings')"
      >
        <Avatar :src="userAvatar || undefined" size="lg" shape="circle" aria-hidden="true" />
      </button>
    </aside>

    <div v-show="isWideMobile || narrowInChat" class="ms-chat-head">
      <MobileChatHeader
        :title="chatHeaderTitle"
        :subtitle="chatHeaderSubtitle"
        :permission="status.permission"
        :show-back="!isWideMobile"
        :can-manage-session="Boolean(activeId)"
        :pinned="pinnedIds.includes(activeId)"
        :allow-fork-and-side-chat="allowForkAndSideChat"
        @back="backToList()"
        @set-permission="(m) => emit('setPermission', m)"
        @toggle-pin="emit('togglePin', activeId)"
        @fork="emit('fork')"
        @open-side-chat="emit('openSideChat')"
        @rename="(title) => emit('renameSession', activeId, title)"
        @archive="emit('archiveSession', activeId); backToList()"
        @delete-session="emit('deleteSession', activeId); backToList()"
      />
    </div>

    <section v-if="activeOverlay" class="ms-cover">
      <header class="m-nav-bar">
        <button type="button" class="ms-cover-back" :aria-label="t('mobile.back')" @click="closeOverlay">
          <Icon name="chevron-left" size="lg" />
        </button>
        <div class="ms-cover-title">{{ overlayTitle }}</div>
        <button
          v-if="activeOverlay.kind === 'projectSessions'"
          type="button"
          class="ms-cover-action"
          :aria-label="t('sidebar.newChat')"
          @click="onCreateInWorkspace(activeOverlay.workspaceId)"
        >
          <Icon name="chat-new" size="md" />
        </button>
        <span v-else class="ms-cover-spacer" />
      </header>

      <div class="ms-cover-body">
        <MobileSessionListView
          v-if="activeOverlay.kind === 'projectSessions'"
          v-bind="listSharedProps"
          :fixed-workspace-id="activeOverlay.workspaceId"
          :show-mode-switch="false"
        />
        <MobileDeviceDetail
          v-else-if="activeOverlay.kind === 'deviceDetail'"
          :controller="rc"
          :device-id="activeOverlay.deviceId"
          @closed="closeOverlay"
        />
        <AddWorkspaceDialog
          v-else-if="activeOverlay.kind === 'addProject'"
          embedded
          multiple
          :browse-fs="browseFs"
          :search-fs="searchFs"
          :get-fs-home="getFsHome"
          :mkdir-fs="mkdirFs"
          :default-path="status.cwd"
          :error="addProjectError"
          @add-many="(paths) => void onAddProjects(paths)"
          @close="closeOverlay"
        />
      </div>
    </section>

    <Teleport to="body">
      <BottomSheet
        class="ms-ws-sheet"
        :model-value="towerMenuId !== null"
        :title="towerMenuTarget?.name ?? ''"
        :restore-focus-on-close="towerMenuRestoreFocus"
        @update:model-value="(open) => { if (!open) closeTowerMenu(); }"
      >
        <div class="ms-ws-menu" data-testid="mobile-tower-menu">
          <button
            v-if="towerMenuKind === 'folder-missing'"
            type="button"
            class="m-sheet-row"
            data-project-action="locate"
            @click="onTowerMenuAct('locate')"
          >
            <Icon name="tower-locate-folder" size="md" />
            <span>{{ t('projects.page.locateFolder') }}</span>
          </button>
          <button
            v-if="towerMenuKind === 'archived'"
            type="button"
            class="m-sheet-row"
            data-project-action="restore"
            @click="onTowerMenuAct('restore')"
          >
            <Icon name="undo" size="md" />
            <span>{{ t('projects.page.restore') }}</span>
          </button>
          <template v-else>
            <button type="button" class="m-sheet-row" data-project-action="settings" @click="onTowerMenuAct('settings')">
              <Icon name="settings" size="md" />
              <span>{{ t('projects.sidebar.settings') }}</span>
            </button>
            <button type="button" class="m-sheet-row" data-project-action="rename" @click="onTowerMenuAct('rename')">
              <Icon name="pencil" size="md" />
              <span>{{ t('projects.sidebar.rename') }}</span>
            </button>
            <button type="button" class="m-sheet-row" data-project-action="archive" @click="onTowerMenuAct('archive')">
              <Icon name="archive" size="md" />
              <span>{{ t('projects.sidebar.archive') }}</span>
            </button>
          </template>
          <button type="button" class="m-sheet-row is-danger" data-project-action="delete" @click="onTowerMenuAct('delete')">
            <Icon name="trash" size="md" />
            <span>{{ t('projects.sidebar.delete') }}</span>
          </button>
        </div>
      </BottomSheet>
    </Teleport>

    <Teleport to="body">
      <BottomSheet
        class="ms-ws-sheet"
        :model-value="wsMenuId !== null"
        :title="wsMenuMode === 'rename' ? t('sidebar.rename') : (wsMenuTarget?.name ?? '')"
        :show-back="wsMenuMode === 'rename'"
        @update:model-value="(open) => { if (!open) closeProjectMenu(); }"
        @back="wsMenuMode = 'menu'"
      >
        <div v-if="wsMenuMode === 'menu'" class="ms-ws-menu">
          <button type="button" class="m-sheet-row" @click="togglePinProjectMenu">
            <Icon :name="wsMenuTargetPinned ? 'unpin' : 'pin'" size="md" />
            <span>{{ wsMenuTargetPinned ? t('sidebar.unpin') : t('sidebar.pin') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="onProjectMenuCreateSession">
            <Icon name="chat-new" size="md" />
            <span>{{ t('workspace.newInGroup') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="openProjectRename">
            <Icon name="pencil" size="md" />
            <span>{{ t('sidebar.rename') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="void copyProjectPath()">
            <Icon name="copy" size="md" />
            <span>{{ t('sidebar.copyPath') }}</span>
          </button>
          <button type="button" class="m-sheet-row is-danger" @click="removeProject">
            <Icon name="trash" size="md" />
            <span>{{ t('sidebar.removeWorkspace') }}</span>
          </button>
        </div>
        <div v-else class="ms-ws-rename">
          <Input
            v-model="wsRenameValue"
            size="md"
            :placeholder="t('sidebar.rename')"
            @keydown.enter="onRenameEnter"
          />
          <Button
            variant="primary"
            size="md"
            :disabled="!wsRenameValue.trim()"
            @click="void submitProjectRename()"
          >
            {{ t('remoteControl.save') }}
          </Button>
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.ms-chrome {
  position: absolute;
  inset: 0;
  z-index: 10;
  pointer-events: none;
}
.ms-sidebar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: calc(56px + var(--safe-bottom, 0px));
  z-index: 11;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
}
.ms-list-head {
  flex: none;
  padding: max(var(--safe-top, 0px), 12px) var(--space-4) var(--space-2);
  background: var(--color-bg);
}
.ms-lh-top {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 52px;
}
.ms-avatar-btn {
  flex: none;
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-surface-sunken);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.ms-big-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 26px;
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  letter-spacing: -0.3px;
}
.ms-head-circle {
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  border: none;
  background: var(--color-surface-sunken);
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.ms-head-circle:active {
  opacity: 0.8;
}
.ms-list-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
.ms-tab-pane {
  height: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.ms-new-chat-bar {
  flex: none;
  padding: var(--space-1) var(--space-4) var(--space-2);
}
.ms-new-chat-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 42px;
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 15px;
  font-weight: var(--weight-medium);
  cursor: pointer;
  text-align: left;
}
.ms-new-chat-btn:active {
  background: var(--color-hover);
}
.ms-new-chat-icon {
  flex: none;
}
.ms-filter-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: max(var(--safe-top, 0px), 14px) var(--space-3) var(--space-2);
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.ms-filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 82%;
  height: 32px;
  padding: 0 var(--space-3) 0 var(--space-2);
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.ms-filter-pill span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ms-icon-btn {
  width: 36px;
  height: 36px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.ms-bottom-tabs {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 13;
  pointer-events: auto;
}

.ms-rail {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  width: 64px;
  z-index: 11;
  pointer-events: auto;
  background: var(--color-bg);
  border-left: var(--p-hairline) solid var(--color-line);
  display: flex;
  flex-direction: column;
  padding-top: max(14px, var(--safe-top, 0px));
  padding-bottom: var(--safe-bottom, 0px);
  box-sizing: border-box;
}
.ms-rail-avatar {
  margin: auto auto 14px;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  border: none;
  padding: 0;
  background: var(--color-surface-sunken);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.ms-chat-head {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 12;
  pointer-events: auto;
}

.ms-cover {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 14;
  pointer-events: auto;
  background: var(--color-bg);
  display: flex;
  flex-direction: column;
}
.ms-cover-back {
  flex: none;
  width: 40px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}
.ms-cover-back svg {
  width: 28px;
  height: 28px;
}
.ms-cover-title {
  flex: 1;
  min-width: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ms-cover-action {
  flex: none;
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-surface-sunken);
  color: var(--color-text);
  cursor: pointer;
}
.ms-cover-spacer {
  flex: none;
  width: 32px;
}
.ms-cover-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.ms-ws-menu {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.ms-ws-rename {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) calc(var(--space-3) + var(--safe-bottom, 0px));
}
/* Duo inner screen three-column placement for shared pieces */
.ms-chrome--wide .ms-sidebar {
  top: 0;
  bottom: 0;
  left: 0;
  width: 280px;
  right: auto;
  border-right: var(--p-hairline) solid var(--color-line);
}
.ms-chrome--wide .ms-list-head {
  padding-top: max(var(--safe-top, 0px), 14px);
}
.ms-chrome--wide .ms-big-title {
  font-size: 20px;
}
.ms-chrome--wide .ms-avatar-btn {
  display: none;
}
.ms-chrome--wide .ms-chat-head {
  left: 280px;
  right: 64px;
}
.ms-chrome--wide .ms-cover {
  left: 280px;
  right: 64px;
}
.ms-chrome--wide .ms-rail-avatar {
  margin-bottom: var(--space-1);
}

@media (max-height: 700px) {
  .ms-sidebar .ms-big-title {
    font-size: 22px;
  }
  .ms-sidebar .ms-lh-top {
    min-height: 44px;
  }
}
</style>

<style>
body.m-disable-zoom {
  touch-action: pan-x pan-y;
}

.app.mobile > .con {
  position: absolute;
  top: calc(44px + max(var(--safe-top, 0px), 6px));
  left: 0;
  right: 0;
  bottom: 0;
  width: auto;
  height: auto;
  max-width: none;
  z-index: 1;
}

body.m-duo-wide {
  --safe-bottom: min(env(safe-area-inset-bottom, 0px), 20px);
}
body.m-duo-wide .app.mobile > .con {
  left: 280px;
  right: 64px;
}
body.m-duo-wide .app.mobile :is(.con.mobile, .global-preview.mobile) .composer {
  padding-bottom: var(--safe-bottom, 0px);
}

.app.mobile .con.mobile .panes:not(.is-transcript) .content-wrap {
  padding-bottom: 0 !important;
}
.app.mobile .con.mobile .panes:not(.is-transcript) .empty-spacer:not(.empty-tail) {
  order: 0;
  flex: 1 1 0;
}
.app.mobile .con.mobile .empty-hint {
  order: 1;
  flex: none;
  padding-bottom: 0;
}
.app.mobile .con.mobile .empty-spacer.empty-tail {
  order: 2;
  flex: 1 1 0;
  height: auto;
  min-height: 0;
  padding: 0;
}
.app.mobile .con.mobile .ws-pill-row {
  order: 3;
  flex: none;
}
.app.mobile .con.mobile .empty-composer {
  order: 4;
  flex: none;
}
.app.mobile .con.mobile .empty-logo {
  width: min(220px, 54vw);
}

.app.mobile :is(.con.mobile, .global-preview.mobile) .composer {
  padding: 6px 12px calc(10px + var(--safe-bottom, 0px)) 12px;
  background: transparent;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer.empty-composer {
  width: 100%;
  max-width: 100%;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card {
  display: grid;
  grid-template-columns: 50px minmax(0, 1fr) 50px;
  grid-template-rows: auto auto auto auto;
  column-gap: 0;
  row-gap: 0;
  align-items: center;
  padding: 0;
  position: relative;
  background: transparent;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card::after {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card::before {
  content: "";
  position: static;
  grid-column: 1 / -1;
  grid-row: 1 / span 3;
  align-self: stretch;
  justify-self: stretch;
  width: auto;
  height: auto;
  min-height: 50px;
  margin: 0;
  border-radius: 25px;
  background: var(--color-composer-bg);
  border: var(--p-hairline) solid var(--color-composer-line);
  box-shadow: var(--shadow-input);
  box-sizing: border-box;
  z-index: 0;
  pointer-events: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .toolbar,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .toolbar-left,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .toolbar-right,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .toolbar .ui-tip {
  display: contents;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .perm-pill {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .composer-attach {
  grid-column: 1;
  grid-row: 2 / span 2;
  position: relative;
  z-index: 1;
  width: 34px;
  height: 34px;
  min-width: 34px;
  min-height: 34px;
  margin: 0 0 8px;
  padding: 0;
  align-self: end;
  justify-self: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-send-bg-disabled);
  box-shadow: none;
  color: var(--color-text);
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .cin-wrap {
  grid-column: 2;
  grid-row: 2;
  position: relative;
  z-index: 1;
  min-height: 50px;
  height: auto;
  padding: 12px 4px;
  box-sizing: border-box;
  margin: 0;
  display: flex;
  align-items: center;
  background: transparent;
  border: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .input-row {
  width: 100%;
  flex: 1;
  margin: 0;
  align-items: center;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card:is(.has-media, :has(.mode-chips), :has(.ph[data-wm='true'])) .cin-wrap {
  grid-column: 1 / -1;
  padding: 12px 16px 8px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card:is(.has-media, :has(.mode-chips), :has(.ph[data-wm='true'])) :is(.composer-attach, .send, .stop) {
  grid-row: 3;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .ph {
  min-height: 24px;
  margin: 0;
  padding: 0;
  font-size: 16px;
  line-height: 24px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .ph .ProseMirror {
  min-height: 24px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .expand-btn {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .send,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop {
  grid-column: 3;
  grid-row: 2 / span 2;
  position: relative;
  z-index: 2;
  align-self: end;
  justify-self: center;
  width: 34px;
  height: 34px;
  min-width: 34px;
  min-height: 34px;
  margin: 0 0 8px;
  padding: 0;
  border-radius: var(--radius-full);
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card:has(.stop):has(.ph[data-empty='true']):not(.has-media) .send {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card:has(.stop):has(.ph:not([data-empty='true'])) .stop,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card:has(.stop).has-media .stop {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop {
  background: var(--color-send-bg);
  color: var(--color-send-icon);
  border: none;
  box-shadow: var(--shadow-send);
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop:hover,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop.is-armed {
  background: var(--color-send-bg-hover);
  color: var(--color-send-icon);
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop svg {
  width: 26px;
  height: 26px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .stop-esc {
  display: none;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill {
  grid-column: 1 / 3;
  grid-row: 4;
  position: relative;
  z-index: 1;
  justify-self: start;
  align-self: center;
  min-width: 0;
  max-width: 100%;
  height: 30px;
  margin: 4px 0 0 8px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill .mp-name {
  flex: 0 1 auto;
  min-width: 0;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill .mp-name,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill .think-suffix,
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .model-pill .cv {
  color: var(--color-text-muted);
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .ctx-group {
  grid-column: 3;
  grid-row: 4;
  position: relative;
  z-index: 1;
  justify-self: center;
  align-self: center;
  margin-top: 4px;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .composer-media-rail {
  grid-column: 1 / -1;
  grid-row: 1;
  position: relative;
  z-index: 1;
  margin: 0;
  padding: var(--space-2) var(--space-2) 0;
}
.app.mobile :is(.con.mobile, .global-preview.mobile) .composer-card .mode-chips {
  grid-column: 2 / 3;
  grid-row: 3;
  position: relative;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  padding: 0 4px var(--space-2);
}
.app.mobile .global-preview.mobile .sc-composer .ph,
.app.mobile .global-preview.mobile .sc-composer .ph .ProseMirror {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}


/* Draft worktree / project pills above input */
.app.mobile .con.mobile .ws-pill-row {
  display: flex;
  flex-wrap: wrap;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  height: auto;
  padding: 0 12px 8px;
  position: relative;
}
.app.mobile .con.mobile .ws-pill-row .ws-chip,
.app.mobile .con.mobile .ws-pill-row .cp-chip,
.app.mobile .con.mobile .ws-pill-row .chip-trigger {
  height: 32px;
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
}
.app.mobile .con.mobile .ws-pill-row .ws-mascot {
  display: none;
}
.app.mobile .con.mobile .ws-pill-row .ws-panel {
  max-width: calc(100vw - 32px);
  width: min(320px, calc(100vw - 32px));
}

/* Wide inner-screen centered floating sheets */
body.m-duo-wide .sheet-root {
  justify-content: center;
  align-items: center;
  padding: 16px;
  box-sizing: border-box;
}
body.m-duo-wide .sheet-panel {
  width: 400px;
  max-width: calc(100vw - 32px);
  max-height: calc(var(--app-height, 100dvh) * 0.86) !important;
  border-radius: 20px;
  border: var(--p-hairline) solid var(--color-line);
  margin: 0;
  box-sizing: border-box;
}
body.m-duo-wide .sheet-grab {
  display: none;
}
body.m-duo-wide .sheet-body.is-fixed-layout {
  flex: 0 1 auto;
  max-height: calc(var(--app-height, 100dvh) * 0.8);
}
body.m-duo-wide .sheet-body {
  padding-bottom: var(--space-3);
}
body.m-duo-wide .sheet-panel .mqs-safe-bottom {
  height: 4px;
}

/* Wide right-side panel stays inside the main column, between left list and right rail */
body.m-duo-wide .global-preview.mobile {
  position: fixed;
  top: 0;
  bottom: 0;
  left: 280px;
  right: 64px;
  width: auto;
  padding-top: var(--safe-top, 0px);
  border-top: none;
}
body.m-duo-wide .global-preview.mobile.expanded {
  left: 0;
  right: 0;
  width: auto;
}
.app.mobile .tp .tp-body .hl-code {
  font-size: calc(var(--md-b1) - 2px);
}
.app.mobile .u-turn .u-bub {
  font-size: var(--md-b1);
}
.app.mobile .u-bub .attachment-pill,
.app.mobile .u-bub .mention-pill:not(.link-pill) {
  max-width: 100%;
  min-width: 0;
}
.app.mobile .tool-line .tl-head .tl-lead .tl-name {
  flex-shrink: 0;
  min-width: 0;
  max-width: 160px;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app.mobile .context-cue-row .tl-lead .ui-badge {
  display: block;
  flex-shrink: 1;
  min-width: 0;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 16px;
}
.app.mobile .q-bub .q-imgs {
  flex-wrap: wrap;
  max-width: 100%;
}
.app.mobile .q-bub .q-file {
  max-width: 100%;
  min-width: 0;
}
.app.mobile .q-bub .q-file > svg {
  flex-shrink: 0;
}
.app.mobile .q-bub .q-file .q-file-name {
  min-width: 0;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app.mobile .tp-head .tp-titles .tp-title {
  flex-shrink: 1;
  min-width: 0;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app.mobile .tp-head .ed-path {
  display: flex;
  flex-grow: 1;
  flex-shrink: 1;
  min-width: 0;
  align-items: center;
}
.app.mobile .tp-head .ed-path .ed-dir {
  display: inline-flex;
  flex-shrink: 1;
  min-width: 0;
  align-items: center;
}
.app.mobile .tp-head .ed-path .ed-dir-text {
  min-width: 0;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app.mobile .tp-head .ed-path .ed-dir-sep {
  flex-shrink: 0;
}
.app.mobile .tp-head .ed-path .ed-file {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  flex-grow: 0;
  max-width: 60%;
  min-width: 0;
  overflow-x: hidden;
}
.app.mobile .tp-head .ed-path .ed-file-name {
  min-width: 0;
  overflow-x: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
