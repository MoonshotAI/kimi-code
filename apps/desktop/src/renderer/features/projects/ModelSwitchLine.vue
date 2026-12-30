<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppThreadModelSwitch } from '../../core/api';
import { modelsStore } from '../../client/stores';
import ActivityLine from '../chat/ActivityLine.vue';
import { roleModelName } from './roleModels';

const props = defineProps<{ item: AppThreadModelSwitch }>();

const { t } = useI18n();
const model = computed(() => roleModelName(props.item.to, modelsStore().models));
const previous = computed(() => roleModelName(props.item.from, modelsStore().models));
const note = computed(() => (props.item.reason === 'restored' ? '' : t(`projects.activity.modelSwitchReason.${props.item.reason}`, { model: previous.value })));
</script>

<template>
  <ActivityLine v-if="item.reason === 'restored'" kind="model" icon="tower-back-to-first-model" title="projects.activity.modelRestored" :name="model" />
  <ActivityLine v-else kind="model" icon="tower-next-model" title="projects.activity.modelSwitched" :name="model" :note="note" />
</template>
