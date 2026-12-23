<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Tooltip } from '../../ui';
import { isMacosDesktop } from '../../core/lib';
import { useWorkspaceViews, useSessionRoute, useSessionAdmin } from '../../client/composables';
import type { SessionAdminBatchDirection, SessionAdminStatusFilter } from '../../client/client';
import { sessionShellStore } from '../../client/stores';
import FilterSelect from './FilterSelect.vue';
import MultiSelectMenu from './MultiSelectMenu.vue';
import SessionAdminTable from './SessionAdminTable.vue';
import SessionAdminPagination from './SessionAdminPagination.vue';

const { t } = useI18n();
const { mainView } = storeToRefs(sessionShellStore());
const { closeSessionAdmin } = useSessionRoute();
const { state: adminState, applyFilters, setPage, setPageSize } = useSessionAdmin();
const { workspacesView } = useWorkspaceViews();

defineProps<{
  batchRunning: SessionAdminBatchDirection | null;
}>();

const emit = defineEmits<{
  archiveSessions: [ids: string[]];
  restoreSessions: [ids: string[]];
}>();

const items = computed(() => adminState.items);
const total = computed(() => adminState.total);
const loading = computed(() => adminState.loading);
const page = computed(() => adminState.page);
const pageSize = computed(() => adminState.pageSize);
const workspaces = computed(() =>
  workspacesView.value.map((w) => ({ id: w.id, name: w.name })),
);

type TimePreset = 'all' | '3d' | '7d' | '30d';
const TIME_PRESET_DAYS: Record<Exclude<TimePreset, 'all'>, number> = {
  '3d': 3,
  '7d': 7,
  '30d': 30,
};

function presetToUpdatedTo(preset: TimePreset): string {
  if (preset === 'all') return '';
  const d = new Date();
  d.setDate(d.getDate() - TIME_PRESET_DAYS[preset]);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function updatedToToPreset(updatedTo: string): TimePreset {
  for (const preset of ['3d', '7d', '30d'] as const) {
    if (presetToUpdatedTo(preset) === updatedTo) return preset;
  }
  return 'all';
}

const draftWorkspaces = ref<string[]>([]);
const draftStatus = ref<SessionAdminStatusFilter>('all');
const draftTimePreset = ref<TimePreset>('all');

function seedDraft(): void {
  const applied = adminState.filters;
  draftWorkspaces.value = [...applied.workspaceIds];
  draftStatus.value = applied.status;
  draftTimePreset.value =
    applied.updatedFrom === '' ? updatedToToPreset(applied.updatedTo) : 'all';
}
seedDraft();
watch(
  () => mainView.value,
  (view) => {
    if (view === 'sessionAdmin') seedDraft();
  },
);

function applyQuery(): void {
  applyFilters({
    workspaceIds: [...draftWorkspaces.value],
    status: draftStatus.value,
    updatedFrom: '',
    updatedTo: presetToUpdatedTo(draftTimePreset.value),
  });
}

function resetQuery(): void {
  draftWorkspaces.value = [];
  draftStatus.value = 'all';
  draftTimePreset.value = 'all';
  applyFilters({
    workspaceIds: [],
    status: 'all',
    updatedFrom: '',
    updatedTo: '',
  });
}

const wsMenuRef = ref<InstanceType<typeof MultiSelectMenu> | null>(null);
const statusSelectRef = ref<InstanceType<typeof FilterSelect> | null>(null);
const timeSelectRef = ref<InstanceType<typeof FilterSelect> | null>(null);
const anyOverlayOpen = computed(
  () =>
    wsMenuRef.value?.open === true ||
    statusSelectRef.value?.open === true ||
    timeSelectRef.value?.open === true,
);

function onFilterEnter(): void {
  if (anyOverlayOpen.value) return;
  applyQuery();
}

const statusOptions = computed(() => [
  { value: 'all', label: t('admin.statusAll') },
  { value: 'open', label: t('admin.statusOpen'), dot: 'open' as const },
  { value: 'done', label: t('admin.statusDone'), dot: 'done' as const },
]);

const timeOptions = computed(() => [
  { value: 'all', label: t('admin.timeAll') },
  { value: '3d', label: t('admin.timeDaysAgo', { n: 3 }) },
  { value: '7d', label: t('admin.timeDaysAgo', { n: 7 }) },
  { value: '30d', label: t('admin.timeDaysAgo', { n: 30 }) },
]);
</script>

<template>
  <section class="con session-admin" :class="{ 'macos-desktop': isMacosDesktop }">
    <header class="sa-head">
      <Tooltip :text="t('admin.back')">
        <IconButton
          class="sa-back"
          size="sm"
          :label="t('admin.back')"
          @click="closeSessionAdmin()"
        >
          <Icon name="chevron-left" />
        </IconButton>
      </Tooltip>
      <h1 class="sa-title">{{ t('admin.title') }}</h1>
    </header>
    <div class="sa-scroll">
      <div class="sa-page">
        <p class="sa-subtitle">{{ t('admin.subtitle') }}</p>

        <div class="sa-filters" @keydown.enter="onFilterEnter">
          <span class="sa-f-label">{{ t('admin.filterWorkspace') }}</span>
          <MultiSelectMenu
            ref="wsMenuRef"
            v-model="draftWorkspaces"
            :options="workspaces"
            :aria-label="t('admin.filterWorkspace')"
          />
          <span class="sa-f-label">{{ t('admin.filterStatus') }}</span>
          <FilterSelect
            ref="statusSelectRef"
            v-model="draftStatus"
            :options="statusOptions"
            :aria-label="t('admin.filterStatus')"
          />
          <span class="sa-f-label">{{ t('admin.filterTime') }}</span>
          <FilterSelect
            ref="timeSelectRef"
            v-model="draftTimePreset"
            :options="timeOptions"
            :aria-label="t('admin.filterTime')"
          />
          <div class="sa-f-actions">
            <Button variant="primary" @click="applyQuery">
              {{ t('admin.query') }}
            </Button>
            <Button variant="secondary" @click="resetQuery">
              {{ t('admin.reset') }}
            </Button>
          </div>
        </div>

        <SessionAdminTable
          :items="items"
          :total="total"
          :loading="loading"
          :workspaces="workspacesView"
          :batch-running="batchRunning"
          @archive-sessions="emit('archiveSessions', $event)"
          @restore-sessions="emit('restoreSessions', $event)"
        />
        <SessionAdminPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          @update:page="setPage($event)"
          @update:page-size="setPageSize($event)"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.session-admin {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--color-bg);
  font-family: var(--font-ui);
}

.sa-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.sa-page {
  padding: var(--space-8) var(--space-6);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.sa-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 48px;
  padding: 0 var(--space-6);
  border-bottom: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}
.sa-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  line-height: var(--leading-tight);
  color: var(--color-text);
  user-select: none;
}
.sa-subtitle {
  margin: 0 0 var(--space-3);
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}

.session-admin.macos-desktop .sa-head {
  -webkit-app-region: drag;
}
.session-admin.macos-desktop .sa-head button,
.session-admin.macos-desktop .sa-head input {
  -webkit-app-region: no-drag;
}

.sa-filters {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  margin-bottom: var(--space-3);
}
.sa-f-label {
  margin-left: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  user-select: none;
}
.sa-f-label:first-child {
  margin-left: 0;
}
.sa-f-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-left: var(--space-2);
}
</style>
