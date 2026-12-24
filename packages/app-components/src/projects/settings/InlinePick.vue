<script setup lang="ts">
import { ref } from 'vue';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../../composables/useAnchoredMenu';

defineProps<{ modelValue: number; options: { value: number; label: string }[]; label: string; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: number] }>();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, close, restoreFocus, onMenuKeydown } = useAnchoredMenu(menuRef);

function pick(value: number): void {
  close();
  restoreFocus();
  emit('update:modelValue', value);
}
</script>

<template>
  <button
    type="button"
    class="pick"
    :aria-label="`${label}: ${options.find((option) => option.value === modelValue)?.label ?? modelValue}`"
    aria-haspopup="menu"
    :aria-expanded="open"
    :disabled="disabled"
    @click="toggleMenu"
  >
    {{ options.find((option) => option.value === modelValue)?.label ?? modelValue }}
    <Icon name="chevron-down" size="sm" />
  </button>
  <Teleport to="body">
    <Menu
      v-if="open"
      ref="menuRef"
      class="ui-menu-floating project-inline-pick"
      :aria-label="label"
      :style="menuStyle"
      @keydown="onMenuKeydown"
    >
      <MenuItem
        v-for="option in options"
        :key="option.value"
        role="menuitemradio"
        :selected="option.value === modelValue"
        @click="pick(option.value)"
      >
        {{ option.label }}
      </MenuItem>
    </Menu>
  </Teleport>
</template>

<style scoped>
.pick { display: inline-flex; align-items: center; gap: var(--space-1); margin: 0 1px; padding: 0 var(--space-1) 0 6px; border: 0; border-radius: 5px; background: var(--color-fill-2); color: var(--color-text); font: inherit; cursor: pointer; }
.pick:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.pick:disabled { opacity: 0.5; cursor: not-allowed; }
.pick :deep(svg) { width: 10px; height: 10px; color: var(--color-text-muted); }
</style>

<style>
.ui-menu.project-inline-pick { min-width: 96px; z-index: var(--z-modal-dropdown); }
</style>
