<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { worktreeAvailabilityId, type NewSessionEnvironment } from '@moonshot-ai/app-core/lib';
import { toastWithManage, useIsMobile, useNewSessionEnvironment } from '@moonshot-ai/app-client/composables';
import { track } from '@moonshot-ai/app-client/contracts';
import { formatWorktreeSize } from '@moonshot-ai/app-client/lib';
import { worktreesStore } from '@moonshot-ai/app-client/stores';
import { Icon, MenuItem, Spinner, menuNavigationIndex } from '@moonshot-ai/app-ui';
import CreatePicker from './CreatePicker.vue';

const props = defineProps<{
  workspaceId?: string | null;
}>();

interface EnvironmentOption {
  id: NewSessionEnvironment;
  icon: string;
  label: string;
  description: string;
  disabled: boolean;
  loading: boolean;
}

const { t } = useI18n();
const store = useNewSessionEnvironment();
const isMobile = useIsMobile();

const view = computed(() => store.view(props.workspaceId));

const options = computed<EnvironmentOption[]>(() => {
  const availability = view.value.availability;
  const explanation =
    availability === 'notGitRepo'
      ? t('worktreeCreate.environment.notGitRepo')
      : availability === 'remoteHost'
        ? t('worktreeCreate.environment.remoteHost')
        : availability === 'failed'
          ? t('worktreeCreate.environment.failed')
          : t('worktreeCreate.environment.worktreeDescription');
  return [
    {
      id: 'local',
      icon: 'device-desktop',
      label: t('worktreeCreate.environment.local'),
      description: t('worktreeCreate.environment.localDescription'),
      disabled: false,
      loading: false,
    },
    {
      id: 'worktree',
      icon: 'git-fork',
      label: t('worktreeCreate.environment.worktree'),
      description: explanation,
      disabled: availability !== 'available',
      loading: availability === 'loading',
    },
  ];
});

const current = computed(() => options.value.find((option) => option.id === view.value.effective) ?? options.value[0]!);

const picker = ref<InstanceType<typeof CreatePicker> | null>(null);
const open = ref(false);
const activeIndex = ref(0);
const rowId = `${useId()}-option`;

watch(open, async (isOpen) => {
  if (!isOpen) return;
  const reason = view.value.unavailableReason;
  track('worktree_entry_selector_opened', {
    current_environment: view.value.effective,
    worktree_available: view.value.availability === 'available',
    availability: worktreeAvailabilityId(view.value.availability),
    ...(reason === undefined ? {} : { unavailable_reason: reason }),
    has_cached_check: view.value.hasCachedCheck,
  });
  void store.refreshBranches(props.workspaceId);
  activeIndex.value = Math.max(0, options.value.findIndex((option) => option.id === view.value.effective));
  await nextTick();
  picker.value?.focusPanel();
});

let stopAwaitingDiskUsage: (() => void) | null = null;
let reminderSeq = 0;

function cancelDiskUsageReminder(): void {
  reminderSeq += 1;
  stopAwaitingDiskUsage?.();
}

function watchDiskUsage(releaseBackfill: () => void): void {
  const worktrees = worktreesStore();
  const stopWatch = watch(
    () => worktrees.totalSizeBytes !== undefined || !worktrees.sizesPending || worktrees.loadError !== null,
    (settled) => {
      if (!settled) return;
      stopAwaitingDiskUsage?.();
      if (store.preferred === 'worktree' && worktrees.totalSizeBytes !== undefined) void remindDiskUsage();
    },
  );
  stopAwaitingDiskUsage = () => {
    stopAwaitingDiskUsage = null;
    stopWatch();
    releaseBackfill();
  };
}

watch(isMobile, (mobile) => {
  if (mobile) cancelDiskUsageReminder();
});

onBeforeUnmount(cancelDiskUsageReminder);

async function remindDiskUsage(): Promise<void> {
  if (isMobile.value) return;
  const seq = ++reminderSeq;
  stopAwaitingDiskUsage?.();
  if (store.preferred !== 'worktree') return;
  const worktrees = worktreesStore();
  stopAwaitingDiskUsage = worktrees.acquireSizeBackfill();
  let bytes: number | null = null;
  try {
    bytes = await worktrees.checkDiskUsageReminder();
  } catch {
    if (seq === reminderSeq) cancelDiskUsageReminder();
    return;
  }
  if (seq !== reminderSeq || store.preferred !== 'worktree' || isMobile.value) return;
  if (bytes === null) {
    if (worktrees.sizesPending && worktrees.loadError === null && stopAwaitingDiskUsage !== null) {
      watchDiskUsage(stopAwaitingDiskUsage);
    } else {
      cancelDiskUsageReminder();
    }
    return;
  }
  cancelDiskUsageReminder();
  const key = worktrees.sizesPartial ? 'worktreeCreate.disk.reminderPartial' : 'worktreeCreate.disk.reminder';
  worktrees.markDiskUsageReminded();
  toastWithManage(t(key, { size: formatWorktreeSize(bytes) }), { replace: false });
}

function trackSelected(available: boolean): void {
  const reason = view.value.unavailableReason;
  track('worktree_entry_selected', {
    source: 'new_session_picker',
    available,
    availability: worktreeAvailabilityId(view.value.availability),
    ...(available || reason === undefined ? {} : { unavailable_reason: reason }),
  });
}

function select(option: EnvironmentOption): void {
  if (option.id === 'worktree') {
    trackSelected(!option.disabled && !option.loading);
  }
  if (option.disabled) return;
  store.selectEnvironment(option.id);
  picker.value?.close({ focusTrigger: true });
  if (option.id === 'worktree') void remindDiskUsage();
  else cancelDiskUsageReminder();
}

function onOptionPointerCapture(option: EnvironmentOption): void {
  if (option.id === 'worktree' && option.disabled) {
    trackSelected(false);
  }
}

function hover(option: EnvironmentOption, index: number): void {
  if (!option.disabled) activeIndex.value = index;
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const option = options.value[activeIndex.value];
    if (option !== undefined) select(option);
    return;
  }
  const enabled = options.value.map((option, index) => ({ option, index })).filter(({ option }) => !option.disabled);
  const position = enabled.findIndex(({ index }) => index === activeIndex.value);
  const next = menuNavigationIndex(event.key, event.shiftKey, position, enabled.length);
  if (next === null) return;
  event.preventDefault();
  if (next >= 0) activeIndex.value = enabled[next]!.index;
}
</script>

<template>
  <CreatePicker
    ref="picker"
    v-model:open="open"
    class="wce"
    data-worktree-environment
    popup="menu"
    chip-class="wce-chip"
    panel-class="wce-panel"
    :label="`${t('worktreeCreate.environment.label')}: ${current.label}`"
    :panel-label="t('worktreeCreate.environment.label')"
    :data-environment="current.id"
    :active-descendant="open ? `${rowId}-${activeIndex}` : undefined"
    @panel-keydown="onPanelKeydown"
  >
    <template #chip>
      <Icon class="wce-chip-icon" :name="current.icon" size="md" />
      <span class="wce-chip-name">{{ current.label }}</span>
    </template>
    <div
      v-for="(option, index) in options"
      :key="option.id"
      role="none"
      @pointerdown.capture="onOptionPointerCapture(option)"
    >
      <MenuItem
        :id="`${rowId}-${index}`"
        class="wce-row"
        role="menuitemradio"
        tabindex="-1"
        :selected="option.id === current.id"
        :active="!isMobile && index === activeIndex"
        :disabled="option.disabled"
        :data-option="option.id"
        @mousemove="hover(option, index)"
        @click.stop="select(option)"
      >
        <template #icon><Icon :name="option.icon" size="md" /></template>
        <span class="wce-row-text">
          <span class="wce-row-label">{{ option.label }}</span>
          <span class="wce-row-desc">{{ option.description }}</span>
        </span>
        <Spinner v-if="option.loading" class="wce-row-spinner" size="sm" :label="t('worktreeCreate.environment.checking')" />
      </MenuItem>
    </div>
  </CreatePicker>
</template>

<style scoped>
.wce {
  flex: none;
}
.wce-chip-icon {
  flex: none;
}
.wce-chip-name {
  font-weight: var(--weight-option-label);
}
.wce :deep(.wce-panel) {
  gap: var(--space-05);
  width: max-content;
  min-width: calc(var(--space-8) * 8);
  max-width: min(calc(var(--space-8) * 13), calc(100vw - var(--space-8)));
}
.wce-row.ui-menu-item {
  align-items: flex-start;
}
.wce-row > :deep(svg) {
  margin-top: calc((var(--text-base) * var(--leading-normal) - var(--p-ic-md)) / 2);
}
.wce-row-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.wce-row-label {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
}
.wce-row-desc {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}
.wce-row-spinner {
  flex: none;
  margin-top: calc((var(--text-base) * var(--leading-normal) - var(--p-ic-sm)) / 2);
  margin-left: var(--space-3);
}
:global(.cp-sheet.wce-panel) {
  gap: var(--space-1);
}
:global(.cp-sheet.wce-panel .wce-row.ui-menu-item) {
  align-items: center;
  gap: var(--space-3);
  min-height: 52px;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
}
:global(.cp-sheet.wce-panel .wce-row.ui-menu-item:active:not(:disabled)) {
  background: var(--color-hover);
}
:global(.cp-sheet.wce-panel .wce-row > svg) {
  margin-top: 0;
}
:global(.cp-sheet.wce-panel .wce-row-label) {
  font-size: var(--text-base);
}
:global(.cp-sheet.wce-panel .wce-row-desc) {
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}
:global(.cp-sheet.wce-panel .wce-row-spinner) {
  margin-top: 0;
}
</style>
