<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import './extensionsMenu.css';

export interface ExtensionRowMenuItem {
  key: string;
  label: string;
  danger?: boolean;
  separatorBefore?: boolean;
}

defineProps<{
  items: readonly ExtensionRowMenuItem[];
  disabled?: boolean;
}>();

const emit = defineEmits<{ select: [key: string] }>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, onMenuKeydown, restoreFocus, close } = useAnchoredMenu(menuRef);

function choose(key: string): void {
  close();
  restoreFocus();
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
        class="ui-menu-floating ext-menu ext-row-menu__menu"
        :style="menuStyle"
        @click.stop
        @keydown="onMenuKeydown"
      >
        <template v-for="item in items" :key="item.key">
          <MenuItem v-if="item.separatorBefore" separator />
          <MenuItem
            :danger="item.danger"
            @click="choose(item.key)"
          >
            {{ item.label }}
          </MenuItem>
        </template>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.ext-row-menu {
  display: inline-flex;
  align-items: center;
}
</style>
