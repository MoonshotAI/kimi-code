<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

const emit = defineEmits<{
  settings: [projectId: string];
  rename: [projectId: string];
  archive: [projectId: string];
  delete: [projectId: string];
  'update:openId': [projectId: string | null];
}>();

const { t } = useI18n();
const projectId = ref<string | null>(null);
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, showAnchored, openAt, close } = useAnchoredMenu(menuRef);

watch([open, projectId], () => emit('update:openId', open.value ? projectId.value : null));

async function toggle(event: MouseEvent, id: string, align: 'left' | 'right' = 'right'): Promise<void> {
  if (open.value && projectId.value === id) {
    close();
    return;
  }
  projectId.value = id;
  await showAnchored(event, align);
}

async function openContext(event: MouseEvent, id: string): Promise<void> {
  projectId.value = id;
  await openAt(event.clientX, event.clientY);
}

function act(action: 'settings' | 'rename' | 'archive' | 'delete'): void {
  const id = projectId.value;
  close();
  if (id === null) return;
  if (action === 'settings') emit('settings', id);
  else if (action === 'rename') emit('rename', id);
  else if (action === 'archive') emit('archive', id);
  else emit('delete', id);
}

defineExpose({ toggle, openContext, close });
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu v-if="open" ref="menuRef" class="ui-menu-floating project-menu" :style="menuStyle" @click.stop>
        <MenuItem data-project-action="settings" @click="act('settings')">
          <Icon name="settings" size="sm" />
          {{ t('projects.sidebar.settings') }}
        </MenuItem>
        <MenuItem data-project-action="rename" @click="act('rename')">
          <Icon name="pencil" size="sm" />
          {{ t('projects.sidebar.rename') }}
        </MenuItem>
        <MenuItem data-project-action="archive" @click="act('archive')">
          <Icon name="archive" size="sm" />
          {{ t('projects.sidebar.archive') }}
        </MenuItem>
        <MenuItem separator />
        <MenuItem danger data-project-action="delete" @click="act('delete')">
          <Icon name="trash" size="sm" />
          {{ t('projects.sidebar.delete') }}
        </MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>
