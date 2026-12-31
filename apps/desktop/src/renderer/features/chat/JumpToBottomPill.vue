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
  padding: var(--space-1-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-menu-bg-frost);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  box-shadow: var(--shadow-menu);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 1.5;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}
.jump-pill-icon {
  width: 15px;
  height: 15px;
  flex: none;
  transform: translateY(-1.25px);
}
.jump-pill:hover {
  background: color-mix(in srgb, var(--color-bg) 82%, transparent);
}
.jump-pill:focus-visible {
  outline: 1.5px solid var(--color-text-faint);
  outline-offset: 1px;
}
.jump-pill-enter-active,
.jump-pill-leave-active {
  transition:
    opacity 180ms var(--ease-out),
    transform 180ms var(--ease-out),
    scale 180ms var(--ease-out);
}
.jump-pill-leave-active {
  transition:
    opacity var(--duration-fast) ease-in,
    transform var(--duration-fast) ease-in;
}
.jump-pill-enter-from,
.jump-pill-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}
.jump-pill-enter-from {
  scale: 0.97;
}
@media (prefers-reduced-motion: reduce) {
  .jump-pill {
    transition: none;
  }
  .jump-pill-enter-active,
  .jump-pill-leave-active {
    transition: opacity var(--duration-fast) ease-out;
  }
  .jump-pill-enter-from,
  .jump-pill-leave-to {
    transform: translateX(-50%);
    scale: 1;
  }
}
</style>
