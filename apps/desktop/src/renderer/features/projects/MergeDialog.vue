<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, IconButton, Link, Spinner } from '../../ui';
import type { AppProjectMergePreview, AppProjectMergeResult } from '../../core/api';
import { projectWorktreesStore } from '../../client/stores';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

type Item = AppProjectMergePreview['items'][number];

const props = defineProps<{ projectId: string; threadIds?: string[] }>();
const emit = defineEmits<{ close: []; openThread: [threadId: string]; viewChanges: [threadId: string] }>();

const { t, locale } = useI18n();
const store = projectWorktreesStore();
const preview = ref<AppProjectMergePreview>();
const loading = ref(true);
const merging = ref(false);
const leaving = ref<string | null>(null);
const problem = ref('');
const skipped = ref(new Set<string>());
const open = ref<string | null>(null);
const results = ref<Record<string, AppProjectMergeResult>>({});

const items = computed(() => (preview.value?.items ?? []).filter((item) => results.value[item.threadId] !== undefined || can(item) || item.blockedBy !== undefined));
const chosen = computed(() => items.value.filter((item) => can(item) && !skipped.value.has(item.threadId)));
const finished = computed(() => Object.keys(results.value).length > 0);
const branch = computed(() => preview.value?.targetBranch ?? '');
const dirtyFiles = computed(() => preview.value?.mainFolderDirtyFiles ?? []);
const skippedHooks = computed(() => preview.value?.skippedHooks ?? []);
const blockedByUser = computed(() => items.value.some((item) => item.blockedBy === 'main_dirty' || results.value[item.threadId]?.blockedBy === 'main_dirty'));

function can(item: Item): boolean {
  return results.value[item.threadId] === undefined && (item.ready || item.blockedBy === 'conflict');
}

function count(key: 'commits' | 'files', n: number): string {
  return t(`projectWorktrees.merge.${key}`, { n }, n);
}

function listed(files: readonly string[]): { type: 'element' | 'literal'; value: string }[] {
  return new Intl.ListFormat(locale.value).formatToParts(files);
}

function conflictText(files: readonly string[] | undefined): string {
  const n = files?.length ?? 0;
  return n > 0 ? t('projectWorktrees.merge.conflictsN', { n }, n) : t('projectWorktrees.merge.conflicts');
}

function statusOf(item: Item): { text: string; busy?: boolean; waiting?: boolean } {
  const result = results.value[item.threadId];
  if (result !== undefined) {
    if (result.status === 'merged') return { text: t('projectWorktrees.merge.merged') };
    if (result.status === 'conflict') {
      const n = result.conflictFiles?.length ?? 0;
      return { text: n > 0 ? t('projectWorktrees.merge.solvingN', { n }, n) : t('projectWorktrees.merge.solving'), waiting: true };
    }
    if (result.status === 'blocked') return { text: blockedText(result.blockedBy), waiting: true };
    return { text: t('projectWorktrees.merge.error', { detail: result.error ?? '' }), waiting: true };
  }
  if (merging.value && chosen.value.includes(item)) {
    return { text: t('projectWorktrees.state.merging', { branch: branch.value }), busy: true };
  }
  if (item.blockedBy === 'conflict') return { text: conflictText(item.conflictFiles) };
  if (item.blockedBy !== undefined) return { text: blockedText(item.blockedBy), waiting: true };
  return { text: t('projectWorktrees.merge.noConflicts') };
}

function blockedText(reason: string | undefined): string {
  return reason === 'working' || reason === 'uncommitted' || reason === 'main_dirty'
    ? t(`projectWorktrees.merge.${reason}`)
    : t('projectWorktrees.merge.blocked');
}

function toggle(threadId: string): void {
  const next = new Set(skipped.value);
  if (!next.delete(threadId)) next.add(threadId);
  skipped.value = next;
}

function fail(error: unknown): void {
  problem.value = t('projectWorktrees.merge.failed', { detail: error instanceof Error ? error.message : String(error) });
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    preview.value = await projectWorktreeActions().loadMergePreview(props.projectId, props.threadIds);
  } catch (error) {
    fail(error);
  } finally {
    loading.value = false;
  }
}

async function merge(): Promise<void> {
  if (merging.value || chosen.value.length === 0) return;
  merging.value = true;
  problem.value = '';
  try {
    const done = await projectWorktreeActions().merge(props.projectId, chosen.value.map((item) => item.threadId));
    results.value = { ...results.value, ...Object.fromEntries(done.map((result) => [result.threadId, result])) };
    open.value = null;
  } catch (error) {
    fail(error);
  } finally {
    merging.value = false;
  }
}

async function leave(item: Item): Promise<void> {
  if (leaving.value !== null || merging.value) return;
  leaving.value = item.threadId;
  problem.value = '';
  try {
    await projectWorktreeActions().leaveOnBranch(props.projectId, [item.worktreeId]);
    await load();
    if (items.value.length === 0) emit('close');
  } catch (error) {
    fail(error);
  } finally {
    leaving.value = null;
  }
}

onMounted(async () => {
  await load();
  open.value = items.value[0]?.threadId ?? null;
});
</script>

<template>
  <Dialog
    :open="true"
    :title="branch ? t('projectWorktrees.merge.title', { branch }) : t('projectWorktrees.merge.merge')"
    size="lg"
    :close-on-esc="!merging"
    :close-on-overlay="!merging"
    initial-focus="[data-action='not-now']"
    @close="emit('close')"
  >
    <p v-if="loading && preview === undefined" class="ps-para is-muted busy">
      <Spinner size="sm" />{{ t('projectWorktrees.merge.loading') }}
    </p>
    <template v-else-if="preview">
      <div class="ps-group">
        <div v-for="item in items" :key="item.threadId" :data-thread="item.threadId">
          <div class="head">
            <Checkbox
              :model-value="can(item) ? !skipped.has(item.threadId) : results[item.threadId]?.status === 'merged'"
              :disabled="!can(item) || merging"
              :label="t('projectWorktrees.merge.pick', { title: item.title })"
              @update:model-value="toggle(item.threadId)"
            />
            <button type="button" class="ps-main ps-disclosure" @click="open = open === item.threadId ? null : item.threadId">
              <span class="ps-title name" :data-hint="item.title">{{ item.title }}</span>
              <span class="ps-hint">
                {{ t('projectWorktrees.merge.counts', { commits: count('commits', item.commits), files: count('files', item.filesChanged) }) }}
              </span>
            </button>
            <span class="ps-status" :class="{ 'is-you': statusOf(item).waiting }">
              <Spinner v-if="statusOf(item).busy" size="xs" />{{ statusOf(item).text }}
            </span>
            <IconButton
              size="sm"
              :label="t('projectWorktrees.merge.showCommits')"
              :tooltip="t('projectWorktrees.merge.showCommits')"
              :aria-expanded="open === item.threadId"
              @click="open = open === item.threadId ? null : item.threadId"
            >
              <Icon class="ps-chevron" :class="{ 'is-open': open === item.threadId }" name="chevron-right" size="sm" />
            </IconButton>
          </div>
          <div v-if="item.blockedBy === 'conflict' && can(item)" class="inside">
            <template v-if="item.conflictFiles?.length">
              <template v-for="(part, index) in listed(item.conflictFiles)" :key="index"><code v-if="part.type === 'element'" class="ps-code">{{ part.value }}</code><template v-else>{{ part.value }}</template></template>
              {{ t('projectWorktrees.merge.conflictFilesText', { branch }) }}
            </template>
            <template v-else>{{ t('projectWorktrees.merge.conflictText', { branch }) }}</template>
          </div>
          <div v-if="open === item.threadId" class="inside">
            <div v-for="commit in item.log ?? []" :key="commit.sha" class="commit">
              <span class="ps-mono">{{ commit.sha }}</span><span>{{ commit.subject }}</span>
            </div>
            <div v-if="!item.log?.length" class="commit">
              <span>{{ t('projectWorktrees.merge.onBranch', { commits: count('commits', item.commits), branch: item.branch }) }}</span>
            </div>
            <div class="links">
              <Link class="ps-link" @click="emit('viewChanges', item.threadId)">{{ t('projectWorktrees.merge.viewChanges') }}</Link>
              <Link class="ps-link" @click="emit('openThread', item.threadId)">{{ t('projectWorktrees.merge.openThread') }}</Link>
              <Link v-if="can(item)" class="ps-link" :disabled="leaving !== null || merging" @click="leave(item)">
                {{ t('projectWorktrees.merge.leave') }}
              </Link>
            </div>
          </div>
        </div>
        <div v-if="items.length === 0" class="ps-none">{{ t('projectWorktrees.merge.nothing') }}</div>
      </div>
      <p v-if="blockedByUser && dirtyFiles.length > 0" class="ps-para dirty">
        {{ t('projectWorktrees.merge.waitingText', { files: dirtyFiles.join(', ') }) }}
      </p>
      <p v-if="items.length > 0 && !finished" class="ps-para is-muted">{{ t('projectWorktrees.merge.note') }}</p>
      <p v-if="items.length > 0 && !finished && skippedHooks.length > 0" class="ps-para is-muted" data-hooks>
        {{ t('projectWorktrees.merge.hooks', { hooks: skippedHooks.join(', ') }) }}
      </p>
    </template>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <template v-if="finished && chosen.length === 0">
        <Button data-action="not-now" @click="emit('close')">{{ t('projectWorktrees.done') }}</Button>
      </template>
      <template v-else>
        <Button variant="secondary" data-action="not-now" :disabled="merging" @click="emit('close')">
          {{ t('projectWorktrees.merge.notNow') }}
        </Button>
        <Button data-action="merge" :disabled="chosen.length === 0" :loading="merging" @click="merge">
          {{ chosen.length > 0 ? t('projectWorktrees.merge.mergeN', { n: chosen.length }) : t('projectWorktrees.merge.merge') }}
        </Button>
      </template>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.busy { display: flex; align-items: center; gap: var(--space-2); }
.head :deep(.ui-icon-button svg) { width: 14px; height: 14px; }
.head { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 10px var(--space-4); }
.name, .ps-disclosure .ps-hint { display: block; }
.inside { padding: 0 var(--space-4) var(--space-3) 45px; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.commit { display: flex; gap: 10px; line-height: 24px; }
.commit > :last-child { color: var(--color-text); }
.links { display: flex; gap: var(--space-4); margin-top: 2px; line-height: 24px; }
.dirty { overflow-wrap: anywhere; }
.problem { margin-top: var(--space-3); }
</style>
