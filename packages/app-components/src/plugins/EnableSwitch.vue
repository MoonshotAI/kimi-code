<script setup lang="ts">
import { Switch, Tooltip } from '@moonshot-ai/app-ui';

withDefaults(defineProps<{
  modelValue: boolean;
  disabled?: boolean;
  label: string;
  tooltip?: string;
}>(), {
  disabled: false,
  tooltip: undefined,
});

const emit = defineEmits<{ 'update:modelValue': [enabled: boolean] }>();
</script>

<template>
  <Tooltip v-if="tooltip" :text="tooltip" placement="bottom" arrow>
    <Switch
      :model-value="modelValue"
      :disabled="disabled"
      :label="label"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </Tooltip>
  <Switch
    v-else
    :model-value="modelValue"
    :disabled="disabled"
    :label="label"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>
