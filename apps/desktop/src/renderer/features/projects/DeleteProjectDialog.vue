<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Spinner } from '../../ui';
import { projectWorktreesStore, projectsStore } from '../../client/stores';
import { clearProjectDrafts } from './settings/drafts';
import { pathText } from './settings/format';
import { projectActions } from '../../client/composables/projectActions';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

interface Loss {
  id: string;
  text: string;
  names?: string[];
}

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ close: []; deleted: [] }>();

const SHOWN_NAMES = 3;

const { t } = useI18n();
const store = projectsStore();
const worktrees = projectWorktreesStore();
const loading = ref(true);
const checkFailed = ref<string | null>(null);
const deleting = ref(false);
const problem = ref('');

const project = computed(() => store.detailById[props.projectId]);
const name = computed(() => project.value?.name ?? store.projects.find((item) => item.id === props.projectId)?.name ?? '');
const working = computed(() => {
  const counts = project.value?.threadCounts;
  return counts === undefined ? 0 : counts.working + counts.queued;
});
const uploads = computed(() => {
  const own = project.value?.paths.filesDir;
  return (project.value?.files ?? []).filter(
    (file) => file.kind === 'text' || (own !== undefined && file.kind === 'file' && file.path.startsWith(own)),
  );
});

const losses = computed<Loss[]>(() => {
  const detail = project.value;
  if (detail === undefined) return [];
  const scripts = (worktrees.scriptsById[props.projectId] ?? []).some((script) => script.content !== '');
  const counted = (id: 'memory' | 'roles' | 'outcome' | 'outputs' | 'uploads', names: string[]): Loss[] =>
    names.length === 0 ? [] : [{ id, text: t(`projectSettings.danger.${id}`, { n: names.length }, names.length), names }];
  const found: Loss[] = [
    ...(detail.instructions.trim() === '' ? [] : [{ id: 'instructions', text: t('projectSettings.danger.instructions') }]),
    ...counted('memory', detail.memory.filter((note) => note.size > 0).map((note) => note.file)),
    ...counted('roles', detail.roles.map((role) => role.name)),
    ...counted('outcome', (detail.outcome ?? []).map((entry) => entry.name)),
    ...counted('outputs', detail.outputs.map((file) => file.name)),
    ...counted('uploads', uploads.value.map((file) => file.name)),
    ...(scripts ? [{ id: 'scripts', text: t('projectSettings.danger.scripts') }] : []),
  ];
  return found.length > 0 ? found : [{ id: 'settings', text: t('projectSettings.danger.onlySettings') }];
});
const stays = computed(() => {
  const path = project.value?.workspacePath;
  return [
    path ? t('projectSettings.danger.folder', { path: pathText(path) }) : t('projectSettings.danger.noFolder'),
    t('projectSettings.danger.branches'),
    t('projectSettings.danger.chat'),
  ];
});

function namesText(names: readonly string[]): string {
  const shown = names.slice(0, SHOWN_NAMES).join(', ');
  const rest = names.length - SHOWN_NAMES;
  return rest > 0 ? t('projectSettings.danger.namesMore', { names: shown, n: rest }) : shown;
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function remove(): Promise<void> {
  if (deleting.value) return;
  deleting.value = true;
  problem.value = '';
  try {
    await projectActions().deleteProject(props.projectId);
    clearProjectDrafts(props.projectId);
    emit('deleted');
  } catch (error) {
    problem.value = t('projectSettings.danger.failed', { detail: detailOf(error) });
  } finally {
    deleting.value = false;
  }
}

onMounted(async () => {
  const [detail] = await Promise.all([
    projectActions().loadProject(props.projectId),
    projectWorktreeActions().loadScripts(props.projectId).catch(() => undefined),
  ]);
  if (detail === null) checkFailed.value = store.loadErrorById[props.projectId] ?? '';
  loading.value = false;
});
</script>

<template>
  <Dialog
    :open="true"
    :title="t('projectSettings.danger.deleteTitle', { name })"
    size="md"
    :close-on-esc="!deleting"
    :close-on-overlay="!deleting"
    initial-focus="[data-action='cancel']"
    @close="emit('close')"
  >
    <p v-if="loading" class="muted busy"><Spinner size="sm" />{{ t('projectSettings.danger.checking') }}</p>
    <p v-else-if="checkFailed !== null" role="alert">{{ t('projectSettings.danger.unknown', { detail: checkFailed }) }}</p>
    <div v-else class="lists">
      <p v-if="working > 0" class="warning">{{ t('projectSettings.danger.working', { n: working }, working) }}</p>
      <div>
        <h4>{{ t('projectSettings.danger.deleted') }}</h4>
        <ul>
          <li v-for="loss in losses" :key="loss.id" :data-loss="loss.id">
            {{ loss.text }}
            <small v-if="loss.names?.length" :data-hint="loss.names.join('\n')">{{ namesText(loss.names) }}</small>
          </li>
        </ul>
      </div>
      <div>
        <h4>{{ t('projectSettings.danger.stays') }}</h4>
        <ul>
          <li v-for="text in stays" :key="text">{{ text }}</li>
        </ul>
      </div>
      <p class="muted">{{ t('projectSettings.danger.cantUndo') }}</p>
    </div>
    <p v-if="problem" class="ps-error" role="alert">{{ problem }}</p>
    <template #foot>
      <Button variant="secondary" data-action="cancel" :disabled="deleting" @click="emit('close')">
        {{ t('projectSettings.cancel') }}
      </Button>
      <Button danger data-action="confirm" :disabled="loading || checkFailed !== null" :loading="deleting" @click="remove">
        {{ t('projectSettings.danger.delete') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.lists { display: flex; flex-direction: column; gap: var(--space-4); }
p { margin: 0; font-size: var(--text-base); line-height: 21px; }
.muted { color: var(--color-text-muted); }
.busy { display: flex; align-items: center; gap: var(--space-2); }
.warning { color: var(--color-warning); }
h4 { margin: 0 0 2px; font-size: var(--text-sm); font-weight: var(--weight-medium); line-height: 20px; color: var(--color-text-muted); }
ul { margin: 0; padding: 0; list-style: none; font-size: var(--text-base); line-height: 22px; overflow-wrap: anywhere; }
small { display: block; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
</style>
