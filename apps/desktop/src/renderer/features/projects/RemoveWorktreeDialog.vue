<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Spinner } from '../../ui';
import type { AppProjectWorktree, AppProjectWorktreeRemoval } from '../../core/api';
import { projectWorktreesStore } from '../../client/stores';
import { lossBlock, lossKind, worktreeTitle } from './settings/worktreeView';
import { useLossChecks } from './settings/useLossChecks';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string; worktree: AppProjectWorktree }>();
const emit = defineEmits<{ close: []; done: [result: AppProjectWorktreeRemoval] }>();

const { t } = useI18n();
const { checks, loading, failure, changed, load, stillTrue } = useLossChecks(props.projectId);
const removing = ref(false);
const problem = ref('');

const missing = computed(() => props.worktree.attention === 'missing');
const check = computed(() => checks.value[props.worktree.id]);
const block = computed(() => {
  if (check.value === undefined) return undefined;
  const found = lossBlock(check.value, props.worktree.branch);
  return missing.value && found === 'unchecked' ? undefined : found;
});
const kind = computed(() => (check.value === undefined ? 'nothing' : lossKind(check.value)));
const files = computed(() => check.value?.uncommittedFiles ?? []);
const commits = computed(() => check.value?.unmergedCommits ?? 0);
const ready = computed(() => check.value !== undefined && block.value === undefined && !loading.value);
const subtitle = computed(() => {
  const last = props.worktree.lastThreadTitle;
  if (props.worktree.state === 'spare' && last !== undefined) return t('projectWorktrees.remove.spareOf', { title: last });
  return worktreeTitle(props.worktree, t);
});

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function remove(): Promise<void> {
  if (!ready.value || removing.value) return;
  removing.value = true;
  problem.value = '';
  try {
    const { id } = props.worktree;
    if (!(await stillTrue([id]))) return;
    const allow = missing.value ? 'unmerged' : kind.value;
    const [result] = await projectWorktreeActions().remove(props.projectId, {
      worktreeIds: [id],
      allow,
      ...(allow === 'files' ? { saveCopies: true } : {}),
    });
    if (result?.removed === true) emit('done', result);
    else problem.value = t('projectWorktrees.remove.failed', { detail: result?.error ?? '' });
  } catch (error) {
    problem.value = t('projectWorktrees.remove.failed', { detail: detailOf(error) });
  } finally {
    removing.value = false;
  }
}

onMounted(() => load([props.worktree.id]));
</script>

<template>
  <Dialog
    :open="true"
    :title="t('projectWorktrees.remove.title')"
    size="md"
    :close-on-esc="!removing"
    :close-on-overlay="!removing"
    initial-focus="[data-action='cancel']"
    @close="emit('close')"
  >
    <template #head>
      <div class="titles">
        <div class="title">{{ t('projectWorktrees.remove.title') }}</div>
        <div class="subtitle">{{ subtitle }}</div>
      </div>
    </template>
    <p v-if="loading" class="ps-para is-muted busy"><Spinner size="sm" />{{ t('projectWorktrees.loss.checking') }}</p>
    <p v-else-if="failure" class="ps-para" role="alert">
      {{ t('projectWorktrees.loss.checkFailed', { detail: detailOf(failure) }) }}
    </p>
    <p v-else-if="block" class="ps-para">{{ t(`projectWorktrees.loss.${block}`) }}</p>
    <template v-else-if="check">
      <p v-if="changed" class="ps-para changed" role="alert">{{ t('projectWorktrees.loss.changed') }}</p>
      <i18n-t v-if="missing && worktree.branch" keypath="projectWorktrees.remove.missingBranch" tag="p" class="ps-para">
        <template #branch><code class="ps-code">{{ worktree.branch }}</code></template>
      </i18n-t>
      <p v-else-if="missing" class="ps-para">{{ t('projectWorktrees.remove.missing') }}</p>
      <template v-else>
        <template v-if="files.length > 0">
          <p class="ps-para">{{ t('projectWorktrees.remove.files', { n: files.length }, files.length) }}</p>
          <div class="ps-group ps-gap files">
            <code v-for="file in files" :key="file" class="ps-code">{{ file }}</code>
          </div>
        </template>
        <i18n-t v-if="commits > 0" keypath="projectWorktrees.remove.commits" :plural="commits" tag="p" class="ps-para">
          <template #n>{{ commits }}</template>
          <template #branch><code class="ps-code">{{ worktree.branch }}</code></template>
        </i18n-t>
        <p v-if="files.length === 0 && commits === 0" class="ps-para">{{ t('projectWorktrees.remove.nothing') }}</p>
      </template>
    </template>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <Button variant="secondary" data-action="cancel" :disabled="removing" @click="emit('close')">
        {{ t('projectWorktrees.cancel') }}
      </Button>
      <Button data-action="remove" :disabled="!ready" :loading="removing" @click="remove">
        {{ t(kind === 'files' && !missing ? 'projectWorktrees.remove.buttonFiles' : 'projectWorktrees.remove.button') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.titles { flex: 1; min-width: 0; }
.title { font-size: var(--text-lg); font-weight: var(--weight-medium); line-height: var(--leading-tight); }
.subtitle { margin-top: var(--space-1); font-size: var(--text-sm); line-height: 20px; color: var(--color-text-muted); }
.busy { display: flex; align-items: center; gap: var(--space-2); }
.changed { color: var(--color-warning); }
.files { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; max-height: 240px; overflow: auto; padding: var(--space-3) var(--space-4); }
.files > * + * { border-top: 0; }
.problem { margin-top: var(--space-3); }
</style>
