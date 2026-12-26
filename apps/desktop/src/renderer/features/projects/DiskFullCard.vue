<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '../../ui';
import { projectWorktreesStore } from '../../client/stores';
import FreeSpaceDialog from './FreeSpaceDialog.vue';
import NoticeCard from './settings/NoticeCard.vue';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ done: [] }>();

const { t } = useI18n();
const store = projectWorktreesStore();
const open = ref(false);
const inventory = computed(() => store.inventoryById[props.projectId]);
const waiting = computed(() => inventory.value?.waitingThreads ?? 0);

onMounted(() => void projectWorktreeActions().load(props.projectId).catch(() => undefined));

function close(): void {
  open.value = false;
  emit('done');
}
</script>

<template>
  <NoticeCard v-if="waiting > 0" :title="t('projectWorktrees.diskFull.title')">
    {{ t('projectWorktrees.diskFull.text', { n: waiting }, waiting) }}
    <template #action>
      <Button class="ps-small-button" icon="tower-free-up-space" :disabled="!inventory?.capabilities.includes('space')" @click="open = true">
        {{ t('projectWorktrees.freeSpace.title') }}
      </Button>
    </template>
  </NoticeCard>
  <FreeSpaceDialog v-if="open" :project-id="projectId" @close="close" />
</template>

<style scoped src="./settings/settings.css"></style>
