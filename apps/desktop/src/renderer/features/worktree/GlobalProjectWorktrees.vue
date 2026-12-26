<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '../../ui';
import type { AppProjectWorktree, AppWorktree } from '../../core/api';
import { projectWorktreesStore } from '../../client/stores';
import SettingsSection from '../projects/settings/SettingsSection.vue';
import { sizeText } from '../projects/settings/format';
import { useLossChecks } from '../projects/settings/useLossChecks';
import { worktreeStatus, type WorktreeStatus } from '../projects/settings/worktreeView';
import ManageProjectWorktreeRow from './ManageProjectWorktreeRow.vue';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const FEW = 3;
const DEFAULT_SPARE_DAYS = 7;

const props = defineProps<{ projectId: string; name: string; items: AppWorktree[]; bytes: number }>();
const emit = defineEmits<{ manage: [] }>();

const { t } = useI18n();
const store = projectWorktreesStore();
const losses = useLossChecks(() => props.projectId);
const showAll = ref(false);
const openedAt = Date.now();

const shown = computed(() => (showAll.value ? props.items : props.items.slice(0, FEW)));
const records = computed(() => new Map(store.inventoryById[props.projectId]?.items.map((item) => [item.id, item])));

function recordOf(item: AppWorktree): AppProjectWorktree | undefined {
  return item.project === undefined ? undefined : records.value.get(item.project.worktreeId);
}

function statusOf(record: AppProjectWorktree): WorktreeStatus {
  const loss = record.loss ?? losses.checks.value[record.id];
  return worktreeStatus(loss === undefined ? record : { ...record, loss }, {
    now: openedAt,
    spareTtlDays: store.inventoryById[props.projectId]?.settings.spareTtlDays ?? DEFAULT_SPARE_DAYS,
  }, t);
}

const rows = computed(() =>
  shown.value.map((item) => {
    const record = recordOf(item);
    return { item, record, status: record === undefined ? undefined : statusOf(record) };
  }),
);
const uncounted = computed(() =>
  rows.value.flatMap(({ record }) => (record?.state === 'kept' && record.loss === undefined ? [record] : [])));

onMounted(() => void projectWorktreeActions().load(props.projectId).catch(() => {}));
watch(() => uncounted.value.map((item) => `${item.id} ${item.updatedAt}`).join('\n'), (key) => {
  if (key !== '') void losses.load(uncounted.value.map((item) => item.id));
}, { immediate: true });
</script>

<template>
  <SettingsSection
    class="wtp-project"
    :data-project="projectId"
    :title="name"
    :hint="t('projectWorktrees.list.summary', { n: items.length, size: sizeText(bytes) })"
  >
    <template #side>
      <Button class="wtp-small" variant="secondary" @click="emit('manage')">
        {{ t('projectWorktrees.global.manageInProject') }}
      </Button>
    </template>
    <div class="wtp-project-rows">
      <ManageProjectWorktreeRow v-for="row in rows" :key="row.item.path" :worktree="row.item" :record="row.record" :status="row.status" />
      <button v-if="shown.length < items.length" type="button" class="wtp-show-all" @click="showAll = true">
        {{ t('projectWorktrees.list.showAll', { n: items.length }) }}
      </button>
    </div>
  </SettingsSection>
</template>

<style scoped src="./global-worktrees.css"></style>
