<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole } from '@moonshot-ai/app-core/api';
import { effortLabel } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import RoleIcon from './RoleIcon.vue';

const props = defineProps<{ role: AppProjectRole }>();
const emit = defineEmits<{ edit: []; prompt: []; delete: [] }>();

const { t } = useI18n();
const menuOpen = ref(false);

const model = computed(() => {
  const id = props.role.model;
  if (!id) return t('projectDetails.roles.defaultModel');
  const found = modelsStore().models.find((m) => m.id === id || m.model === id);
  return found?.displayName || found?.model || id;
});
const meta = computed(() => [model.value, effortLabel(props.role.thinking ?? '')].filter(Boolean).join(' · '));

const items = computed<MoreMenuItem[]>(() => [
  { id: 'edit', icon: 'pencil', label: t('projectDetails.roles.edit') },
  { id: 'prompt', icon: 'message', label: t('projectDetails.roles.changeWithPrompt') },
  { id: 'delete', icon: 'trash', label: t('projectDetails.roles.delete'), danger: true, separated: true },
]);

function onSelect(id: string): void {
  if (id === 'edit') emit('edit');
  else if (id === 'prompt') emit('prompt');
  else emit('delete');
}
</script>

<template>
  <div class="dt-row" :class="{ 'is-active': menuOpen }" :title="role.name">
    <RoleIcon :icon="role.icon" :color="role.color" />
    <button type="button" class="dt-main" :aria-label="`${role.name}, ${meta}`" @click="emit('edit')">
      <span class="dt-name">{{ role.name }}</span>
    </button>
    <span class="dt-meta">{{ meta }}</span>
    <span class="dt-acts">
      <MoreMenu
        class="dt-icon"
        wide
        :items="items"
        :label="t('projectDetails.more')"
        @select="onSelect"
        @toggle="menuOpen = $event"
      />
    </span>
  </div>
</template>

<style scoped src="./details-common.css"></style>
