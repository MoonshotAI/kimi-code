<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useIsMobile, useNewSessionEnvironment } from '../../client/composables';
import { Icon, MenuItem, StatusDot, Switch, trackTooltipSurface } from '../../ui';
import BranchSelectList, { matchesBranchQuery, type BranchSelectGroup, type BranchSelectRow } from './BranchSelectList.vue';
import CreatePicker from './CreatePicker.vue';

const props = defineProps<{
  workspaceId?: string | null;
}>();

const HOVER_DELAY_MS = 150;
const PANEL_WIDTH_PX = 320;

const { t } = useI18n();
const store = useNewSessionEnvironment();
const isMobile = useIsMobile();

const view = computed(() => store.view(props.workspaceId));
const selection = computed(() => view.value.selection);
const visible = computed(() => view.value.effective === 'worktree' && selection.value !== null);
const branchName = computed(() => selection.value?.branch.name ?? '');
const includesLocalChanges = computed(() => selection.value?.includeLocalChanges === true);
const glyphIcon = computed(() => (view.value.usesRemote ? 'git-branch-cloud' : 'worktree-branch'));
const hoverRef = computed(() =>
  view.value.usesRemote ? (selection.value?.branch.remoteRef ?? branchName.value) : branchName.value,
);

const open = ref(false);
const picker = ref<InstanceType<typeof CreatePicker> | null>(null);
const listRef = ref<InstanceType<typeof BranchSelectList> | null>(null);
const query = ref('');

function matches(name: string): boolean {
  return matchesBranchQuery(query.value, name);
}

const localRow = computed<BranchSelectRow | null>(() => {
  const head = view.value.headBranch;
  if (!view.value.canIncludeLocalChanges || head === undefined || !matches(head)) return null;
  return {
    key: `local:${head}`,
    name: head,
    description: t('worktreeCreate.branch.includeLocalChangesHint'),
    dot: true,
    dataRow: 'local',
    selected: includesLocalChanges.value && branchName.value === head,
  };
});

const showRemoteNames = computed(() => view.value.remotes.length >= 2);

const branchRows = computed<BranchSelectRow[]>(() =>
  view.value.branches
    .filter((branch) => matches(branch.name))
    .map((branch) => ({
      key: `branch:${branch.name}`,
      name: branch.name,
      selected: !includesLocalChanges.value && branchName.value === branch.name,
      remote: showRemoteNames.value ? branch.remote : undefined,
    })),
);

const groups = computed<BranchSelectGroup[]>(() => {
  const result: BranchSelectGroup[] = [];
  if (localRow.value !== null)
    result.push({ key: 'local', label: t('worktreeCreate.branch.localFileStatus'), rows: [localRow.value] });
  if (branchRows.value.length > 0)
    result.push({ key: 'branches', label: t('worktreeCreate.branch.localBranches'), rows: branchRows.value });
  return result;
});

watch(open, (isOpen) => {
  if (!isOpen) {
    query.value = '';
    return;
  }
  hideHover();
  void store.refreshBranches(props.workspaceId);
});

function selectRow(row: BranchSelectRow): void {
  if (props.workspaceId === undefined || props.workspaceId === null) return;
  store.selectSource(props.workspaceId, { branch: row.name, includeLocalChanges: row.dataRow === 'local' });
  if (isMobile.value) picker.value?.close();
}

function onPanelKeydown(event: KeyboardEvent): void {
  listRef.value?.onPanelKeydown(event);
}

function setUseRemote(value: boolean): void {
  if (props.workspaceId === undefined || props.workspaceId === null) return;
  store.setUseRemote(props.workspaceId, value);
}

const hoverOpen = ref(false);
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
trackTooltipSurface(() => hoverOpen.value && !open.value);

function showHover(): void {
  if (isMobile.value || open.value || hoverTimer !== null) return;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (!open.value) hoverOpen.value = true;
  }, HOVER_DELAY_MS);
}

function hideHover(): void {
  if (hoverTimer !== null) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  hoverOpen.value = false;
}

onUnmounted(hideHover);
</script>

<template>
  <CreatePicker
    v-if="visible"
    ref="picker"
    v-model:open="open"
    class="wsb"
    data-worktree-source-branch
    popup="dialog"
    chip-class="wsb-chip"
    panel-class="wsb-panel"
    :panel-width="PANEL_WIDTH_PX"
    :label="`${t('worktreeCreate.branch.label')}: ${branchName}`"
    :panel-label="t('worktreeCreate.branch.label')"
    @mouseenter="showHover"
    @mouseleave="hideHover"
    @focusin="showHover"
    @focusout="hideHover"
    @panel-keydown="onPanelKeydown"
  >
    <template #chip>
      <span class="wsb-glyph" :data-glyph="glyphIcon">
        <Icon :name="glyphIcon" size="md" />
        <StatusDot v-if="includesLocalChanges" class="wsb-dot" status="unread" size="sm" />
      </span>
      <span class="wsb-chip-name">{{ branchName }}</span>
    </template>
    <template #extra>
      <div v-if="hoverOpen && !open" class="wsb-hover ui-tip-surface" role="tooltip">
        <div class="wsb-hover-row wsb-hover-main">
          <Icon :name="glyphIcon" size="sm" />
          <span>{{ hoverRef }}</span>
        </div>
        <div v-if="includesLocalChanges" class="wsb-hover-row">
          <span class="wsb-glyph">
            <Icon name="worktree-branch" size="sm" />
            <StatusDot class="wsb-dot" status="unread" size="sm" />
          </span>
          <span>{{ t('worktreeCreate.branch.includeLocalChanges') }}</span>
        </div>
      </div>
    </template>
    <BranchSelectList
      ref="listRef"
      v-model:query="query"
      :groups="groups"
      :label="t('worktreeCreate.branch.label')"
      :placeholder="t('worktreeCreate.branch.searchPlaceholder')"
      :empty-text="t('worktreeCreate.branch.empty')"
      @select="selectRow"
    />
    <MenuItem class="wsb-sep" separator />
    <div class="wsb-foot">
      <div v-if="view.remoteAvailable" class="wsb-foot-row" data-foot="remote">
        <Icon class="wsb-foot-icon" name="git-branch-cloud" size="md" />
        <span class="wsb-foot-label">{{ t('worktreeCreate.branch.useRemote') }}</span>
        <Switch
          :model-value="view.useRemote"
          :size="isMobile ? 'md' : 'sm'"
          :label="t('worktreeCreate.branch.useRemote')"
          @update:model-value="setUseRemote"
        />
      </div>
      <div v-else class="wsb-foot-row is-note" data-foot="no-remote">
        <Icon class="wsb-foot-icon" name="worktree-branch" size="md" />
        <span class="wsb-foot-label">{{ t('worktreeCreate.branch.noRemote') }}</span>
      </div>
    </div>
  </CreatePicker>
</template>

<style scoped>
.wsb {
  flex: 0 1 auto;
  min-width: 88px;
}
.wsb-chip-name {
  min-width: 0;
  overflow: hidden;
  font-weight: var(--weight-option-label);
  text-overflow: ellipsis;
  white-space: nowrap;
}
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
.wsb-hover {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  left: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
  width: max-content;
  max-width: min(320px, calc(100vw - var(--space-8)));
  line-height: 1.35;
  pointer-events: none;
}
.wsb-hover-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  opacity: 0.8;
}
.wsb-hover-row > span:last-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.wsb-hover-main {
  font-weight: var(--weight-semibold);
  opacity: 1;
}
.wsb :deep(.wsb-panel) {
  width: min(320px, calc(100vw - var(--space-8)));
  overflow: hidden;
}
.wsb-sep {
  flex: none;
}
.wsb-foot {
  display: flex;
  flex: none;
  flex-direction: column;
  padding-bottom: var(--space-05);
}
.wsb-foot-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 28px;
  padding: var(--space-05) var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.wsb-foot-icon {
  flex: none;
}
.wsb-foot-label {
  flex: 1;
  min-width: 0;
  line-height: var(--leading-normal);
}
:global(.cp-sheet.wsb-panel .wsb-sep) {
  margin: var(--space-2) 0 0;
}
:global(.cp-sheet.wsb-panel .wsb-foot) {
  padding: var(--space-1) 0 0;
}
:global(.cp-sheet.wsb-panel .wsb-foot-row) {
  min-height: 44px;
  padding: var(--space-2) var(--space-3);
  color: var(--color-text);
  font-size: var(--text-base);
}
:global(.cp-sheet.wsb-panel .wsb-foot-row.is-note) {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
</style>
