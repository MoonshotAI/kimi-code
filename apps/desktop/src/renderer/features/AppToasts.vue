<script setup lang="ts">
import { computed } from 'vue';
import { Toast } from '../ui';
import { toastTransitionName, useAppToastGroups, type AppToastGroup } from './useAppToastGroups';

const props = defineProps<{
  groups?: AppToastGroup[];
  dockStyle?: Record<string, string>;
}>();

const internal = props.groups === undefined ? useAppToastGroups() : null;
const resolvedGroups = computed(() => props.groups ?? internal?.groups.value ?? []);
const resolvedDockStyle = computed(() => props.dockStyle ?? internal?.dockStyle.value);
</script>

<template>
  <template v-for="group in resolvedGroups" :key="group.position">
    <div
      v-if="group.items.length > 0"
      class="app-toasts"
      :data-position="group.position"
      :style="resolvedDockStyle"
      aria-live="polite"
    >
      <TransitionGroup
        :name="toastTransitionName(group.position)"
        tag="div"
        class="app-toasts__list"
      >
        <Toast v-for="item in group.items" :key="item.key" v-bind="item.options" @close="item.close()">
          <template v-if="item.options.body" #default>
            <component :is="item.options.body" />
          </template>
        </Toast>
      </TransitionGroup>
    </div>
  </template>
</template>

<style scoped>
.app-toasts {
  position: fixed;
  z-index: var(--z-toast);
  max-height: 56vh;
  overflow-y: auto;
  padding: 4px;
}
.app-toasts__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.app-toasts[data-position="top-center"] { top: calc(48px + var(--space-2)); }
.app-toasts[data-position="top-right"] { top: calc(48px + var(--space-2)); right: 16px; }
.app-toasts[data-position="bottom-center"] { bottom: 24px; }
.app-toasts[data-position="bottom-right"] {
  bottom: clamp(84px, calc(var(--dock-h, 76px) + 8px), 44vh);
  right: 16px;
  width: min(440px, calc(100vw - 32px));
}
.app-toasts[data-position="top-center"],
.app-toasts[data-position="bottom-center"] {
  left: 0;
  right: 0;
  pointer-events: none;
}
.app-toasts[data-position="top-center"] .app-toasts__list,
.app-toasts[data-position="bottom-center"] .app-toasts__list { align-items: center; }
.app-toasts[data-position="top-right"] .app-toasts__list { align-items: flex-end; }
.app-toasts[data-position="bottom-right"] :deep(.ui-toast) { width: 100%; }
.app-toasts :deep(.ui-toast),
.app-toasts :deep(.ui-toast-bar) { pointer-events: auto; }

@media (max-width: 640px) {
  .app-toasts { max-height: 50vh; }
  .app-toasts[data-position="bottom-center"],
  .app-toasts[data-position="bottom-right"] { bottom: calc(var(--dock-h, 76px) + 8px); }
  .app-toasts[data-position="bottom-right"] {
    left: 12px;
    right: 12px;
    width: auto;
  }
}
</style>
