<script setup lang="ts">
import { ref } from 'vue';
import Input from './Input.vue';

withDefaults(defineProps<{
  modelValue: string;
  placeholder?: string;
  ariaLabel?: string;
  clearLabel?: string;
  disabled?: boolean;
}>(), {
  disabled: false,
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
  keydown: [event: KeyboardEvent];
  clear: [];
}>();

const inputRef = ref<InstanceType<typeof Input>>();

function focus(): void {
  inputRef.value?.focus();
}

defineExpose({
  focus,
  get el() {
    return inputRef.value?.el;
  },
});
</script>

<template>
  <Input
    ref="inputRef"
    class="ui-search-field"
    variant="filled"
    size="sm"
    type="search"
    prefix-icon="search"
    clearable
    autocomplete="off"
    spellcheck="false"
    :model-value="modelValue"
    :placeholder="placeholder"
    :aria-label="ariaLabel ?? placeholder"
    :clear-label="clearLabel"
    :disabled="disabled"
    @update:model-value="emit('update:modelValue', String($event))"
    @focus="emit('focus', $event)"
    @blur="emit('blur', $event)"
    @keydown="emit('keydown', $event)"
    @clear="emit('clear')"
  />
</template>

<style scoped>
.ui-search-field {
  flex: 1 1 160px;
  width: auto;
}
</style>
