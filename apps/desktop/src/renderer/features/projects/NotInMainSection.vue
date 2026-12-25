<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread } from '../../core/api';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';
import { projectWorktreesStore } from '../../client/stores';
import { Button, Icon, IconButton } from '../../ui';
import DetailsSection from './DetailsSection.vue';
import { notInMain, notInMainState, openPullRequest } from './notInMain';
import RoleIcon from './RoleIcon.vue';
import { threadRole } from './threadPresentation';

const props = defineProps<{
  projectId: string;
  threads: readonly AppProjectThread[];
  roles: readonly AppProjectRole[];
  folded?: boolean;
  askBlocked?: boolean;
}>();
const emit = defineEmits<{
  toggle: [];
  openThread: [threadId: string];
  showChanges: [threadId: string];
  openPr: [url: string];
  ask: [title: string];
}>();

const { t } = useI18n();
const preview = computed(() => projectWorktreesStore().mergePreviewById[props.projectId]);
const branch = computed(() => preview.value?.targetBranch || 'main');
const rows = computed(() =>
  notInMain(preview.value?.items ?? []).map((item) => {
    const thread = props.threads.find((one) => one.id === item.threadId);
    const state = notInMainState(item);
    const pullRequest = openPullRequest(item);
    return {
      id: item.threadId,
      title: thread?.title ?? item.title,
      role: thread && threadRole(thread, props.roles),
      state,
      text: t(`projectWorktrees.notInMain.${state}`, { n: pullRequest?.number ?? '' }),
      pullRequest,
    };
  }));

// A sub-session that starts or ends a turn changes its row without a change to its folder.
watch(
  () => [props.projectId, ...props.threads.map((thread) => `${thread.id} ${thread.status}`)].join('\n'),
  () => void projectWorktreeActions().loadMergePreview(props.projectId).catch(() => undefined),
  { immediate: true },
);
</script>

<template>
  <DetailsSection
    v-if="rows.length > 0"
    :title="t('projectWorktrees.notInMain.title', { branch })"
    :about="t('projectDetails.about.notInMain', { branch })"
    :count="rows.length"
    :folded="folded"
    @toggle="emit('toggle')"
  >
    <div v-for="row in rows" :key="row.id" class="nim-row" :data-thread="row.id">
      <RoleIcon :icon="row.role?.icon" :color="row.role?.color" />
      <button type="button" class="nim-main" :data-hint="`${row.title}\n${row.text}`" @click="emit('openThread', row.id)">
        <span class="nim-title">{{ row.title }}</span>
        <span class="nim-state">{{ row.text }}</span>
      </button>
      <IconButton
        class="nim-changes"
        size="sm"
        :label="t('projectWorktrees.notInMain.showChangesOf', { title: row.title })"
        :tooltip="t('projectWorktrees.notInMain.showChanges')"
        @click="emit('showChanges', row.id)"
      >
        <Icon name="file-diff" size="sm" />
      </IconButton>
      <Button
        v-if="row.state !== 'solving' && row.pullRequest"
        class="nim-act"
        size="xs"
        variant="outline"
        :aria-label="t('projectWorktrees.notInMain.openPrNumber', { n: row.pullRequest.number })"
        @click="emit('openPr', row.pullRequest.url)"
      >{{ t('projectWorktrees.notInMain.openPr') }}</Button>
      <Button
        v-else-if="row.state === 'branch' || row.state === 'inTheWay'"
        class="nim-act"
        size="xs"
        variant="outline"
        :disabled="askBlocked"
        :aria-label="t('projectWorktrees.notInMain.askAgainAbout', { title: row.title })"
        @click="emit('ask', row.title)"
      >{{ t('projectWorktrees.notInMain.askAgain') }}</Button>
    </div>
  </DetailsSection>
</template>

<style scoped>
.nim-row { display: flex; align-items: center; gap: 8px; min-height: 48px; }
.nim-row + .nim-row { border-top: var(--p-hairline) solid var(--color-line); }
.nim-main {
  flex: 1;
  min-width: 0;
  padding: 6px 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}
.nim-main:hover .nim-title { text-decoration: underline; }
.nim-main:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; }
.nim-title, .nim-state { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nim-state { color: var(--color-text-muted); font-size: var(--text-xs); }
.nim-changes, .nim-act { flex: none; }
.nim-changes :deep(svg) { width: 14px; height: 14px; }
@media (pointer: coarse), (max-width: 640px) {
  .nim-row { min-height: 56px; }
  .nim-main { min-height: 44px; }
  .nim-changes { width: 40px; height: 44px; }
  .nim-act { height: 44px; }
}
</style>
