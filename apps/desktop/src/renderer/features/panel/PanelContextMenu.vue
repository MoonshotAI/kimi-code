<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { menuNavigationIndex, Icon, Menu, MenuItem } from '../../ui';
import { type IconName } from '../../ui/icons/icons';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

const props = defineProps<{
  items: Array<{
    kind?: 'item' | 'separator';
    id: string;
    label?: string;
    icon?: string;
    disabled?: boolean;
    danger?: boolean;
    selected?: boolean;
    description?: string;
  }>;
}>();
const hasIcons = computed(() => props.items.some(item => item.kind !== 'separator' && item.icon !== undefined));
const emit = defineEmits<{ select: [id: string] }>();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const menu = useAnchoredMenu(menuRef);
let returnFocus: HTMLElement | undefined;
async function show(x: number, y: number, trigger: HTMLElement | undefined, keyboard: boolean): Promise<void> {
  returnFocus = trigger;
  await menu.openAt(x, y);
  if (keyboard) enabledItems()[0]?.focus();
}
function enabledItems(): HTMLElement[] {
  return [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
}
function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    menu.close();
    returnFocus?.focus();
    return;
  }
  const items = enabledItems();
  const next = menuNavigationIndex(event.key, event.shiftKey, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}
function select(id: string): void {
  menu.close();
  emit('select', id);
  void nextTick(() => { if (returnFocus?.isConnected) returnFocus.focus(); });
}
defineExpose({ show, close: menu.close });
</script>
<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu v-if="menu.open.value" ref="menuRef" class="ui-menu-floating panel-context-menu" :style="menu.menuStyle.value" @keydown="onKeydown">
        <template v-for="(item, idx) in items" :key="item.kind === 'separator' ? `sep-${idx}` : item.id">
          <MenuItem v-if="item.kind === 'separator'" separator />
          <MenuItem
            v-else
            :role="item.selected === undefined ? 'menuitem' : 'menuitemcheckbox'"
            :selected="item.selected"
            :description="item.description"
            :disabled="item.disabled"
            :danger="item.danger"
            @click="select(item.id)"
          >
            <template v-if="item.icon" #icon>
              <Icon :name="item.icon as IconName" />
            </template>
            <span v-if="!item.icon && hasIcons" class="panel-menu-icon-space" aria-hidden="true" />
            <span v-if="item.description === undefined" class="panel-menu-label">{{ item.label }}</span>
            <span v-else>{{ item.label }}</span>
          </MenuItem>
        </template>
      </Menu>
    </Transition>
  </Teleport>
</template>
<style scoped>
.panel-menu-icon-space {
  width: var(--p-ic-md);
  height: var(--p-ic-md);
  flex: none;
}
.panel-menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel-context-menu {
  user-select: none;
  max-height: min(60vh, calc(100vh - var(--space-4)));
  overflow-y: auto;
}
.panel-context-menu :deep(.ui-menu-item[role="menuitemcheckbox"].is-selected:not(:disabled)) { background: transparent; }
.panel-context-menu :deep(.ui-menu-item[role="menuitemcheckbox"]:hover:not(:disabled)) { background: var(--color-hover); }
.panel-context-menu :deep(.ui-menu-item.is-selected .ui-menu-item__check) { color: var(--color-accent); }
</style>
