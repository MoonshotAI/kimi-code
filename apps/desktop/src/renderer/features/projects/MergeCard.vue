<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon } from '../../ui';
import { projectWorktreesStore } from '../../client/stores';
import MergeDialog from './MergeDialog.vue';
import NoticeCard from './settings/NoticeCard.vue';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ openThread: [threadId: string]; viewChanges: [threadId: string]; done: [] }>();

const SHOWN_FILES = 3;

const { t } = useI18n();
const store = projectWorktreesStore();
const open = ref(false);

const inventory = computed(() => store.inventoryById[props.projectId]);
const enabled = computed(() => inventory.value?.capabilities.includes('merge') === true);
const ready = computed(() => (enabled.value ? inventory.value?.readyToMerge ?? 0 : 0));
const preview = computed(() => store.mergePreviewById[props.projectId]);
const branch = computed(() => preview.value?.targetBranch || inventory.value?.repo.headBranch || 'main');
const waiting = computed(
  () => ready.value > 0 && preview.value?.items.some((item) => item.blockedBy === 'main_dirty') === true,
);
const files = computed(() => {
  const all = preview.value?.mainFolderDirtyFiles ?? [];
  const shown = all.slice(0, SHOWN_FILES).join(', ');
  return all.length > SHOWN_FILES ? t('projectWorktrees.merge.andMore', { files: shown, n: all.length - SHOWN_FILES }) : shown;
});

onMounted(() => void projectWorktreeActions().load(props.projectId).catch(() => undefined));
watch(
  ready,
  (count) => {
    if (count > 0) void projectWorktreeActions().loadMergePreview(props.projectId).catch(() => undefined);
  },
  { immediate: true },
);

function close(): void {
  open.value = false;
  emit('done');
}

function leaveTo(target: 'openThread' | 'viewChanges', threadId: string): void {
  open.value = false;
  if (target === 'openThread') emit('openThread', threadId);
  else emit('viewChanges', threadId);
}
</script>

<template>
  <NoticeCard v-if="waiting" :title="t('projectWorktrees.merge.waiting')">
    {{ t('projectWorktrees.merge.waitingText', { files }) }}
    <template #action>
      <Button class="ps-small-button" variant="secondary" @click="open = true">{{ t('projectWorktrees.merge.showThreads') }}</Button>
    </template>
  </NoticeCard>
  <button v-else-if="ready > 0" type="button" class="ready" @click="open = true">
    <Icon class="branch" name="tower-merge" size="md" />
    <span class="text">{{ t('projectWorktrees.merge.ready', { n: ready, branch }, ready) }}</span>
    <Icon class="chevron" name="chevron-right" size="sm" />
  </button>
  <MergeDialog
    v-if="open"
    :project-id="projectId"
    @close="close"
    @open-thread="leaveTo('openThread', $event)"
    @view-changes="leaveTo('viewChanges', $event)"
  />
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.ready { display: flex; align-items: center; gap: 10px; width: 100%; height: 44px; margin-bottom: var(--space-2); padding: 0 var(--space-4); border: var(--p-hairline) solid var(--color-text-quaternary); border-radius: var(--radius-2xl); background: var(--color-composer-bg); box-shadow: var(--shadow-input); color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-base); text-align: left; cursor: pointer; }
.ready:hover { background: var(--color-well); }
.ready:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.branch { flex: none; color: var(--color-warning); }
.text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-medium); }
.chevron { flex: none; color: var(--color-text-muted); }
</style>
