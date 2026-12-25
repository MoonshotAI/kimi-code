<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectDetail } from '../../core/api';
import { basename, nativePath, workspaceRootKey } from '../../core/lib';
import { projectsStore, workspacesStore } from '../../client/stores';
import { Button, Dialog, Field, Icon, Input, isImeKeyEvent } from '../../ui';
import { useWorkspaceViews } from '../../client/composables';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import WorkspacePickMenu from '../WorkspacePickMenu.vue';
import { shortenHomePath } from '../worktree/sessionDirectoryDisplay';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{
  open: boolean;
  defaultFolder?: string;
  onPickWorkspaceFolder?: () => Promise<string | null | undefined>;
}>();
const emit = defineEmits<{ created: [project: AppProjectDetail]; close: [] }>();

const { t, locale } = useI18n();
const name = ref('');
const folder = ref('');
const picking = ref(false);
const creating = ref(false);
const failure = ref('');
const form = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const menuRef = ref<InstanceType<typeof WorkspacePickMenu> | null>(null);
const menuWidth = ref('');
const { open: menuOpen, menuStyle, toggle, close: closeMenu } = useAnchoredMenu(menuRef, undefined, { followSize: true });

const { workspacesView } = useWorkspaceViews();
// A Tower Project lives in a local folder: remote hosts can't hold one.
const localWorkspaces = computed(() => workspacesView.value.filter((ws) => !ws.hostId));
const selectedId = computed(() => {
  const key = folder.value.trim() === '' ? '' : workspaceRootKey(folder.value);
  return key === '' ? null : (localWorkspaces.value.find((ws) => workspaceRootKey(ws.root) === key)?.id ?? null);
});
const canChoose = computed(() => localWorkspaces.value.length > 0 || props.onPickWorkspaceFolder !== undefined);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    name.value = '';
    folder.value = props.defaultFolder ?? '';
    failure.value = '';
  },
  { immediate: true },
);

const shownFolder = computed(() => shortenHomePath(nativePath(folder.value), workspacesStore().fsHome));
const ready = computed(() => name.value.trim() !== '' && folder.value.trim() !== '' && !picking.value);

/** Sets the folder; an empty name takes the folder's name, selected so typing replaces it. */
async function choose(path: string): Promise<void> {
  folder.value = path;
  if (name.value.trim() !== '') return;
  name.value = basename(nativePath(path));
  await nextTick();
  const input = form.value?.querySelector<HTMLInputElement>('.np-name input, input.np-name');
  input?.focus();
  input?.select();
}

function toggleMenu(event: MouseEvent): void {
  if (picking.value) return;
  menuWidth.value = `${trigger.value?.offsetWidth ?? 0}px`;
  void toggle(event);
}

function closeMenuAndFocus(restoreFocus = true): void {
  closeMenu();
  if (restoreFocus) trigger.value?.focus();
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' || menuOpen.value) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).click();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  closeMenuAndFocus();
}

function pickKnown(id: string): void {
  const workspace = localWorkspaces.value.find((ws) => ws.id === id);
  closeMenu();
  if (!workspace) return;
  const nameWasEmpty = name.value.trim() === '';
  void choose(workspace.root);
  if (!nameWasEmpty) trigger.value?.focus();
}

async function pick(): Promise<void> {
  closeMenu();
  if (picking.value || !props.onPickWorkspaceFolder) return;
  picking.value = true;
  try {
    const picked = await props.onPickWorkspaceFolder();
    if (picked) await choose(picked);
  } finally {
    picking.value = false;
  }
}

async function create(): Promise<void> {
  if (!ready.value || creating.value) return;
  creating.value = true;
  failure.value = '';
  const workspacePath = folder.value.trim();
  const workspace = workspacesStore().workspaces.find(
    (ws) => !ws.hostId && ws.additionalDirs.length === 0 && workspaceRootKey(ws.root) === workspaceRootKey(workspacePath),
  );
  try {
    const project = await projectActions().createProject({
      name: name.value.trim(),
      workspacePath,
      ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
      locale: locale.value,
    });
    emit('created', project);
    emit('close');
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error);
  } finally {
    creating.value = false;
  }
}

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  void create();
}
</script>

<template>
  <Dialog :open="open" :title="t('projectDetails.newProject.title')" initial-focus=".np-name" @close="emit('close')">
    <div ref="form" class="np-form">
      <p class="np-hint">{{ t('projectDetails.newProject.hint') }}</p>
      <Field :label="t('projectDetails.newProject.name')">
        <Input
          v-model="name"
          class="np-name"
          :aria-label="t('projectDetails.newProject.name')"
          :placeholder="t('projectDetails.newProject.name')"
          @keydown.enter="onEnter"
        />
      </Field>
      <Field :label="t('projectDetails.newProject.folder')">
        <button
          v-if="canChoose"
          ref="trigger"
          type="button"
          class="np-folder"
          :class="{ 'is-open': menuOpen }"
          :disabled="picking"
          :title="folder || undefined"
          :aria-label="t('projectDetails.newProject.folder')"
          aria-haspopup="dialog"
          :aria-expanded="menuOpen"
          @click="toggleMenu"
          @keydown="onTriggerKeydown"
        >
          <Icon name="folder-closed" size="sm" />
          <span class="np-path" :class="{ 'is-empty': !folder }">{{ folder ? shownFolder : t('projectDetails.newProject.choose') }}</span>
          <Icon class="np-chev" name="chevron-down" size="sm" />
        </button>
        <Input
          v-else
          v-model="folder"
          :aria-label="t('projectDetails.newProject.folder')"
          :placeholder="t('projectDetails.newProject.folderPlaceholder')"
          @keydown.enter="onEnter"
        />
      </Field>
      <p v-if="failure" class="np-error" role="alert">{{ failure }}</p>
    </div>
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <WorkspacePickMenu
          v-if="menuOpen"
          ref="menuRef"
          class="ui-menu-floating np-menu"
          :style="[menuStyle, { width: menuWidth }]"
          :workspaces="localWorkspaces"
          :selected-id="selectedId"
          :label="t('projectDetails.newProject.folder')"
          :add-label="onPickWorkspaceFolder ? t('conversation.addWorkspace') : undefined"
          @pick="pickKnown"
          @add="pick"
          @close="closeMenuAndFocus"
          @keydown="onMenuKeydown"
          @click.stop
        />
      </Transition>
    </Teleport>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('projectDetails.newProject.cancel') }}</Button>
      <Button :disabled="!ready" :loading="creating" @click="create">{{ t('projectDetails.newProject.create') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.np-form { display: flex; flex-direction: column; gap: 16px; }
.np-form :deep(.ui-field__label) { line-height: var(--leading-tight); }
.np-folder {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  box-shadow: var(--shadow-xs);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  text-align: left;
  cursor: pointer;
}
.np-folder.is-open { border-color: var(--color-accent); }
.np-folder:focus-visible { outline: none; border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
.np-folder > svg { flex: none; color: var(--color-text-muted); }
.np-path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.np-path.is-empty { color: var(--color-text-faint); }
.np-chev { flex: none; color: var(--color-text-muted); transition: transform var(--duration-base) var(--ease-out); }
.np-folder.is-open .np-chev { transform: rotate(180deg); }
.np-menu {
  z-index: var(--z-modal-dropdown);
  box-sizing: border-box;
  min-width: 0;
  max-height: min(calc(var(--space-8) * 10), calc(100vh - var(--space-8)));
  overflow: hidden;
}
.np-hint { margin: 0; font-size: var(--text-sm); line-height: 19px; color: var(--color-text-muted); }
.np-error { margin: 0; font-size: var(--text-sm); color: var(--color-danger); overflow-wrap: anywhere; }
</style>
