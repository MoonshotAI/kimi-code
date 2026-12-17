<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import './extensionsMenu.css';

const props = withDefaults(defineProps<{ mode?: 'menu' | 'plugin' | 'mcp' | 'hidden' }>(), { mode: 'menu' });
const emit = defineEmits<{ select: [kind: 'plugin' | 'mcp'] }>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);

watch(() => props.mode, close);

function choose(kind: 'plugin' | 'mcp'): void {
  close();
  emit('select', kind);
}

async function onTriggerClick(event: MouseEvent): Promise<void> {
  await toggleAnchored(event, 'right');
  if (open.value) menuRef.value?.el?.querySelector<HTMLElement>('.ui-menu-item')?.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}
</script>

<template>
  <div v-if="mode !== 'hidden'" class="ext-add" @keydown="onMenuKeydown">
    <Button
      v-if="mode === 'menu'"
      variant="primary"
      icon="plus"
      trailing-icon="chevron-down"
      class="ext-add-btn"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="onTriggerClick"
    >
      {{ t('extensions.custom') }}
    </Button>
    <Button
      v-else
      variant="primary"
      icon="plus"
      class="ext-add-btn"
      @click="choose(mode)"
    >
      {{ mode === 'plugin' ? t('extensions.addPlugin') : t('extensions.addMcp') }}
    </Button>
    <Transition v-if="mode === 'menu'" name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating ext-menu"
        :style="menuStyle"
        @click.stop
      >
        <MenuItem @click="choose('plugin')">
          <Icon name="plugin" size="sm" />
          {{ t('extensions.addPlugin') }}
        </MenuItem>
        <MenuItem @click="choose('mcp')">
          <Icon name="server" size="sm" />
          {{ t('extensions.addMcp') }}
        </MenuItem>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.ext-add {
  position: relative;
  flex: none;
}
</style>
