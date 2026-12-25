<script setup lang="ts">
import { ref } from 'vue';
import Icon from './Icon.vue';
import SearchClearButton from './SearchClearButton.vue';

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

const input = ref<HTMLInputElement>();

function onInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLInputElement).value);
}

function clear(): void {
  emit('update:modelValue', '');
  input.value?.focus();
  emit('clear');
}

function focus(): void {
  input.value?.focus();
}

defineExpose({ focus, el: input });
</script>

<template>
  <label class="ui-search-field" :class="{ 'has-value': modelValue.length > 0, 'is-disabled': disabled }">
    <Icon class="ui-search-field__icon" name="search" size="md" />
    <input
      ref="input"
      class="ui-search-field__input"
      type="search"
      autocomplete="off"
      spellcheck="false"
      :value="modelValue"
      :placeholder="placeholder"
      :aria-label="ariaLabel ?? placeholder"
      :disabled="disabled"
      @input="onInput"
      @focus="emit('focus', $event)"
      @blur="emit('blur', $event)"
      @keydown="emit('keydown', $event)"
    />
    <SearchClearButton
      v-if="modelValue.length > 0 && !disabled"
      :label="clearLabel"
      @click="clear"
    />
  </label>
</template>

<style scoped>
.ui-search-field {
  display: flex;
  flex: 1 1 160px;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  height: var(--space-8);
  padding: 0 10px;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--color-hover);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  transition: border-color var(--duration-fast) var(--ease-out);
}
.ui-search-field:focus-within { border-color: var(--color-accent); }
.ui-search-field.has-value { padding-right: 3px; }
.ui-search-field.is-disabled { opacity: 0.5; cursor: not-allowed; }
.ui-search-field__icon { flex: none; color: var(--color-text-faint); }
.ui-search-field__input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  color: var(--color-text);
}
.ui-search-field__input::placeholder { color: var(--color-text-faint); }
.ui-search-field__input:disabled { cursor: not-allowed; }
.ui-search-field__input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
</style>
