<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useContextInspector, useSessionInfoModuleLayout } from '../../core/composables';
import {
  defaultSessionInfoModuleOrder,
  isSessionInfoModuleHidden,
  mergeSessionInfoModuleOrder,
} from '../../core/lib/sessionInfoModules';
import { setSessionInfoPanelOpen, useUiPlugins } from '../../client/plugins';
import { sessionsStore, workspacesStore } from '../../client/stores';
import { SessionInfoPluginCards } from '../../features';
import { sessionWorktreeDisplay, type CompactPhase } from '../../features/support';
import { useSessionInfo, useWorkspaceViews, type PanelTab } from '../../client/composables';
import type { PanelLauncherType } from '../../client/panel';
import SessionInfoContext from './SessionInfoContext.vue';
import SessionInfoFolder from './SessionInfoFolder.vue';
import SessionInfoTabs from './SessionInfoTabs.vue';
import type { SessionInfoMode } from '../../composables/useSessionInfoLayout';
import type { PanelLauncherItem } from '../../lib/panelLauncher';

const props = withDefaults(defineProps<{
  sessionId: string;
  mode: SessionInfoMode;
  ctxUsed?: number;
  ctxMax?: number;
  loopControl?: unknown;
  modelId?: string;
  running?: boolean;
  hasMessages?: boolean;
  compactPhase?: CompactPhase;
  tabs?: PanelTab[];
  available?: PanelLauncherItem[];
}>(), {
  running: false,
  hasMessages: true,
  compactPhase: 'idle',
  tabs: () => [],
  available: () => [],
});

const emit = defineEmits<{
  openPr: [url: string];
  openDiff: [root: string];
  activate: [id: string];
  open: [type: PanelLauncherType];
  showTabs: [];
  compact: [];
  cancelCompact: [];
}>();

const { t } = useI18n();
const { contextInspectorEnabled } = useContextInspector();
const { sessionCards } = useUiPlugins();
const { layout: moduleLayout } = useSessionInfoModuleLayout();
const {
  rows: sessionInfoRows,
  contextState: sessionInfoContextState,
  foldersForSession,
  observe,
  unobserve,
  observeContext,
  unobserveContext,
  refreshContext,
  refreshing: sessionInfoRefreshing,
  refresh: refreshSessionInfo,
} = useSessionInfo();
const rows = computed(() => sessionInfoRows(props.sessionId));
const contextState = computed(() => sessionInfoContextState(props.sessionId));
const showFolders = ref(false);
let folderLoadingTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => rows.value.map(row => row.state.status), (statuses) => {
  if (folderLoadingTimer !== undefined) clearTimeout(folderLoadingTimer);
  folderLoadingTimer = undefined;
  showFolders.value = statuses.some(status => status !== 'loading');
  if (showFolders.value || !statuses.includes('loading')) return;
  folderLoadingTimer = setTimeout(() => {
    showFolders.value = true;
    folderLoadingTimer = undefined;
  }, 150);
}, { immediate: true });
onMounted(() => {
  setSessionInfoPanelOpen(true);
});

onScopeDispose(() => {
  setSessionInfoPanelOpen(false);
  if (folderLoadingTimer !== undefined) clearTimeout(folderLoadingTimer);
});
const folderSignature = computed(() =>
  JSON.stringify(foldersForSession(props.sessionId).map(folder => [folder.path, folder.primary])),
);

watch(
  [() => props.sessionId, folderSignature],
  ([sessionId], _previous, onCleanup) => {
    void observe(sessionId, foldersForSession(sessionId));
    onCleanup(() => unobserve(sessionId));
  },
  { immediate: true },
);

const session = computed(() => sessionsStore().sessions.find(item => item.id === props.sessionId));
const worktree = computed(() => sessionWorktreeDisplay(session.value));
const { mergedWorkspaces } = useWorkspaceViews();
const projectName = computed(() => {
  const current = session.value;
  if (current === undefined || worktree.value === null) return null;
  const workspaces = workspacesStore();
  const id = workspaces.workspaceIdForSession(current);
  return mergedWorkspaces.value.find((item) => item.id === id)?.name ?? null;
});
const primaryStatus = computed(() => rows.value.find(row => row.primary)?.state.status);
const primaryMissing = computed(() => worktree.value?.missing === true || primaryStatus.value === 'missing');
const refreshing = computed(() => sessionInfoRefreshing(props.sessionId));

function refresh(): void {
  void refreshSessionInfo(props.sessionId);
}

watch(
  () => [props.sessionId, session.value?.worktree?.missing === true] as const,
  ([sessionId, missing], [previousSessionId, previousMissing]) => {
    if (sessionId !== previousSessionId || missing === previousMissing) return;
    const known = primaryStatus.value;
    if (known === undefined || known === 'loading' || missing === (known === 'missing')) return;
    void refreshSessionInfo(sessionId);
  },
);

watch(
  [() => props.sessionId, contextInspectorEnabled],
  ([sessionId, enabled], _previous, onCleanup) => {
    if (!sessionId || !enabled) return;
    void observeContext(sessionId);
    onCleanup(() => unobserveContext(sessionId));
  },
  { immediate: true },
);

watch(
  () => [props.ctxUsed, props.ctxMax, props.modelId, props.running, props.compactPhase] as const,
  ([used, max, model, running, phase], [prevUsed, prevMax, prevModel, prevRunning, prevPhase]) => {
    if (!props.sessionId || !contextInspectorEnabled.value) return;
    const contextChanged = used !== prevUsed || max !== prevMax || model !== prevModel;
    const settled = (prevRunning === true && !running) || (prevPhase === 'compacting' && phase !== 'compacting');
    if (contextChanged || settled) {
      void refreshContext(props.sessionId);
    }
  },
);

interface SessionInfoModuleEntry {
  key: string;
  kind: 'folders' | 'context' | 'card' | 'opened-tabs' | 'available-tabs';
  onlyKeys: readonly string[];
}

const moduleEntries = computed<SessionInfoModuleEntry[]>(() => {
  const cards = sessionCards.value;
  const defaultOrder = defaultSessionInfoModuleOrder(cards.map(card => card.key));
  const ordered = mergeSessionInfoModuleOrder(moduleLayout.value.order, defaultOrder);
  const entries: SessionInfoModuleEntry[] = [];
  for (const key of ordered) {
    if (isSessionInfoModuleHidden(moduleLayout.value, key)) continue;
    if (key === 'folders') {
      if (showFolders.value) entries.push({ key, kind: 'folders', onlyKeys: [] });
    } else if (key === 'context') {
      if (props.sessionId && contextInspectorEnabled.value) {
        entries.push({ key, kind: 'context', onlyKeys: [] });
      }
    } else if (key === 'opened-tabs') {
      if (props.tabs.length > 0) entries.push({ key, kind: 'opened-tabs', onlyKeys: [] });
    } else if (key === 'available-tabs') {
      entries.push({ key, kind: 'available-tabs', onlyKeys: [] });
    } else if (key.startsWith('card:')) {
      const cardKey = key.slice('card:'.length);
      if (cards.some(card => card.key === cardKey)) {
        entries.push({ key, kind: 'card', onlyKeys: [cardKey] });
      }
    }
  }
  return entries;
});
</script>

<template>
  <aside class="session-info" :class="`is-${mode}`" role="complementary" :aria-label="t('header.sessionInfo')">
    <div class="si-body">
      <template v-for="entry in moduleEntries" :key="entry.key">
        <div v-if="entry.kind === 'folders'" class="si-folders">
          <SessionInfoFolder
            v-for="row in rows"
            :key="row.path"
            :row="row"
            :show-primary-badge="rows.length > 1"
            :worktree="worktree"
            :label="row.primary ? projectName : null"
            :refreshing="refreshing"
            @open-pr="(url) => emit('openPr', url)"
            @open-diff="(root) => emit('openDiff', root)"
            @retry="refresh"
          />
        </div>
        <SessionInfoContext
          v-else-if="entry.kind === 'context'"
          :state="contextState"
          :ctx-used="ctxUsed"
          :ctx-max="ctxMax"
          :loop-control="loopControl"
          :can-compact="Boolean(sessionId) && hasMessages"
          :compact-phase="compactPhase"
          @compact="emit('compact')"
          @cancel-compact="emit('cancelCompact')"
        />
        <SessionInfoPluginCards
          v-else-if="entry.kind === 'card'"
          :only-keys="entry.onlyKeys"
        />
        <SessionInfoTabs
          v-else
          :section="entry.kind === 'opened-tabs' ? 'opened' : 'available'"
          :tabs="tabs"
          :available="available"
          :browser-only="primaryMissing"
          @activate="(id) => emit('activate', id)"
          @open="(type) => emit('open', type)"
          @show-tabs="emit('showTabs')"
        />
      </template>
    </div>
  </aside>
</template>

<style scoped>
.session-info { box-sizing: border-box; flex: none; min-height: 0; color: var(--color-text); }
.session-info.is-sidebar {
  width: 280px;
  overflow-x: hidden;
  overflow-y: auto;
  border-left: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
}
.session-info.is-sidebar > .si-body { width: calc(280px - var(--p-hairline)); }
.session-info.is-floating {
  position: absolute;
  z-index: var(--z-sticky);
  top: var(--space-3);
  right: var(--space-3);
  width: 280px;
  max-width: calc(100% - var(--space-6));
  max-height: calc(100% - var(--space-6));
  overflow-y: auto;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu, var(--shadow-sm));
}
.si-body { display: flex; flex-direction: column; }
.si-folders { position: relative; min-height: 0; padding: var(--space-3) 0 var(--space-4); }
.si-body > * { position: relative; }
.si-body > * + *::before {
  content: "";
  position: absolute;
  inset-block-start: 0;
  inset-inline: var(--space-4);
  block-size: var(--p-hairline);
  background-color: var(--color-line);
  pointer-events: none;
}
</style>
