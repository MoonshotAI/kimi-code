<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, IconButton, Spinner } from '../../ui';
import type { AppProjectWorktree, AppProjectWorktreeRemoval } from '../../core/api';
import { projectWorktreesStore } from '../../client/stores';
import { sizeText } from './settings/format';
import { lossBlock, lossKind, worktreeTitle, type LossKind } from './settings/worktreeView';
import { useLossChecks } from './settings/useLossChecks';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ close: []; done: [removed: { worktrees: AppProjectWorktree[]; results: AppProjectWorktreeRemoval[] }] }>();

const KINDS: readonly LossKind[] = ['nothing', 'unmerged', 'files'];

const { t } = useI18n();
const store = projectWorktreesStore();
const { checks, loading, failure, changed, load, stillTrue } = useLossChecks(props.projectId);
const planned = ref<string[]>([]);
const planFailure = ref<unknown>(null);
const planning = ref(true);
const selected = ref(new Set<LossKind>(KINDS));
const open = ref<LossKind | null>('files');
const removing = ref(false);
const problem = ref('');

const inventory = computed(() => store.inventoryById[props.projectId]);
const byId = computed(() => new Map((inventory.value?.items ?? []).map((item) => [item.id, item])));

const groups = computed(() => {
  const lists: Record<LossKind, AppProjectWorktree[]> = { nothing: [], unmerged: [], files: [] };
  for (const id of planned.value) {
    const worktree = byId.value.get(id);
    const check = checks.value[id];
    if (worktree === undefined || check === undefined || lossBlock(check, worktree.branch) !== undefined) continue;
    lists[lossKind(check)].push(worktree);
  }
  return KINDS.map((kind) => ({
    kind,
    items: lists[kind],
    bytes: lists[kind].reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0),
  })).filter((group) => group.items.length > 0);
});
const chosen = computed(() => groups.value.filter((group) => selected.value.has(group.kind)));
const count = computed(() => chosen.value.reduce((sum, group) => sum + group.items.length, 0));
const bytes = computed(() => chosen.value.reduce((sum, group) => sum + group.bytes, 0));
const savesCopies = computed(() => chosen.value.some((group) => group.kind === 'files'));
const listed = computed(() => new Set(groups.value.flatMap((group) => group.items.map((item) => item.id))));
const inUse = computed(
  () => (inventory.value?.items ?? []).filter((item) => ['in_use', 'preparing', 'attention'].includes(item.state)).length,
);
const blocked = computed(
  () => (inventory.value?.items ?? []).filter((item) => ['kept', 'spare'].includes(item.state) && !listed.value.has(item.id)).length,
);
const busy = computed(() => planning.value || loading.value);
const days = computed(() => inventory.value?.settings.spareTtlDays ?? 7);

function hint(kind: LossKind): string {
  if (kind === 'nothing') return t('projectWorktrees.freeSpace.nothingText', { n: days.value }, days.value);
  return t(`projectWorktrees.freeSpace.${kind}Text`);
}

function nameOf(worktree: AppProjectWorktree): string {
  return worktree.lastThreadTitle ?? worktreeTitle(worktree, t);
}

function toggle(kind: LossKind): void {
  const next = new Set(selected.value);
  if (!next.delete(kind)) next.add(kind);
  selected.value = next;
}

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function prepare(): Promise<void> {
  planning.value = true;
  planFailure.value = null;
  try {
    const [plan] = await Promise.all([projectWorktreeActions().loadFreeSpace(props.projectId), projectWorktreeActions().load(props.projectId)]);
    planned.value = plan.groups.flatMap((group) => group.worktreeIds);
    if (planned.value.length > 0) await load(planned.value);
  } catch (error) {
    planFailure.value = error;
  } finally {
    planning.value = false;
  }
}

async function remove(): Promise<void> {
  if (count.value === 0 || removing.value) return;
  removing.value = true;
  problem.value = '';
  const batches = chosen.value.map((group) => ({ kind: group.kind, items: [...group.items] }));
  const worktrees = batches.flatMap((batch) => batch.items);
  const results: AppProjectWorktreeRemoval[] = [];
  try {
    if (!(await stillTrue(worktrees.map((item) => item.id)))) return;
    for (const { kind, items } of batches) {
      results.push(
        ...(await projectWorktreeActions().remove(props.projectId, {
          worktreeIds: items.map((item) => item.id),
          allow: kind,
          ...(kind === 'files' ? { saveCopies: true } : {}),
        })),
      );
    }
  } catch (error) {
    problem.value = t('projectWorktrees.remove.failed', { detail: detailOf(error) });
  } finally {
    removing.value = false;
  }
  if (results.length === 0) return;
  const gone = new Set(results.filter((result) => result.removed).map((result) => result.worktreeId));
  emit('done', { worktrees: worktrees.filter((item) => gone.has(item.id)), results });
  const kept = results.filter((result) => !result.removed);
  if (kept.length === 0 && problem.value === '') {
    emit('close');
    return;
  }
  if (kept.length > 0) {
    const detail = [...new Set(kept.flatMap((result) => (result.error ? [result.error] : [])))].join(' ');
    problem.value = t('projectWorktrees.freeSpace.notRemoved', { n: kept.length, detail }, kept.length);
  }
  await prepare();
}

onMounted(prepare);
</script>

<template>
  <Dialog
    :open="true"
    :title="t('projectWorktrees.freeSpace.title')"
    size="lg"
    :close-on-esc="!removing"
    :close-on-overlay="!removing"
    initial-focus="[data-action='cancel']"
    @close="emit('close')"
  >
    <p v-if="busy && groups.length === 0" class="ps-para is-muted busy">
      <Spinner size="sm" />{{ t('projectWorktrees.loss.checking') }}
    </p>
    <p v-else-if="planFailure || failure" class="ps-para" role="alert">
      {{ t('projectWorktrees.loss.checkFailed', { detail: detailOf(planFailure ?? failure) }) }}
    </p>
    <template v-else>
      <p v-if="changed" class="ps-para changed" role="alert">{{ t('projectWorktrees.loss.changed') }}</p>
      <div class="ps-group ps-gap">
        <div v-for="group in groups" :key="group.kind" :data-group="group.kind">
          <div class="head">
            <Checkbox
              :model-value="selected.has(group.kind)"
              :disabled="removing"
              :label="t(`projectWorktrees.freeSpace.${group.kind}`)"
              @update:model-value="toggle(group.kind)"
            />
            <button type="button" class="ps-main ps-disclosure" @click="open = open === group.kind ? null : group.kind">
              <span class="label">{{ t(`projectWorktrees.freeSpace.${group.kind}`) }}</span>
              <span class="ps-hint">{{ hint(group.kind) }}</span>
            </button>
            <span class="ps-status">{{ t('projectWorktrees.freeSpace.worktrees', { n: group.items.length }, group.items.length) }}</span>
            <span class="ps-size">{{ sizeText(group.bytes) }}</span>
            <IconButton
              size="sm"
              :label="t('projectWorktrees.freeSpace.show')"
              :tooltip="t('projectWorktrees.freeSpace.show')"
              :aria-expanded="open === group.kind"
              @click="open = open === group.kind ? null : group.kind"
            >
              <Icon class="ps-chevron" :class="{ 'is-open': open === group.kind }" name="chevron-right" size="sm" />
            </IconButton>
          </div>
          <div v-if="open === group.kind" class="inside">
            <div v-for="item in group.items" :key="item.id" class="item" :data-worktree="item.id">
              <span class="ps-title" :data-hint="nameOf(item)">{{ nameOf(item) }}</span>
              <span class="ps-size">{{ sizeText(item.sizeBytes) }}</span>
              <span v-if="checks[item.id]!.uncommittedFiles.length > 0" class="files">
                <code v-for="file in checks[item.id]!.uncommittedFiles" :key="file" class="ps-code">{{ file }}</code>
              </span>
              <span v-if="checks[item.id]!.unmergedCommits > 0" class="commits">
                <i18n-t keypath="projectWorktrees.freeSpace.onBranch">
                  <template #commits>{{ t('projectWorktrees.kept.unmergedN', { n: checks[item.id]!.unmergedCommits }, checks[item.id]!.unmergedCommits) }}</template>
                  <template #branch><code class="ps-code">{{ item.branch }}</code></template>
                </i18n-t>
              </span>
            </div>
          </div>
        </div>
        <div v-if="groups.length === 0" class="ps-none">{{ t('projectWorktrees.freeSpace.none') }}</div>
      </div>
      <p v-if="inUse > 0" class="ps-para is-muted">{{ t('projectWorktrees.freeSpace.inUse', { n: inUse }, inUse) }}</p>
      <p v-if="blocked > 0" class="ps-para is-muted">{{ t('projectWorktrees.freeSpace.blocked', { n: blocked }, blocked) }}</p>
    </template>
    <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    <template #foot>
      <span class="ps-foot-left">{{ bytes > 0 ? t('projectWorktrees.freeSpace.frees', { size: sizeText(bytes) }) : '' }}</span>
      <Button variant="secondary" data-action="cancel" :disabled="removing" @click="emit('close')">
        {{ t('projectWorktrees.cancel') }}
      </Button>
      <Button data-action="remove" :disabled="count === 0 || busy" :loading="removing" @click="remove">
        <template v-if="count === 0">{{ t('projectWorktrees.freeSpace.remove') }}</template>
        <template v-else>{{ t(savesCopies ? 'projectWorktrees.freeSpace.saveAndRemoveN' : 'projectWorktrees.freeSpace.removeN', { n: count }) }}</template>
      </Button>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.busy { display: flex; align-items: center; gap: var(--space-2); }
.changed { color: var(--color-warning); }
.head :deep(.ui-icon-button svg) { width: 14px; height: 14px; }
.head { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 10px var(--space-4); }
.label { display: block; font-size: var(--text-sm); font-weight: var(--weight-option-label); line-height: 20px; }
.ps-disclosure .ps-hint { display: block; }
.inside { padding: 0 var(--space-4) var(--space-3) 45px; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.item { display: grid; grid-template-columns: minmax(0, 1fr) 52px; column-gap: var(--space-3); margin-right: 36px; padding: 3px 0; }
.item .ps-title { font-size: var(--text-xs); font-weight: var(--weight-caption); }
.files, .commits { grid-column: 1; }
.files { display: flex; flex-wrap: wrap; gap: var(--space-1) 6px; margin: 2px 0 6px; color: var(--color-text); }
.problem { margin-top: var(--space-3); }
</style>
