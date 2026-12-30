<script setup lang="ts">
import Icon from './Icon.vue';

withDefaults(
  defineProps<{
    modelValue: boolean;
    disabled?: boolean;
    indeterminate?: boolean;
    label?: string;
    decorative?: boolean;
    size?: 'sm' | 'md';
  }>(),
  { size: 'sm' },
);

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  change: [value: boolean];
}>();

function onChange(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  emit('update:modelValue', checked);
  emit('change', checked);
}
</script>

<template>
  <span
    v-if="decorative"
    class="ui-check ui-check--decorative"
    :class="[`ui-check--${size}`, { 'is-on': modelValue || indeterminate, 'is-disabled': disabled }]"
    aria-hidden="true"
  >
    <span class="ui-check__box">
      <Icon :name="indeterminate ? 'minus' : 'check'" size="md" />
    </span>
  </span>
  <label
    v-else
    class="ui-check"
    :class="[`ui-check--${size}`, { 'is-on': modelValue || indeterminate, 'is-disabled': disabled }]"
  >
    <input
      class="ui-check__input"
      type="checkbox"
      :checked="modelValue"
      :indeterminate="indeterminate"
      :aria-checked="indeterminate ? 'mixed' : undefined"
      :aria-label="label"
      :disabled="disabled"
      @change="onChange"
    />
    <span class="ui-check__box" aria-hidden="true">
      <Icon :name="indeterminate ? 'minus' : 'check'" size="md" />
    </span>
    <span v-if="$slots.default" class="ui-check__label"><slot /></span>
  </label>
</template>

<style scoped>
.ui-check { display: inline-flex; align-items: center; gap: var(--space-2); cursor: pointer; user-select: none; -webkit-user-select: none; }
.ui-check--decorative { pointer-events: none; }
.ui-check.is-disabled { opacity: 0.5; cursor: not-allowed; }
.ui-check__input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.ui-check__box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  margin: 2px;
  flex: none;
  box-sizing: border-box;
  border: 1px solid var(--color-fill-4);
  border-radius: 3px;
  background: var(--ui-check-background, transparent);
  color: var(--color-text-on-accent);
  transition: background var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out);
}
.ui-check--md .ui-check__box { width: 16px; height: 16px; border-radius: 4px; }
.ui-check.is-on .ui-check__box { background: var(--ui-check-background, var(--color-accent)); border-color: var(--color-accent); }
.ui-check__input:focus,
.ui-check__input:focus-visible { outline: none; }
.ui-check__input:focus-visible + .ui-check__box { box-shadow: var(--p-focus-ring); }
.ui-check__box svg { width: 10px; height: 10px; visibility: hidden; }
.ui-check--md .ui-check__box svg { width: 12px; height: 12px; }
.ui-check.is-on .ui-check__box svg { visibility: visible; }
.ui-check__label { font-family: var(--font-ui); font-size: var(--text-base); color: var(--color-text); }
</style>
