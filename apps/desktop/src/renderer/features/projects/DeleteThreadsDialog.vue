<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Spinner } from '../../ui';
import type { AppProjectWorktree } from '../../core/api';
import { projectWorktreesStore, projectsStore } from '../../client/stores';
import { lossBlock, lossKind, threadOf, type LossBlock } from './settings/worktreeView';
import { useLossChecks } from './settings/useLossChecks';
import { projectActions } from '../../client/composables/projectActions';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string; sessionId: string; threadIds: string[] }>();
const emit = defineEmits<{ close: []; done: [deletedIds: string[]] }>();

const { t } = useI18n();
const store = projectsStore();
const worktrees = projectWorktreesStore();
const { checks, loading, failure, changed, load, stillTrue } = useLossChecks(props.projectId);
const preparing = ref(true);
const prepareFailure = ref<unknown>(null);
const deleting = ref(false);
const deletedIds = ref(new Set<string>());
const problem = ref('');

const ids = computed(() => props.threadIds.filter((id) => !deletedIds.value.has(id)));
const threads = computed(() => {
  const wanted = new Set(ids.value);
  return store.threadsFor(props.sessionId).filter((thread) => wanted.has(thread.id));
});
const only = computed(() => (ids.value.length === 1 ? threads.value[0] : undefined));
const owned = computed(() => {
  const wanted = new Set(ids.value);
  return (worktrees.inventoryById[props.projectId]?.items ?? []).filter(
    (item) => item.state !== 'spare' && item.state !== 'removing' && item.attention !== 'missing' && wanted.has(threadOf(item) ?? ''),
  );
});

function blockOf(worktree: AppProjectWorktree): LossBlock | undefined {
  const check = checks.value[worktree.id];
  return check === undefined ? 'unchecked' : lossBlock({ ...check, inUse: false }, worktree.branch);
}

const removable = computed(() => owned.value.filter((item) => blockOf(item) === undefined));
const withFiles = computed(() => removable.value.filter((item) => lossKind(checks.value[item.id]!) === 'files'));
const withCommits = computed(() => removable.value.filter((item) => checks.value[item.id]!.unmergedCommits > 0));
const kept = computed(() => owned.value.length - removable.value.length);
const working = computed(() => threads.value.filter((thread) => ['working', 'queued', 'waiting_on_you'].includes(thread.status)).length);
const lines = computed(() => {
  const line = (key: 'working' | 'unmerged' | 'files', n: number) =>
    n === 0 ? [] : [{ key, text: only.value ? t(`projectWorktrees.deleteMany.${key}One`) : t(`projectWorktrees.deleteMany.${key}`, { n }, n) }];
  return [...line('working', working.value), ...line('unmerged', withCommits.value.length), ...line('files', withFiles.value.length)];
});
const busy = computed(() => preparing.value || loading.value);
const failed = computed(() => prepareFailure.value ?? failure.value);

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function prepare(): Promise<void> {
  preparing.value = true;
  prepareFailure.value = null;
  try {
    await Promise.all([projectWorktreeActions().load(props.projectId), projectActions().loadSessionThreads(props.sessionId, { background: true })]);
    if (owned.value.length > 0) await load(owned.value.map((item) => item.id));
  } catch (error) {
    prepareFailure.value = error;
  } finally {
    preparing.value = false;
  }
}

async function remove(): Promise<void> {
  if (deleting.value || busy.value || failed.value) return;
  deleting.value = true;
  problem.value = '';
  const plan = removable.value.map((item) => ({
    id: item.id,
    threadId: threadOf(item)!,
    kind: lossKind(checks.value[item.id]!),
  }));
  const errors: string[] = [];
  try {
    if (plan.length > 0 && !(await stillTrue(plan.map((item) => item.id)))) return;
    for (const id of ids.value) {
      try {
        await projectActions().deleteThread(props.sessionId, id);
        deletedIds.value = new Set([...deletedIds.value, id]);
      } catch (error) {
        errors.push(detailOf(error));
      }
    }
    for (const kind of ['files', 'unmerged'] as const) {
      const worktreeIds = plan.filter((item) => item.kind === kind && deletedIds.value.has(item.threadId)).map((item) => item.id);
      if (worktreeIds.length === 0) continue;
      await projectWorktreeActions()
        .remove(props.projectId, { worktreeIds, allow: kind, ...(kind === 'files' ? { saveCopies: true } : {}) })
        .catch(() => undefined);
    }
  } catch (error) {
    errors.push(detailOf(error));
  } finally {
    deleting.value = false;
  }
  if (errors.length === 0) {
    emit('done', [...deletedIds.value]);
    return;
  }
  const n = Math.max(1, ids.value.length);
  problem.value = t('projectWorktrees.deleteMany.failed', { n, detail: [...new Set(errors)].join(' ') }, n);
}

function close(): void {
  if (deletedIds.value.size > 0) emit('done', [...deletedIds.value]);
  else emit('close');
}

onMounted(prepare);
</script>

<template>
  <Dialog
    :open="true"
    :title="only ? t('projectWorktrees.deleteMany.titleOne', { title: only.title }) : t('projectWorktrees.deleteMany.title', { n: ids.length }, ids.length)"
    size="md"
    :close-on-esc="!deleting"
    :close-on-overlay="!deleting"
    initial-focus="[data-action='cancel']"
    @close="close"
  >
    <p v-if="busy" class="ps-para is-muted busy"><Spinner size="sm" />{{ t('projectWorktrees.loss.checking') }}</p>
    <p v-else-if="failed" class="ps-para" role="alert">{{ t('projectWorktrees.loss.checkFailed', { detail: detailOf(failed) }) }}</p>
    <template v-else>
      <p v-if="changed" class="ps-para changed" role="alert">{{ t('projectWorktrees.loss.changed') }}</p>
      <ul v-if="lines.length > 0">
        <li v-for="line in lines" :key="line.key" :data-line="line.key">{{ line.text }}</li>
      </ul>
      <div v-if="withFiles.length > 0" class="ps-group files">
        <div v-for="item in withFiles" :key="item.id" :data-worktree="item.id">
          <span v-if="!only" class="ps-title">{{ item.threadTitle ?? item.lastThreadTitle ?? item.name }}</span>
          <span class="names">
            <code v-for="file in checks[item.id]!.uncommittedFiles" :key="file" class="ps-code">{{ file }}</code>
          </span>
        </div>
      </div>
      <p v-if="kept > 0" class="ps-para">{{ t('projectWorktrees.deleteMany.kept', { n: kept }, kept) }}</p>
      <p class="ps-para is-muted">{{ t(only ? 'projectWorktrees.deleteMany.conversation' : 'projectWorktrees.deleteMany.conversations') }}</p>
    </template>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <Button variant="secondary" data-action="cancel" :disabled="deleting" @click="close">{{ t('projectWorktrees.cancel') }}</Button>
      <Button danger data-action="confirm" :disabled="busy || Boolean(failed) || ids.length === 0" :loading="deleting" @click="remove">
        {{ only ? t('projectWorktrees.deleteMany.button') : t('projectWorktrees.deleteMany.buttonN', { n: ids.length }) }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.busy { display: flex; align-items: center; gap: var(--space-2); }
.changed { color: var(--color-warning); }
ul { margin: 0; padding: 0; list-style: none; font-size: var(--text-sm); line-height: 24px; }
.files { max-height: 240px; margin-top: var(--space-3); padding: var(--space-2) var(--space-4); overflow: auto; }
.files > div { padding: 6px 0; }
.names { display: flex; flex-wrap: wrap; gap: var(--space-1) 6px; }
.problem { margin-top: var(--space-3); }
</style>
