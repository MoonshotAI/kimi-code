<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { projectsStore } from '../../client/stores';
import { Icon, MenuItem } from '../../ui';
import ActionMenu from '../ActionMenu.vue';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

type ProjectMenuKind = 'project' | 'folder-missing' | 'archived';
type ProjectMenuAction = 'settings' | 'rename' | 'archive' | 'delete' | 'locate' | 'restore';

const props = defineProps<{ kindOf?: (projectId: string) => ProjectMenuKind }>();
const emit = defineEmits<{
  settings: [projectId: string];
  rename: [projectId: string];
  archive: [projectId: string];
  delete: [projectId: string];
  locate: [projectId: string];
  restore: [projectId: string];
  'update:openId': [projectId: string | null];
}>();

const { t } = useI18n();
const projectId = ref<string | null>(null);
const kind = computed(() => (projectId.value === null ? 'project' : props.kindOf?.(projectId.value) ?? 'project'));
const title = computed(() => projectsStore().projects.find((project) => project.id === projectId.value)?.name ?? t('projects.sidebar.more'));
const menuRef = ref<InstanceType<typeof ActionMenu> | null>(null);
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

function act(action: ProjectMenuAction): void {
  const id = projectId.value;
  close();
  if (id === null) return;
  if (action === 'settings') emit('settings', id);
  else if (action === 'rename') emit('rename', id);
  else if (action === 'archive') emit('archive', id);
  else if (action === 'locate') emit('locate', id);
  else if (action === 'restore') emit('restore', id);
  else emit('delete', id);
}

defineExpose({ toggle, openContext, close });
</script>

<template>
  <ActionMenu ref="menuRef" :open="open" :title="title" class="ui-menu-floating project-menu" :style="menuStyle" @click.stop @close="close">
    <template v-if="kind === 'folder-missing'">
      <MenuItem data-project-action="locate" @click="act('locate')">
        <Icon name="tower-locate-folder" size="sm" />
        {{ t('projects.page.locateFolder') }}
      </MenuItem>
      <MenuItem separator />
    </template>
    <MenuItem v-if="kind === 'archived'" data-project-action="restore" @click="act('restore')">
      <Icon name="undo" size="sm" />
      {{ t('projects.page.restore') }}
    </MenuItem>
    <template v-else>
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
    </template>
    <MenuItem separator />
    <MenuItem danger data-project-action="delete" @click="act('delete')">
      <Icon name="trash" size="sm" />
      {{ t('projects.sidebar.delete') }}
    </MenuItem>
  </ActionMenu>
</template>
