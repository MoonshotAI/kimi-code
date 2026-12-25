<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { projectsStore } from '../../client/stores';
import ThreadNotice from './ThreadNotice.vue';
import { retryableWait } from './threadPresentation';
import { useCoordinatedProject } from './useSessionProject';
import { useThreadActions } from './useThreadActions';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{ sessionId: string }>();
const emit = defineEmits<{ freeUpSpace: [] }>();

const { t, locale } = useI18n();
const actions = useThreadActions(() => props.sessionId);
const busy = ref(false);
const retrying = ref(false);
const project = useCoordinatedProject(() => props.sessionId);
const wait = computed(() => retryableWait(t, locale.value, project.value?.waitReason));
const threads = computed(() => projectsStore().threadsFor(props.sessionId));
const interrupted = computed(() => threads.value.filter((thread) => thread.status === 'interrupted').length);
const waitingForDisk = computed(() => threads.value.filter((thread) => thread.waitReason?.kind === 'disk').length);

async function retryCoordinator(): Promise<void> {
  const id = project.value?.id;
  if (id === undefined) return;
  retrying.value = true;
  await actions.run('retryCoordinator', () => projectActions().retryCoordinator(id));
  retrying.value = false;
}

async function continueAll(): Promise<void> {
  busy.value = true;
  await actions.continueAll();
  busy.value = false;
}
</script>

<template>
  <ThreadNotice v-if="wait" quiet :icon="wait.icon" :title="wait.title" :text="wait.text" :action="wait.action" action-icon="tower-retry-thread" :busy="retrying" @act="retryCoordinator" />
  <ThreadNotice
    v-if="interrupted > 0"
    :title="t('projects.notice.interruptedTitle', { n: interrupted }, interrupted)"
    :text="t('projects.notice.interruptedBody', interrupted)"
    :action="t('projects.thread.continueAll')"
    action-icon="tower-continue-thread"
    :busy="busy"
    @act="continueAll"
  />
  <ThreadNotice
    v-if="waitingForDisk > 0"
    :title="t('projects.notice.diskTitle')"
    :text="t('projects.notice.diskBody', { n: waitingForDisk }, waitingForDisk)"
    :action="t('projects.notice.freeUpSpace')"
    action-icon="tower-free-up-space"
    @act="emit('freeUpSpace')"
  />
</template>
