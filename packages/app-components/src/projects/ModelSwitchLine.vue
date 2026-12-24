<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppThreadModelSwitch } from '@moonshot-ai/app-core/api';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import ActivityLine from '../chat/ActivityLine.vue';
import { useHistoryState } from '../chat/historyState';
import { roleModelName } from './roleModels';

const props = defineProps<{ item: AppThreadModelSwitch }>();

const { t } = useI18n();
const open = useHistoryState(`model-switch:${props.item.at}:${props.item.to}`, false);
const model = computed(() => roleModelName(props.item.to, modelsStore().models));
const note = computed(() =>
  t(`projects.activity.modelSwitchReason.${props.item.reason}`, { model: roleModelName(props.item.from, modelsStore().models) }));
</script>

<template>
  <ActivityLine kind="model" title="projects.activity.modelSwitched" :name="model" :note="note" :open="open" @toggle="open = !open">
    {{ t('projects.activity.modelSwitchBody', { model }) }}
  </ActivityLine>
</template>
