<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Select } from '@moonshot-ai/app-ui';
import { effortLabel, levelDeclaredBy, segmentsFor } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import { modelName } from './format';

const props = defineProps<{ who: string; model?: string; effort?: string }>();
const emit = defineEmits<{ change: [choice: { model: string | null; effort: string | null }] }>();

const { t } = useI18n();
const models = computed(() => modelsStore().models);
const found = computed(() => models.value.find((item) => item.id === props.model || item.model === props.model));

const modelOptions = computed(() => [
  { value: '', label: t('projectSettings.models.default') },
  ...models.value.map((item) => ({ value: item.id, label: modelName(item) })),
  ...(props.model && found.value === undefined ? [{ value: props.model, label: props.model }] : []),
]);

function label(effort: string): string {
  return effort === 'off' || effort === 'on' ? t(`projectSettings.models.${effort}`) : effortLabel(effort);
}

const effortOptions = computed(() => {
  const levels = [...segmentsFor(found.value)];
  if (props.effort && !levels.includes(props.effort)) levels.push(props.effort);
  return [
    { value: '', label: t('projectSettings.models.default') },
    ...levels.map((level) => ({ value: level, label: label(level) })),
  ];
});

function pickModel(id: string): void {
  const next = models.value.find((item) => item.id === id);
  const keep = props.effort !== undefined && levelDeclaredBy(next, props.effort);
  emit('change', { model: id || null, effort: keep ? props.effort! : null });
}
</script>

<template>
  <span class="model">
    <Select
      size="sm"
      :model-value="found?.id ?? model ?? ''"
      :options="modelOptions"
      :aria-label="t('projectSettings.models.model', { who })"
      @update:model-value="pickModel"
    />
  </span>
  <span class="effort">
    <Select
      size="sm"
      :model-value="effort ?? ''"
      :options="effortOptions"
      :aria-label="t('projectSettings.models.effort', { who })"
      @update:model-value="emit('change', { model: model ?? null, effort: $event || null })"
    />
  </span>
</template>

<style scoped>
.model { width: 168px; }
.effort { width: 104px; }
</style>
