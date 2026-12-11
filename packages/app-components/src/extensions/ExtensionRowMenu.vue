<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Menu, MenuItem, menuNavigationIndex } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

export interface ExtensionRowMenuItem {
  key: string;
  label: string;
  icon: IconName;
}

defineProps<{
  items: readonly ExtensionRowMenuItem[];
  disabled?: boolean;
}>();

const emit = defineEmits<{ select: [key: string] }>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);
let returnFocus: HTMLElement | undefined;

function enabledItems(): HTMLElement[] {
  return [...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
}

async function toggleMenu(event: MouseEvent): Promise<void> {
  returnFocus = event.currentTarget as HTMLElement;
  await toggleAnchored(event, 'right');
  if (open.value) enabledItems()[0]?.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    returnFocus?.focus();
    return;
  }
  const items = enabledItems();
  const next = menuNavigationIndex(
    event.key,
    event.shiftKey,
    items.indexOf(document.activeElement as HTMLElement),
    items.length,
  );
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

function choose(key: string): void {
  close();
  if (returnFocus?.isConnected) returnFocus.focus();
  emit('select', key);
}
</script>

<template>
  <div class="ext-row-menu" @click.stop>
    <IconButton
      size="sm"
      :label="t('settings.plugins.moreActions')"
      :tooltip="t('settings.plugins.moreActions')"
      :aria-expanded="open"
      aria-haspopup="menu"
      :disabled="disabled"
      @click="toggleMenu"
    >
      <Icon name="dots-horizontal" size="md" />
    </IconButton>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating ext-row-menu__menu"
        :style="menuStyle"
        @click.stop
        @keydown="onMenuKeydown"
      >
        <MenuItem
          v-for="item in items"
          :key="item.key"
          @click="choose(item.key)"
        >
          <Icon :name="item.icon" size="sm" />
          {{ item.label }}
        </MenuItem>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.ext-row-menu {
  display: inline-flex;
  align-items: center;
}

.ext-row-menu__menu {
  min-width: 160px;
}
</style>
