<script setup lang="ts">
import { ref, watch } from 'vue';
import { Icon, IconButton, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

export interface MoreMenuItem {
  readonly id: string;
  readonly icon?: string;
  readonly label: string;
  readonly danger?: boolean;
  readonly separated?: boolean;
  readonly disabled?: boolean;
}

withDefaults(
  defineProps<{ items: readonly MoreMenuItem[]; label: string; icon?: string; wide?: boolean; large?: boolean; inDialog?: boolean }>(),
  { icon: 'dots-horizontal' },
);
const emit = defineEmits<{ select: [id: string]; toggle: [open: boolean] }>();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, close, restoreFocus, onMenuKeydown } = useAnchoredMenu(menuRef);

function pick(id: string): void {
  close();
  restoreFocus();
  emit('select', id);
}

watch(open, (isOpen) => emit('toggle', isOpen));
</script>

<template>
  <span class="more-menu-anchor">
    <IconButton
      class="more-menu-trigger"
      :class="{ 'is-open': open, 'is-large': large }"
      size="sm"
      :label="label"
      :title="label"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="toggleMenu"
    >
      <slot><Icon :name="icon" :size="large ? 'md' : 'sm'" /></slot>
    </IconButton>
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <Menu
          v-if="open"
          ref="menuRef"
          class="ui-menu-floating more-menu"
          :class="{ 'is-wide': wide, 'is-in-dialog': inDialog }"
          :style="menuStyle"
          @keydown="onMenuKeydown"
        >
          <template v-for="item in items" :key="item.id">
            <MenuItem v-if="item.separated" separator />
            <MenuItem :danger="item.danger" :disabled="item.disabled" @click="pick(item.id)">
              <Icon v-if="item.icon" :name="item.icon" size="md" />
              <span class="more-menu-label">{{ item.label }}</span>
            </MenuItem>
          </template>
        </Menu>
      </Transition>
    </Teleport>
  </span>
</template>

<style scoped>
.more-menu-anchor { flex: none; display: inline-flex; }
.more-menu-trigger:not(.is-large) { width: 24px; height: 24px; }
.more-menu-trigger:not(.is-large) :deep(svg) { width: 14px; height: 14px; }
.more-menu-trigger.is-open { background: var(--color-selected); color: var(--color-text); }
.more-menu { width: 180px; }
.more-menu.is-wide { width: 210px; }
.more-menu.is-in-dialog { z-index: var(--z-modal-dropdown); }
.more-menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
