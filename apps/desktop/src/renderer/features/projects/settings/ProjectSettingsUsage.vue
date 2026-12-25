<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, SegmentedControl, Spinner } from '../../../ui';
import type { AppProjectRole, AppThreadUsage } from '../../../core/api';
import { highlightHtml } from '../../../core/lib';
import { projectsStore } from '../../../client/stores';
import ProjectEmpty from '../empty/ProjectEmpty.vue';
import RoleIcon from '../RoleIcon.vue';
import ProjectUsageDaily from './ProjectUsageDaily.vue';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';
import { countText } from './format';
import { projectActions } from '../../../client/composables/projectActions';

interface Row {
  key: string;
  name: string;
  role?: AppProjectRole;
  roleName?: string;
  threads?: number;
  coordinator?: boolean;
  tokens: number;
}

const TOP = 10;

const { t } = useI18n();
const store = projectsStore();
const { projectId, project } = useProjectSettings();

const loading = ref(false);
const failed = ref(false);
const by = ref<'thread' | 'role'>('thread');
const all = ref(false);
const query = ref('');
const searchInput = ref<HTMLInputElement | null>(null);

const usage = computed(() => store.usageById[projectId]);

function sum(value: AppThreadUsage): number {
  return value.input + value.output + value.cacheCreation + value.cacheRead;
}

const total = computed(() => (usage.value ? sum(usage.value.total) : 0));

function share(tokens: number): string {
  const percent = total.value > 0 ? (tokens / total.value) * 100 : 0;
  return percent > 0 && percent < 0.1 ? t('projectSettings.usage.tiny') : `${percent.toFixed(1)}%`;
}

const parts = computed(() => {
  const value = usage.value?.total;
  if (value === undefined) return [];
  return [
    { id: 'input', tokens: value.input, label: t('projectSettings.usage.input') },
    { id: 'output', tokens: value.output, label: t('projectSettings.usage.output') },
    { id: 'cache-write', tokens: value.cacheCreation, label: t('projectSettings.usage.cacheWrite') },
    { id: 'cache-read', tokens: value.cacheRead, label: t('projectSettings.usage.cacheRead') },
  ].map((part) => ({
    ...part,
    text: t('projectSettings.usage.part', { label: part.label, tokens: countText(part.tokens), share: share(part.tokens) }),
  }));
});

function roleOf(id: string | undefined): AppProjectRole | undefined {
  if (id === undefined) return undefined;
  return project.value?.roles.find((role) => role.id === id || role.name === id);
}

const coordinatorRow = computed<Row>(() => ({
  key: 'coordinator',
  name: t('projectSettings.usage.coordinator'),
  coordinator: true,
  tokens: usage.value ? sum(usage.value.coordinator) : 0,
}));

function bySize(rows: Row[]): Row[] {
  return rows.filter((row) => row.tokens > 0).toSorted((a, b) => b.tokens - a.tokens);
}

const threadRows = computed<Row[]>(() =>
  bySize([
    ...(usage.value?.threads ?? []).map((thread) => {
      const role = roleOf(thread.role);
      return {
        key: `${thread.sessionId}:${thread.threadId}`,
        name: thread.title,
        role,
        roleName: role?.name ?? thread.roleName ?? thread.role,
        tokens: sum(thread.usage),
      };
    }),
    coordinatorRow.value,
  ]),
);

const roleRows = computed<Row[]>(() =>
  bySize([
    ...(usage.value?.roles ?? []).map((entry) => {
      const role = roleOf(entry.role ?? undefined);
      return {
        key: `role:${entry.role ?? ''}`,
        name: role?.name ?? entry.roleName ?? entry.role ?? t('projectSettings.usage.noRole'),
        role,
        threads: entry.threads,
        tokens: sum(entry.usage),
      };
    }),
    coordinatorRow.value,
  ]),
);

const threadCount = computed(() => usage.value?.threads.length ?? 0);
const more = computed(() => by.value === 'thread' && threadRows.value.filter((row) => !row.coordinator).length > TOP);

const rows = computed<Row[]>(() => {
  if (by.value === 'role') return roleRows.value;
  if (all.value) {
    const q = query.value.trim().toLowerCase();
    if (q === '') return threadRows.value;
    return threadRows.value.filter((row) => `${row.name} ${row.roleName ?? ''}`.toLowerCase().includes(q));
  }
  const last = threadRows.value.filter((row) => !row.coordinator)[TOP - 1];
  return last === undefined ? threadRows.value : threadRows.value.filter((row) => row.coordinator || row.tokens >= last.tokens);
});

async function load(): Promise<void> {
  loading.value = true;
  failed.value = false;
  try {
    await projectActions().loadUsage(projectId);
  } catch {
    failed.value = usage.value === undefined;
  } finally {
    loading.value = false;
  }
}

function clearSearch(): void {
  query.value = '';
  searchInput.value?.focus();
}

async function toggleAll(): Promise<void> {
  all.value = !all.value;
  query.value = '';
  await nextTick();
  if (all.value) searchInput.value?.focus();
}

onMounted(load);
</script>

<template>
  <SettingsSection
    :title="t('projectSettings.usage.totals')"
    :hint="total > 0 ? t('projectSettings.usage.totalsHint') : undefined"
  >
    <div class="ps-group">
      <div v-if="usage === undefined" class="ps-none loading">
        <template v-if="failed">
          <span>{{ t('projectSettings.usage.loadFailed') }}</span>
          <Button class="ps-small-button" variant="secondary" @click="load">{{ t('projectSettings.retry') }}</Button>
        </template>
        <template v-else>
          <Spinner size="sm" />
          <span>{{ t('projectSettings.usage.loading') }}</span>
        </template>
      </div>
      <template v-else>
        <div class="stats">
          <div><b>{{ usage.threadsDone }}</b><span>{{ t('projectSettings.usage.threadsDone') }}</span></div>
          <div><b>{{ usage.filesMade }}</b><span>{{ t('projectSettings.usage.filesMade') }}</span></div>
          <div><b>{{ countText(total) }}</b><span>{{ t('projectSettings.usage.tokens') }}</span></div>
        </div>
        <ProjectEmpty v-if="total === 0" class="ps-empty" kind="usage" />
        <div v-else class="tokens">
          <div class="bar" role="img" :aria-label="parts.map((part) => part.text).join('. ')">
            <i
              v-for="part in parts.filter((item) => item.tokens > 0)"
              :key="part.id"
              :data-part="part.id"
              :style="{ flexGrow: (part.tokens / total) * 100 }"
              :data-hint="part.text"
            />
          </div>
          <div class="legend">
            <div v-for="part in parts" :key="part.id">
              <span><i :data-part="part.id" />{{ part.label }}</span>
              <b>{{ countText(part.tokens) }}</b><small>{{ share(part.tokens) }}</small>
            </div>
          </div>
        </div>
      </template>
    </div>
  </SettingsSection>

  <ProjectUsageDaily v-if="total > 0" :project-id="projectId" />

  <SettingsSection v-if="total > 0" :title="t('projectSettings.usage.shareOfTokens')">
    <template #side>
      <SegmentedControl
        size="sm"
        :model-value="by"
        :options="[
          { value: 'thread', label: t('projectSettings.usage.byThread') },
          { value: 'role', label: t('projectSettings.usage.byRole') },
        ]"
        @update:model-value="by = $event as 'thread' | 'role'"
      />
    </template>
    <label v-if="all && by === 'thread'" class="find">
      <Icon name="search" size="sm" />
      <input
        ref="searchInput"
        v-model="query"
        :placeholder="t('projectSettings.usage.search', { n: threadCount })"
        :aria-label="t('projectSettings.usage.search', { n: threadCount })"
      />
    </label>
    <div class="ps-group table" role="table" :aria-label="t('projectSettings.usage.shareOfTokens')">
      <div v-if="rows.length > 0" class="line head" role="row">
        <span role="columnheader">{{ t(by === 'role' ? 'projectSettings.usage.role' : 'projectSettings.usage.thread') }}</span>
        <span role="columnheader">{{ t(by === 'role' ? 'projectSettings.usage.threads' : 'projectSettings.usage.role') }}</span>
        <span class="number" role="columnheader">{{ t('projectSettings.usage.tokens') }}</span>
        <span class="number" role="columnheader">{{ t('projectSettings.usage.share') }}</span>
      </div>
      <ProjectEmpty v-else class="ps-empty" kind="usage-search" :query="query.trim()" @act="clearSearch" />
      <div v-for="row in rows" :key="row.key" class="line" role="row" :data-row="row.key">
        <span class="name" role="cell" :data-hint="row.name">
          <RoleIcon v-if="by === 'role' && row.role" :icon="row.role.icon" :color="row.role.color" />
          <b v-if="row.coordinator">{{ row.name }}</b>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <span v-else-if="by === 'thread' && all" v-html="highlightHtml(row.name, query)" />
          <span v-else>{{ row.name }}</span>
        </span>
        <span class="middle" role="cell">
          <template v-if="by === 'role'">{{ row.threads }}</template>
          <template v-else-if="row.roleName">
            <RoleIcon v-if="row.role" :icon="row.role.icon" :color="row.role.color" />
            <span>{{ row.roleName }}</span>
          </template>
        </span>
        <span class="number" role="cell">{{ countText(row.tokens) }}</span>
        <span class="number" role="cell">{{ share(row.tokens) }}</span>
      </div>
      <button v-if="more" type="button" class="show-all" @click="toggleAll">
        {{ all ? t('projectSettings.usage.showTop') : t('projectSettings.usage.showAll', { n: threadCount }) }}
      </button>
    </div>
  </SettingsSection>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
:deep(.ui-seg) { background: var(--color-well); }
.loading { gap: var(--space-3); }
.stats, .legend { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--space-3); }
.stats { padding: 14px var(--space-4); }
.stats b { display: block; font-size: 22px; font-weight: var(--weight-medium); line-height: 30px; }
.stats span { font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.tokens { padding: var(--space-4); }
.bar { display: flex; gap: 2px; height: 10px; margin-bottom: 14px; }
.bar i { flex: 1 1 0; min-width: 3px; border-radius: 2px; }
.bar i:first-child { border-radius: 5px 2px 2px 5px; }
.bar i:last-child { border-radius: 2px 5px 5px 2px; }
[data-part='input'] { background: var(--color-usage-input); }
[data-part='output'] { background: var(--color-usage-output); }
[data-part='cache-write'] { background: var(--color-usage-cache-write); }
[data-part='cache-read'] { background: var(--color-usage-cache-read); }
.legend span { display: flex; align-items: center; gap: 7px; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.legend i { flex: none; width: 8px; height: 8px; border-radius: 2px; }
.legend b { margin-left: 15px; font-weight: var(--weight-medium); line-height: 20px; }
.legend small { margin-left: 6px; font-size: var(--text-xs); color: var(--color-text-muted); }
.find { display: flex; align-items: center; gap: var(--space-2); height: 32px; margin-bottom: var(--space-2); padding: 0 var(--space-2); border-radius: var(--radius-md); background: var(--color-fill-1); color: var(--color-text-muted); }
.find:focus-within { background: var(--color-fill-2); }
.find input { flex: 1; min-width: 0; padding: 0; border: 0; outline: 0; background: none; color: var(--color-text); font: inherit; }
.find input::placeholder { color: var(--color-text-muted); }
.line { display: grid; grid-template-columns: minmax(0, 1fr) 122px 64px 76px; align-items: center; column-gap: var(--space-3); height: 38px; padding: 0 var(--space-4); }
.line > span { display: flex; align-items: center; gap: 6px; min-width: 0; }
.line > span > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.line b { font-weight: var(--weight-medium); }
.line :deep(mark) { background: none; color: var(--color-text); font-weight: 650; }
.middle { color: var(--color-text-muted); }
.line > .number { justify-content: flex-end; }
.head { height: 34px; font-size: var(--text-xs); color: var(--color-text-muted); }
.show-all { width: 100%; height: 38px; padding: 0 var(--space-4); border: 0; border-top: var(--p-hairline) solid var(--color-line); background: none; color: var(--color-text-muted); font: inherit; text-align: left; cursor: pointer; }
.show-all:hover { color: var(--color-text); }
.show-all:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
@media (max-width: 640px) {
  .stats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .legend { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .line { grid-template-columns: minmax(0, 1fr) 96px 54px 48px; column-gap: var(--space-2); padding: 0 var(--space-3); }
}
</style>
