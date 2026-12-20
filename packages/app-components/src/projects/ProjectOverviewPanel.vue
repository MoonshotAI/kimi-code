<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectThread, AppProjectThreadStatus } from '@moonshot-ai/app-core/api';
import { Button, Dialog, EmptyState, Icon, IconButton, Input, Textarea, Tooltip } from '@moonshot-ai/app-ui';
import { effortLabel, formatTokens } from '@moonshot-ai/app-core/lib';
import { agentStatesStore, modelsStore, projectsStore } from '@moonshot-ai/app-client/stores';

const props = defineProps<{
  sessionId: string;
  projectId?: string;
}>();

const emit = defineEmits<{
  openThread: [thread: AppProjectThread];
}>();

const { t } = useI18n();
const store = projectsStore();

watch(
  () => props.sessionId,
  (sid) => {
    if (sid) void store.loadSessionThreads(sid);
  },
  { immediate: true },
);

const threads = computed<readonly AppProjectThread[]>(() => store.threadsFor(props.sessionId));
const projectDetail = computed(() => (props.projectId ? store.detailById[props.projectId] : undefined));
const catalogModels = computed(() => modelsStore().models);

type FilterStatus = 'all' | AppProjectThreadStatus;
const filter = ref<FilterStatus>('all');
const collapsedGroups = ref<Record<string, boolean>>({});

const STATUS_ORDER: readonly AppProjectThreadStatus[] = [
  'waiting_on_you',
  'working',
  'idle',
  'done',
];

function statusIcon(status: AppProjectThreadStatus): string {
  switch (status) {
    case 'waiting_on_you':
      return 'alert-triangle';
    case 'working':
      return 'sparkles';
    case 'idle':
      return 'clock';
    case 'done':
      return 'check';
  }
}

function statusLabel(status: AppProjectThreadStatus): string {
  return t(`projects.overview.filters.${status}`);
}

const counts = computed(() => {
  const byStatus: Record<AppProjectThreadStatus, number> = {
    waiting_on_you: 0,
    working: 0,
    idle: 0,
    done: 0,
  };
  for (const th of threads.value) {
    byStatus[th.status] += 1;
  }
  return { all: threads.value.length, ...byStatus };
});

const filterOptions = computed<Array<{ id: FilterStatus; label: string; count: number; icon?: string }>>(() => [
  { id: 'all', label: t('projects.overview.filters.all'), count: counts.value.all },
  ...STATUS_ORDER.map((status) => ({
    id: status,
    label: statusLabel(status),
    count: counts.value[status],
    icon: statusIcon(status),
  })),
]);

const groups = computed(() => {
  const statuses = filter.value === 'all' ? STATUS_ORDER : [filter.value];
  return statuses
    .map((status) => ({
      status,
      label: statusLabel(status),
      icon: statusIcon(status),
      items: threads.value.filter((th) => th.status === status),
    }))
    .filter((group) => group.items.length > 0);
});

function toggleGroup(status: AppProjectThreadStatus): void {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [status]: !collapsedGroups.value[status],
  };
}

function modelLabelFor(modelId: string | undefined): string {
  if (!modelId) return '';
  const found = catalogModels.value.find((m) => m.id === modelId || m.model === modelId);
  return found?.displayName || found?.model || modelId;
}

function thinkingTextFor(thinking: string | undefined): string {
  if (!thinking || thinking === 'off') return '';
  return effortLabel(thinking);
}

function threadUsageLabel(threadId: string): string {
  const usage = agentStatesStore().usageOf(props.sessionId, threadId);
  if (!usage || usage.contextTokens <= 0) return '';
  if (usage.contextLimit && usage.contextLimit > 0) {
    const pct = Math.min(100, Math.round((usage.contextTokens / usage.contextLimit) * 100));
    return `${formatTokens(usage.contextTokens)} (${pct}%)`;
  }
  return formatTokens(usage.contextTokens);
}

function progressSummary(thread: AppProjectThread): { done: number; total: number; pct: number; current?: string } | null {
  const items = thread.turnProgress;
  if (!items || items.length === 0) return null;
  const done = items.filter((item) => item.status === 'completed').length;
  const current = items.find((item) => item.status === 'in_progress')?.content;
  return {
    done,
    total: items.length,
    pct: Math.round((done / items.length) * 100),
    current,
  };
}

const createOpen = ref(false);
const createTitle = ref('');
const createBrief = ref('');
const createRole = ref('');
const createModel = ref('');
const createThinking = ref('');
const createReadOnly = ref(false);
const creating = ref(false);

function openCreateDialog(): void {
  createTitle.value = '';
  createBrief.value = '';
  createRole.value = '';
  createModel.value = projectDetail.value?.defaultThreadModel ?? '';
  createThinking.value = projectDetail.value?.defaultThreadThinking ?? '';
  createReadOnly.value = false;
  createOpen.value = true;
}

async function submitCreate(): Promise<void> {
  const title = createTitle.value.trim();
  const brief = createBrief.value.trim();
  if (!title || !brief || creating.value) return;
  creating.value = true;
  try {
    const created = await store.createThread(props.sessionId, {
      title,
      brief,
      role: createRole.value || undefined,
      model: createModel.value || undefined,
      thinking: createThinking.value || undefined,
      readOnly: createReadOnly.value || undefined,
      autoStart: true,
    });
    createOpen.value = false;
    emit('openThread', created);
  } finally {
    creating.value = false;
  }
}

const configOpen = ref(false);
const configTarget = ref<AppProjectThread | null>(null);
const configTitle = ref('');
const configModel = ref('');
const configThinking = ref('');
const savingConfig = ref(false);

function openConfigureDialog(thread: AppProjectThread): void {
  configTarget.value = thread;
  configTitle.value = thread.title;
  configModel.value = thread.model ?? '';
  configThinking.value = thread.thinking ?? '';
  configOpen.value = true;
}

async function submitConfigure(): Promise<void> {
  if (!configTarget.value || savingConfig.value) return;
  savingConfig.value = true;
  try {
    await store.updateThread(props.sessionId, configTarget.value.id, {
      title: configTitle.value.trim() || undefined,
      model: configModel.value || undefined,
      thinking: configThinking.value || undefined,
    });
    configOpen.value = false;
  } finally {
    savingConfig.value = false;
  }
}

async function stopThread(thread: AppProjectThread): Promise<void> {
  await store.updateThread(props.sessionId, thread.id, { action: 'stop' });
}

async function toggleDone(thread: AppProjectThread): Promise<void> {
  const nextStatus: AppProjectThreadStatus = thread.status === 'done' ? 'idle' : 'done';
  await store.updateThread(props.sessionId, thread.id, { status: nextStatus });
}
</script>

<template>
  <div class="ov-root">
    <div class="ov-inner">
      <header class="ov-head">
        <h2 class="ov-title">{{ t('projects.overview.title') }}</h2>
        <Tooltip :text="t('projects.overview.newThread')">
          <IconButton size="sm" :label="t('projects.overview.newThread')" @click="openCreateDialog">
            <Icon name="plus" size="sm" />
          </IconButton>
        </Tooltip>
      </header>

      <div class="ov-filters" role="tablist">
        <button
          v-for="opt in filterOptions"
          :key="opt.id"
          type="button"
          role="tab"
          class="ov-pill"
          :class="{ active: filter === opt.id, [`st-${opt.id}`]: opt.id !== 'all' }"
          :aria-selected="filter === opt.id"
          @click="filter = opt.id"
        >
          <Icon v-if="opt.icon" :name="opt.icon" size="sm" class="ov-pill-ic" aria-hidden="true" />
          <span>{{ opt.label }}</span>
          <span class="ov-pill-count">{{ opt.count }}</span>
        </button>
      </div>

      <div v-if="threads.length === 0" class="ov-empty">
        <EmptyState
          icon="side-chat"
          :title="t('projects.overview.emptyTitle')"
          :description="t('projects.overview.emptyHint')"
        >
          <Button variant="secondary" size="sm" @click="openCreateDialog">
            <Icon name="plus" size="sm" />
            <span>{{ t('projects.overview.newThread') }}</span>
          </Button>
        </EmptyState>
      </div>

      <div v-else-if="groups.length === 0" class="ov-empty-filter">
        {{ t('projects.overview.emptyFilter') }}
      </div>

      <div v-else class="ov-groups">
        <section v-for="group in groups" :key="group.status" class="ov-group">
          <button
            type="button"
            class="ov-group-head"
            :aria-expanded="!collapsedGroups[group.status]"
            @click="toggleGroup(group.status)"
          >
            <Icon
              name="chevron-right"
              size="sm"
              class="ov-group-chevron"
              :class="{ open: !collapsedGroups[group.status] }"
              aria-hidden="true"
            />
            <Icon :name="group.icon" size="sm" class="ov-group-ic" :class="`st-${group.status}`" aria-hidden="true" />
            <span class="ov-group-label">{{ group.label }}</span>
            <span class="ov-group-count">{{ group.items.length }}</span>
          </button>

          <div class="ov-group-body-wrap" :class="{ open: !collapsedGroups[group.status] }">
            <div class="ov-group-body-inner">
              <TransitionGroup name="ov-list" tag="div" class="ov-cards">
                <article
                  v-for="thread in group.items"
                  :key="thread.id"
                  class="ov-card"
                  role="button"
                  tabindex="0"
                  @click="emit('openThread', thread)"
                  @keydown.enter.prevent="emit('openThread', thread)"
                  @keydown.space.prevent="emit('openThread', thread)"
                >
                  <div class="ov-card-top">
                    <Icon
                      :name="statusIcon(thread.status)"
                      size="sm"
                      class="ov-card-ic"
                      :class="`st-${thread.status}`"
                      aria-hidden="true"
                    />
                    <span class="ov-card-title">{{ thread.title }}</span>
                    <span v-if="thread.role" class="ov-chip">{{ thread.role }}</span>
                    <span v-if="thread.readOnly" class="ov-chip">{{ t('projects.thread.readOnlyBadge') }}</span>
                    <div class="ov-card-actions" @click.stop>
                      <Tooltip :text="t('projects.overview.configure')">
                        <IconButton size="sm" :label="t('projects.overview.configure')" @click="openConfigureDialog(thread)">
                          <Icon name="sliders" size="sm" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip v-if="thread.status === 'working'" :text="t('projects.overview.stop')">
                        <IconButton size="sm" :label="t('projects.overview.stop')" @click="stopThread(thread)">
                          <Icon name="stop" size="sm" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip
                        v-else
                        :text="thread.status === 'done' ? t('projects.overview.reopen') : t('projects.overview.markDone')"
                      >
                        <IconButton
                          size="sm"
                          :label="thread.status === 'done' ? t('projects.overview.reopen') : t('projects.overview.markDone')"
                          @click="toggleDone(thread)"
                        >
                          <Icon name="check" size="sm" />
                        </IconButton>
                      </Tooltip>
                    </div>
                  </div>

                  <div v-if="thread.status === 'waiting_on_you'" class="ov-waiting">
                    <Icon name="alert-triangle" size="sm" class="ov-waiting-ic" aria-hidden="true" />
                    <span>{{ thread.statusNote || t('projects.overview.waitingAction') }}</span>
                  </div>

                  <div
                    v-else-if="thread.status === 'working' && progressSummary(thread)"
                    class="ov-progress"
                  >
                    <div class="ov-progress-row">
                      <span class="ov-progress-step">{{ progressSummary(thread)?.current || thread.lastSummary || '' }}</span>
                      <span class="ov-progress-num">
                        {{ t('projects.overview.progressSteps', { done: progressSummary(thread)!.done, total: progressSummary(thread)!.total }) }}
                      </span>
                    </div>
                    <div class="ov-progress-track">
                      <div class="ov-progress-fill" :style="{ width: `${progressSummary(thread)!.pct}%` }" />
                    </div>
                  </div>

                  <p v-else-if="thread.wrapUp?.recap || thread.lastSummary" class="ov-summary">
                    {{ thread.wrapUp?.recap || thread.lastSummary }}
                  </p>

                  <div v-if="modelLabelFor(thread.model) || threadUsageLabel(thread.id)" class="ov-card-meta">
                    <span v-if="modelLabelFor(thread.model)">{{ modelLabelFor(thread.model) }}</span>
                    <span v-if="thinkingTextFor(thread.thinking)" class="ov-meta-sep" aria-hidden="true">·</span>
                    <span v-if="thinkingTextFor(thread.thinking)">{{ thinkingTextFor(thread.thinking) }}</span>
                    <span class="ov-meta-spacer" />
                    <span v-if="threadUsageLabel(thread.id)" class="ov-usage">{{ threadUsageLabel(thread.id) }}</span>
                  </div>
                </article>
              </TransitionGroup>
            </div>
          </div>
        </section>
      </div>
    </div>

    <Dialog :open="createOpen" :title="t('projects.overview.createDialog.title')" @close="createOpen = false">
      <form class="ov-form" @submit.prevent="submitCreate">
        <label class="ov-field">
          <span class="ov-label">{{ t('projects.overview.createDialog.threadTitleLabel') }}</span>
          <Input v-model="createTitle" :placeholder="t('projects.overview.createDialog.threadTitlePlaceholder')" autofocus />
        </label>
        <label class="ov-field">
          <span class="ov-label">{{ t('projects.overview.createDialog.briefLabel') }}</span>
          <Textarea v-model="createBrief" :rows="4" :placeholder="t('projects.overview.createDialog.briefPlaceholder')" />
        </label>
        <div class="ov-field-grid">
          <label class="ov-field">
            <span class="ov-label">{{ t('projects.overview.createDialog.roleLabel') }}</span>
            <select v-model="createRole" class="ov-select">
              <option value="">{{ t('projects.overview.createDialog.roleNone') }}</option>
              <option v-for="r in projectDetail?.roles ?? []" :key="r.name" :value="r.name">
                {{ r.name }}
              </option>
            </select>
          </label>
          <label class="ov-field">
            <span class="ov-label">{{ t('projects.overview.createDialog.modelLabel') }}</span>
            <select v-model="createModel" class="ov-select">
              <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
              <option v-for="m in catalogModels" :key="m.id" :value="m.id">
                {{ m.displayName || m.model }}
              </option>
            </select>
          </label>
        </div>
        <div class="ov-field-grid">
          <label class="ov-field">
            <span class="ov-label">{{ t('projects.overview.createDialog.thinkingLabel') }}</span>
            <select v-model="createThinking" class="ov-select">
              <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
              <option value="low">{{ effortLabel('low') }}</option>
              <option value="medium">{{ effortLabel('medium') }}</option>
              <option value="high">{{ effortLabel('high') }}</option>
              <option value="off">{{ effortLabel('off') }}</option>
            </select>
          </label>
          <label class="ov-checkbox-field">
            <input v-model="createReadOnly" type="checkbox" />
            <span>{{ t('projects.overview.createDialog.readOnlyLabel') }}</span>
          </label>
        </div>
        <div class="ov-form-foot">
          <Button type="button" variant="secondary" size="sm" @click="createOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            :disabled="!createTitle.trim() || !createBrief.trim() || creating"
            :loading="creating"
          >
            {{ creating ? t('projects.overview.createDialog.creating') : t('projects.overview.createDialog.create') }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog :open="configOpen" :title="t('projects.overview.configureDialog.title')" @close="configOpen = false">
      <form class="ov-form" @submit.prevent="submitConfigure">
        <label class="ov-field">
          <span class="ov-label">{{ t('projects.overview.configureDialog.titleLabel') }}</span>
          <Input v-model="configTitle" />
        </label>
        <div class="ov-field-grid">
          <label class="ov-field">
            <span class="ov-label">{{ t('projects.overview.configureDialog.modelLabel') }}</span>
            <select v-model="configModel" class="ov-select">
              <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
              <option v-for="m in catalogModels" :key="m.id" :value="m.id">
                {{ m.displayName || m.model }}
              </option>
            </select>
          </label>
          <label class="ov-field">
            <span class="ov-label">{{ t('projects.overview.configureDialog.thinkingLabel') }}</span>
            <select v-model="configThinking" class="ov-select">
              <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
              <option value="low">{{ effortLabel('low') }}</option>
              <option value="medium">{{ effortLabel('medium') }}</option>
              <option value="high">{{ effortLabel('high') }}</option>
              <option value="off">{{ effortLabel('off') }}</option>
            </select>
          </label>
        </div>
        <div class="ov-form-foot">
          <Button type="button" variant="secondary" size="sm" @click="configOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" size="sm" :loading="savingConfig">
            {{ t('projects.overview.configureDialog.save') }}
          </Button>
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.ov-root {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  font-family: var(--font-ui);
}
.ov-inner {
  padding: var(--space-5) var(--space-5) var(--space-8);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ov-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.ov-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
}
.ov-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
}
.ov-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.4 var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.ov-pill:hover {
  background: var(--color-fill-2);
  color: var(--color-text);
}
.ov-pill.active {
  background: var(--color-fill-3);
  color: var(--color-text-strong);
}
.ov-pill-count {
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}
.ov-pill-ic,
.ov-group-ic,
.ov-card-ic {
  flex: none;
}
.st-waiting_on_you {
  color: var(--color-warning);
}
.st-working {
  color: var(--color-accent);
}
.st-idle {
  color: var(--color-text-faint);
}
.st-done {
  color: var(--color-success);
}
.ov-empty {
  padding: var(--space-8) 0;
}
.ov-empty-filter {
  padding: var(--space-6) 0;
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-text-faint);
}
.ov-groups {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ov-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ov-group-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  border: none;
  background: transparent;
  padding: var(--space-05) 0;
  cursor: pointer;
  text-align: left;
  font-family: var(--font-ui);
}
.ov-group-chevron {
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.ov-group-chevron.open {
  transform: rotate(90deg);
}
.ov-group-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--color-text-muted);
}
.ov-group-count {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.ov-group-body-wrap {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.ov-group-body-wrap.open {
  grid-template-rows: 1fr;
}
.ov-group-body-inner {
  overflow: hidden;
  min-height: 0;
}
.ov-cards {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.ov-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
  cursor: pointer;
  outline: none;
  transition: background var(--duration-fast) var(--ease-out);
}
.ov-card:hover {
  background: var(--color-fill-2);
}
.ov-card:focus-visible {
  box-shadow: var(--p-focus-ring);
}
.ov-card-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.ov-card-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ov-chip {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-size: var(--text-2xs);
  line-height: 1.6;
}
.ov-card-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  flex: none;
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.ov-card:hover .ov-card-actions,
.ov-card:focus-within .ov-card-actions {
  opacity: 1;
}
.ov-waiting {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-md);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-xs);
  line-height: 1.4;
}
.ov-waiting-ic {
  flex: none;
}
.ov-progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ov-progress-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.ov-progress-step {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
.ov-progress-num {
  flex: none;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.ov-progress-track {
  height: 4px;
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  overflow: hidden;
}
.ov-progress-fill {
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  transition: width var(--duration-base) var(--ease-out);
}
.ov-summary {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ov-card-meta {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.ov-meta-spacer {
  flex: 1 1 auto;
}
.ov-usage {
  font-variant-numeric: tabular-nums;
}
.ov-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.ov-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ov-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.ov-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
  align-items: end;
}
.ov-select {
  height: 34px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-text);
  font: 400 var(--text-sm)/1.4 var(--font-ui);
}
.ov-checkbox-field {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  height: 34px;
  font-size: var(--text-sm);
  color: var(--color-text);
  cursor: pointer;
}
.ov-form-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.ov-list-enter-active,
.ov-list-leave-active {
  transition: opacity var(--duration-base) var(--ease-out), transform var(--duration-base) var(--ease-out);
}
.ov-list-enter-from,
.ov-list-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
@media (prefers-reduced-motion: reduce) {
  .ov-group-chevron,
  .ov-group-body-wrap,
  .ov-card,
  .ov-card-actions,
  .ov-progress-fill,
  .ov-list-enter-active,
  .ov-list-leave-active {
    transition: none;
  }
}
</style>
