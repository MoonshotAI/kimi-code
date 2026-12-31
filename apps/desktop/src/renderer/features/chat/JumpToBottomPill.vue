<script setup lang="ts">
import { useI18n } from 'vue-i18n';

defineProps<{ show: boolean; label?: string; ariaLabel?: string }>();
const emit = defineEmits<{ click: [] }>();
const { t } = useI18n();
</script>

<template>
  <Transition name="jump-pill">
    <button v-if="show" class="jump-pill" type="button" :aria-label="ariaLabel" @click="emit('click')">
      <svg
        class="jump-pill-icon"
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m7 7l5 5l5-5M7 13l5 5l5-5" />
      </svg>
      <span>{{ label ?? t('conversation.backToBottom') }}</span>
    </button>
  </Transition>
</template>

<style scoped>
.jump-pill {
  position: absolute;
  left: 50%;
  bottom: var(--space-3);
  transform: translateX(-50%);
  z-index: var(--z-sticky);
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  height: var(--space-8);
  padding: 0 var(--space-3);
  border: var(--p-hairline) solid var(--color-composer-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-md);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition:
    border-color var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.jump-pill-icon {
  width: 15px;
  height: 15px;
  flex: none;
  transform: translateY(-1.25px);
}
.jump-pill:hover {
  border-color: var(--color-composer-focus-line);
  color: var(--color-text-strong);
}
.jump-pill:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring), var(--shadow-md);
}
.jump-pill-enter-active,
.jump-pill-leave-active {
  transition: opacity var(--duration-base) var(--ease-out), transform var(--duration-base) var(--ease-out);
}
.jump-pill-enter-from,
.jump-pill-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px);
}
</style>
