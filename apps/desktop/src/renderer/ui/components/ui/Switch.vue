<script setup lang="ts">
import { ref } from 'vue';

withDefaults(
  defineProps<{
    modelValue: boolean;
    disabled?: boolean;
    label?: string;
    size?: 'sm' | 'md';
    decorative?: boolean;
  }>(),
  { size: 'sm' },
);

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

const pointerHover = ref(false);

function onPointerEnter(event: PointerEvent): void {
  if (event.pointerType === 'touch') return;
  pointerHover.value = true;
}

function onPointerLeave(): void {
  pointerHover.value = false;
}
</script>

<template>
  <span
    v-if="decorative"
    class="ui-switch"
    :class="[`ui-switch--${size}`, { 'is-on': modelValue, 'is-disabled': disabled }]"
    aria-hidden="true"
  >
    <span class="ui-switch__thumb" />
  </span>
  <button
    v-else
    class="ui-switch"
    :class="[`ui-switch--${size}`, { 'is-on': modelValue, 'is-disabled': disabled, 'is-hover': pointerHover }]"
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :disabled="disabled"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @pointercancel="onPointerLeave"
    @click="emit('update:modelValue', !modelValue)"
  >
    <span class="ui-switch__thumb" />
  </button>
</template>

<style scoped>
.ui-switch {
  --ui-switch-thumb: 14px;
  --ui-switch-hover-thumb: 12px;
  --ui-switch-inset: 2px;
  position: relative;
  display: inline-block;
  width: 32px;
  height: 18px;
  flex: none;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
  transition: background var(--duration-slow) var(--ease-in-out);
}
.ui-switch--md {
  --ui-switch-thumb: 20px;
  --ui-switch-hover-thumb: 16px;
  width: 44px;
  height: 24px;
}
button.ui-switch { cursor: pointer; }
.ui-switch.is-on { background: var(--color-accent); }
.ui-switch.is-disabled { opacity: 0.4; }
button.ui-switch:disabled { cursor: not-allowed; }
button.ui-switch:focus-visible { outline: none; box-shadow: var(--p-focus-ring-switch); }
.ui-switch__thumb {
  position: absolute;
  top: 50%;
  left: var(--ui-switch-inset);
  width: var(--ui-switch-thumb);
  height: var(--ui-switch-thumb);
  border-radius: var(--radius-full);
  background: var(--color-text-on-accent);
  box-shadow: var(--shadow-xs);
  transform: translateY(-50%);
  transition: left var(--duration-slow) var(--ease-in-out),
    width var(--duration-slow) var(--ease-in-out),
    height var(--duration-slow) var(--ease-in-out);
}
.ui-switch.is-on .ui-switch__thumb {
  left: calc(100% - var(--ui-switch-thumb) - var(--ui-switch-inset));
}
button.ui-switch.is-hover:not(:disabled) .ui-switch__thumb {
  width: var(--ui-switch-hover-thumb);
  height: var(--ui-switch-hover-thumb);
}
button.ui-switch.is-on.is-hover:not(:disabled) .ui-switch__thumb {
  left: calc(100% - var(--ui-switch-hover-thumb) - var(--ui-switch-inset));
}
.ui-switch.is-on.is-disabled {
  opacity: 1;
  background: color-mix(in srgb, var(--color-accent) 40%, transparent);
}
.ui-switch.is-on.is-disabled .ui-switch__thumb {
  background: var(--color-switch-thumb-disabled);
}
@media (prefers-reduced-motion: reduce) {
  .ui-switch,
  .ui-switch__thumb {
    transition: none;
  }
}
</style>
