<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import ThreadNotice from './ThreadNotice.vue';
import { useThreadActions } from './useThreadActions';

const props = defineProps<{ sessionId: string }>();
const emit = defineEmits<{ freeUpSpace: [] }>();

const { t } = useI18n();
const actions = useThreadActions(() => props.sessionId);
const busy = ref(false);
const threads = computed(() => projectsStore().threadsFor(props.sessionId));
const interrupted = computed(() => threads.value.filter((thread) => thread.status === 'interrupted').length);
const waitingForDisk = computed(() => threads.value.filter((thread) => thread.waitReason?.kind === 'disk').length);

async function continueAll(): Promise<void> {
  busy.value = true;
  await actions.continueAll();
  busy.value = false;
}
</script>

<template>
  <ThreadNotice
    v-if="interrupted > 0"
    :title="t('projects.notice.interruptedTitle', { n: interrupted }, interrupted)"
    :text="t('projects.notice.interruptedBody', interrupted)"
    :action="t('projects.thread.continueAll')"
    :busy="busy"
    @act="continueAll"
  />
  <ThreadNotice
    v-if="waitingForDisk > 0"
    :title="t('projects.notice.diskTitle')"
    :text="t('projects.notice.diskBody', { n: waitingForDisk }, waitingForDisk)"
    :action="t('projects.notice.freeUpSpace')"
    @act="emit('freeUpSpace')"
  />
</template>
