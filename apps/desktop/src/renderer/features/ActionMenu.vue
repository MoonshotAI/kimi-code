<script setup lang="ts">
import { computed, ref } from 'vue';
import { useIsMobile } from '../client/composables';
import { Menu } from '../ui';
import BottomSheet from './dialogs/BottomSheet.vue';

/** The menu of a "…" button: it floats beside the button on a computer and comes up from below on a phone. */
defineOptions({ inheritAttrs: false });
defineProps<{ open: boolean; title: string; inDialog?: boolean }>();
const emit = defineEmits<{ close: [] }>();

const isMobile = useIsMobile();
const menu = ref<InstanceType<typeof Menu> | null>(null);
const sheet = ref<InstanceType<typeof BottomSheet> | null>(null);
defineExpose({ el: computed(() => (isMobile.value ? sheet.value?.panelEl : menu.value?.el)) });
</script>

<template>
  <Teleport to="body">
    <BottomSheet
      v-if="isMobile"
      ref="sheet"
      :class="{ 'action-sheet-in-dialog': inDialog }"
      :model-value="open"
      :title="title"
      :min-height="0"
      :restore-focus-on-close="false"
      @click.stop
      @close="emit('close')"
    >
      <div class="action-sheet" role="menu" :aria-label="title"><slot /></div>
    </BottomSheet>
    <Transition v-else name="ui-menu-pop">
      <Menu v-if="open" ref="menu" v-bind="$attrs"><slot /></Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.action-sheet-in-dialog { z-index: var(--z-modal-dropdown); }
.action-sheet {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3);
}
.action-sheet :deep(.ui-menu-item) {
  gap: var(--space-3);
  min-height: 50px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-lg);
  font-size: var(--text-base);
}
.action-sheet :deep(.ui-menu-item:active) { background: var(--color-hover); }
.action-sheet :deep(.anchored-menu-label) { display: none; }
.action-sheet :deep(.ui-menu-sep) { margin: var(--space-1) var(--space-3); }
</style>
