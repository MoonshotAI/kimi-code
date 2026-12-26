<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { workspaceRootKey } from '../../core/lib';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import WorkspacePickMenu from '../WorkspacePickMenu.vue';
import { useLocalProjectFolders } from './useProjectFolders';

/** The project selector, anchored to a button, for choosing a project's folder. */
const props = defineProps<{
  /** The folder in use now; it is marked, and choosing it again does nothing. */
  current?: string;
  label: string;
  /** Show "Add folder", which emits `add` (the system's folder dialog). */
  canAdd?: boolean;
  /** Make the menu as wide as the button instead of about 320 px. */
  matchWidth?: boolean;
}>();
const emit = defineEmits<{ choose: [path: string]; add: [] }>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof WorkspacePickMenu> | null>(null);
const width = ref('320px');
let trigger: HTMLElement | null = null;
const { open, menuStyle, toggle: toggleAnchored, close } = useAnchoredMenu(menuRef, undefined, { followSize: true });

const workspaces = useLocalProjectFolders();
const selectedId = computed(() => {
  const key = props.current?.trim() ? workspaceRootKey(props.current) : '';
  return key === '' ? null : (workspaces.value.find((ws) => workspaceRootKey(ws.root) === key)?.id ?? null);
});

function toggle(event: MouseEvent): void {
  trigger = event.currentTarget as HTMLElement | null;
  if (props.matchWidth) width.value = `${trigger?.offsetWidth ?? 0}px`;
  void toggleAnchored(event);
}

function closeAndFocus(restoreFocus = true): void {
  close();
  if (restoreFocus && trigger?.isConnected) trigger.focus();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  closeAndFocus();
}

function pick(id: string): void {
  const workspace = workspaces.value.find((ws) => ws.id === id);
  closeAndFocus();
  if (!workspace || workspace.id === selectedId.value) return;
  emit('choose', workspace.root);
}

function add(): void {
  close();
  emit('add');
}

defineExpose({ toggle, close, open });
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <WorkspacePickMenu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating pfm-menu"
        :style="[menuStyle, { width }]"
        :workspaces="workspaces"
        :selected-id="selectedId"
        :label="label"
        :add-label="canAdd ? t('projectSettings.folders.add') : undefined"
        @pick="pick"
        @add="add"
        @close="closeAndFocus"
        @keydown="onKeydown"
        @click.stop
      />
    </Transition>
  </Teleport>
</template>

<style scoped>
.pfm-menu {
  z-index: var(--z-modal-dropdown);
  box-sizing: border-box;
  min-width: 0;
  max-width: calc(100vw - var(--space-4));
  max-height: min(calc(var(--space-8) * 10), calc(100vh - var(--space-8)));
  overflow: hidden;
}
</style>
