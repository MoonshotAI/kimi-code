<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '@moonshot-ai/app-ui';
import type { AppProjectWorktree } from '@moonshot-ai/app-core/api';
import WorktreeOutput from '../../worktree/WorktreeOutput.vue';
import { worktreeTitle } from './worktreeView';

const props = defineProps<{ worktree: AppProjectWorktree }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();

const kind = computed(() => (props.worktree.cleanup?.status === 'failed' ? 'cleanup' : 'setup'));
const run = computed(() => props.worktree[kind.value]);
const description = computed(() => {
  const code = run.value?.exitCode;
  const title = worktreeTitle(props.worktree, t);
  return code === undefined ? title : `${title} · ${t('projectWorktrees.log.exit', { code })}`;
});
</script>

<template>
  <Dialog :open="true" :title="t(`projectWorktrees.log.${kind}`)" :description="description" size="lg" @close="emit('close')">
    <WorktreeOutput :text="run?.outputTail || t('projectWorktrees.log.empty')" />
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('projectWorktrees.close') }}</Button>
    </template>
  </Dialog>
</template>
