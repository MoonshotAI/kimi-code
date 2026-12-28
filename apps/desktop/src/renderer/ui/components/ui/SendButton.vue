<script setup lang="ts">
import Icon from './Icon.vue';
import Spinner from './Spinner.vue';

defineProps<{
  label: string;
  disabled?: boolean;
  busy?: boolean;
}>();
</script>

<template>
  <button
    type="button"
    class="ui-send-button"
    :class="{ 'is-busy': busy }"
    :aria-label="label"
    :disabled="disabled"
  >
    <Spinner v-if="busy" size="sm" />
    <Icon v-else name="send" size="sm" />
  </button>
</template>

<style scoped>
.ui-send-button {
  width: var(--composer-send-size, var(--space-8));
  height: var(--composer-send-size, var(--space-8));
  border-radius: var(--radius-full);
  background: var(--color-send-bg);
  color: var(--color-send-icon);
  border: none;
  box-shadow: var(--shadow-send);
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-slow) var(--ease-out), transform var(--duration-fast) var(--ease-out), box-shadow var(--duration-slow) var(--ease-out);
  position: relative;
}

.ui-send-button:hover:not(:disabled) {
  background: var(--color-send-bg-hover);
  box-shadow: var(--shadow-send-hover);
}

.ui-send-button:active {
  transform: scale(0.92);
}

.ui-send-button:disabled {
  cursor: not-allowed;
  background: var(--color-send-bg-disabled);
  color: var(--color-send-icon-disabled);
  opacity: var(--opacity-send-disabled);
}

.ui-send-button:disabled:active {
  transform: none;
}

.ui-send-button.is-busy:disabled {
  background: var(--color-send-bg);
  color: var(--color-send-icon);
}
.ui-send-button.is-busy :deep(.ui-spinner) {
  color: var(--color-send-icon);
}

.ui-send-button.is-busy :deep(.ui-spinner__track) {
  stroke: color-mix(in srgb, var(--color-send-icon) 32%, transparent);
}

.ui-send-button :deep(svg:not(.ui-spinner__svg)) {
  flex: none;
  width: var(--composer-send-icon-size);
  height: var(--composer-send-icon-size);
}
</style>
