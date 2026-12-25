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
  defineProps<{
    items: readonly MoreMenuItem[];
    label: string;
    icon?: string;
    wide?: boolean;
    large?: boolean;
    text?: string;
    inDialog?: boolean;
  }>(),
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
    <button v-if="text" type="button" class="more-menu-text" aria-haspopup="menu" :aria-expanded="open" @click.stop="toggleMenu">{{ text }}</button>
    <IconButton
      v-else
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
.more-menu-text { padding: 0; border: 0; background: none; color: var(--color-text); font: inherit; font-weight: var(--weight-medium); cursor: pointer; }
.more-menu-text:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.more-menu-text:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
.more-menu { width: max-content; min-width: 180px; max-width: min(320px, calc(100vw - 16px)); }
.more-menu.is-wide { min-width: 210px; }
.more-menu.is-in-dialog { z-index: var(--z-modal-dropdown); }
.more-menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
