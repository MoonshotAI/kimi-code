<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppThreadModelSwitch } from '@moonshot-ai/app-core/api';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import ActivityLine from '../chat/ActivityLine.vue';
import { useHistoryState } from '../chat/historyState';
import { roleModelName } from './roleModels';
import { clockTime } from './threadPresentation';

const props = defineProps<{ item: AppThreadModelSwitch }>();

const { t, locale } = useI18n();
const open = useHistoryState(`model-switch:${props.item.at}:${props.item.to}`, false);
const model = computed(() => roleModelName(props.item.to, modelsStore().models));
const previous = computed(() => roleModelName(props.item.from, modelsStore().models));
const note = computed(() => (props.item.reason === 'restored' ? '' : t(`projects.activity.modelSwitchReason.${props.item.reason}`, { model: previous.value })));
const back = computed(() => {
  const { resetsAt } = props.item;
  return resetsAt === undefined ? '' : t('projects.activity.modelSwitchBack', { model: previous.value, time: clockTime(locale.value, resetsAt) });
});
</script>

<template>
  <ActivityLine v-if="item.reason === 'restored'" kind="model" icon="tower-back-to-first-model" title="projects.activity.modelRestored" :name="model" />
  <ActivityLine v-else kind="model" icon="tower-next-model" title="projects.activity.modelSwitched" :name="model" :note="note" :open="open" @toggle="open = !open">
    {{ [back, t('projects.activity.modelSwitchBody')].filter(Boolean).join(locale.startsWith('zh') ? '' : ' ') }}
  </ActivityLine>
</template>
