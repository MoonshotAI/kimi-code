<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '../../ui';
import type { AppProjectWorktree } from '../../core/api';
import { RevealInFolderKey } from '../../client/contracts';
import { projectWorktreesStore } from '../../client/stores';
import { pathText, revealLabelKey } from './settings/format';
import { worktreeTitle } from './settings/worktreeView';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string; worktree: AppProjectWorktree }>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const store = projectWorktreesStore();
const reveal = inject(RevealInFolderKey, undefined);
const working = ref(false);
const problem = ref('');
const forgotten = ref<{ path?: string } | null>(null);
const path = computed(() => forgotten.value?.path);
const reason = computed(() => (props.worktree.attention === 'moved' ? 'moved' : 'broken'));

async function forget(): Promise<void> {
  if (working.value) return;
  working.value = true;
  problem.value = '';
  let detail = '';
  try {
    const [result] = await projectWorktreeActions().forget(props.projectId, [props.worktree.id]);
    if (result?.forgotten === true) {
      forgotten.value = result.path === undefined ? {} : { path: result.path };
      return;
    }
    detail = result?.error ?? '';
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  } finally {
    working.value = false;
  }
  problem.value = t('projectWorktrees.forget.failed', { detail });
  await projectWorktreeActions().load(props.projectId).catch(() => undefined);
}
</script>

<template>
  <Dialog
    :open="true"
    :title="t('projectWorktrees.forget.title')"
    size="md"
    :close-on-esc="!working"
    :close-on-overlay="!working"
    initial-focus="[data-action='cancel']"
    @close="emit('close')"
  >
    <template #head>
      <div class="titles">
        <div class="title">{{ t('projectWorktrees.forget.title') }}</div>
        <div class="subtitle">{{ worktreeTitle(worktree, t) }}</div>
      </div>
    </template>
    <template v-if="forgotten">
      <p class="ps-para" role="status">{{ t(path ? 'projectWorktrees.forget.done' : 'projectWorktrees.forget.doneNoPath') }}</p>
      <div v-if="path" class="ps-group ps-gap path"><code class="ps-code">{{ pathText(path) }}</code></div>
    </template>
    <template v-else>
      <p class="ps-para">{{ t(`projectWorktrees.forget.${reason}`) }}</p>
      <p class="ps-para">{{ t('projectWorktrees.forget.stays') }}</p>
      <p v-if="problem" class="ps-error problem" role="alert">{{ problem }}</p>
    </template>
    <template #foot>
      <template v-if="forgotten">
        <Button v-if="path && reveal" variant="secondary" data-action="reveal" @click="reveal(path)">{{ t(revealLabelKey()) }}</Button>
        <Button data-action="done" @click="emit('close')">{{ t('projectWorktrees.done') }}</Button>
      </template>
      <template v-else>
        <Button variant="secondary" data-action="cancel" :disabled="working" @click="emit('close')">{{ t('projectWorktrees.cancel') }}</Button>
        <Button data-action="forget" :loading="working" @click="forget">{{ t('projectWorktrees.forget.button') }}</Button>
      </template>
    </template>
  </Dialog>
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.titles { flex: 1; min-width: 0; }
.title { font-size: var(--text-lg); font-weight: var(--weight-medium); line-height: var(--leading-tight); }
.subtitle { margin-top: var(--space-1); font-size: var(--text-sm); line-height: 20px; color: var(--color-text-muted); }
.path { padding: var(--space-3) var(--space-4); user-select: text; }
.problem { margin-top: var(--space-3); }
</style>
