<script setup lang="ts">
import { ref, watch } from 'vue';
import { useIsMobile } from '../../client/composables';
import { Icon, IconButton, MenuItem } from '../../ui';
import ActionMenu from '../ActionMenu.vue';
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
    chevron?: boolean;
    inDialog?: boolean;
    /** What a tooltip says on a computer; a phone has none, so its menu begins with it. */
    about?: string;
  }>(),
  { icon: 'dots-horizontal' },
);
const emit = defineEmits<{ select: [id: string]; toggle: [open: boolean] }>();

const isMobile = useIsMobile();
const menuRef = ref<InstanceType<typeof ActionMenu> | null>(null);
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
    <button v-if="text" type="button" class="more-menu-text" aria-haspopup="menu" :aria-expanded="open" @click.stop="toggleMenu">{{ text }}<Icon v-if="chevron" class="more-menu-chevron" name="chevron-down" size="sm" /></button>
    <IconButton
      v-else
      class="more-menu-trigger"
      :class="{ 'is-open': open, 'is-large': large }"
      size="sm"
      :label="label"
      :data-hint="label"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="toggleMenu"
    >
      <slot><Icon :name="icon" :size="large ? 'md' : 'sm'" /></slot>
    </IconButton>
    <ActionMenu
      ref="menuRef"
      :open="open"
      :title="label"
      :in-dialog="inDialog"
      class="ui-menu-floating more-menu"
      :class="{ 'is-wide': wide, 'is-in-dialog': inDialog }"
      :style="menuStyle"
      @keydown="onMenuKeydown"
      @close="close"
    >
      <p v-if="about && isMobile" class="more-menu-about">{{ about }}</p>
      <template v-for="item in items" :key="item.id">
        <MenuItem v-if="item.separated" separator />
        <MenuItem :danger="item.danger" :disabled="item.disabled" @click="pick(item.id)">
          <Icon v-if="item.icon" :name="item.icon" size="md" />
          <span class="more-menu-label">{{ item.label }}</span>
        </MenuItem>
      </template>
    </ActionMenu>
  </span>
</template>

<style scoped>
.more-menu-anchor { flex: none; display: inline-flex; }
.more-menu-trigger:not(.is-large) { width: 24px; height: 24px; }
.more-menu-trigger:not(.is-large) :deep(svg) { width: 14px; height: 14px; }
.more-menu-trigger.is-open { background: var(--color-selected); color: var(--color-text); }
.more-menu-text { padding: 0; border: 0; background: none; color: var(--color-text); font: inherit; font-weight: var(--weight-medium); cursor: pointer; }
.more-menu-text:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.more-menu-chevron { margin-left: 2px; vertical-align: -3px; transition: transform var(--duration-base) var(--ease-out); }
.more-menu-text[aria-expanded="true"] .more-menu-chevron { transform: rotate(180deg); }
.more-menu-text:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
:global(.more-menu) { width: max-content; min-width: 180px; max-width: min(320px, calc(100vw - 16px)); }
:global(.more-menu.is-wide) { min-width: 210px; }
:global(.more-menu.is-in-dialog) { z-index: var(--z-modal-dropdown); }
.more-menu-about { margin: 0; padding: 0 var(--space-3) var(--space-3); color: var(--color-text-muted); font-size: var(--text-sm); line-height: 1.5; white-space: pre-line; overflow-wrap: anywhere; }
.more-menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
