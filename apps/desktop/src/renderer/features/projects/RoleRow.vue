<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole } from '../../core/api';
import { modelsStore } from '../../client/stores';
import { Icon, MenuItem } from '../../ui';
import ActionMenu from '../ActionMenu.vue';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import type { MoreMenuItem } from './MoreMenu.vue';
import RoleIcon from './RoleIcon.vue';
import { roleModelChoice, roleModelName, sameAsProjectText } from './roleModels';

/** `inDialog` lifts the context menu above a dialog the row is shown in. */
const props = defineProps<{ role: AppProjectRole; inDialog?: boolean }>();
const emit = defineEmits<{ edit: []; prompt: []; delete: [] }>();

const { t } = useI18n();
const mainRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<InstanceType<typeof ActionMenu> | null>(null);
const { open: menuOpen, menuStyle, openAt, close, focusFirstItem, onMenuKeydown } = useAnchoredMenu(menuRef);

const models = computed(() => props.role.models.map((entry) => roleModelName(entry.model, modelsStore().models)));
const first = computed(() => models.value[0] ?? sameAsProjectText(t, roleModelChoice(props.role).level));
const all = computed(() => models.value.join(', ') || first.value);

const problem = computed(() => (props.role.accessUnreadable === true ? t('projectDetails.roleTools.unreadableShort') : undefined));
const label = computed(() => [props.role.name, all.value, problem.value].filter(Boolean).join(', '));

const items = computed<MoreMenuItem[]>(() => [
  { id: 'edit', icon: 'pencil', label: t('projectDetails.roles.edit') },
  { id: 'prompt', icon: 'tower-ask-coordinator', label: t('projectDetails.roles.changeWithPrompt') },
  { id: 'delete', icon: 'trash', label: t('projectDetails.roles.delete'), danger: true, separated: true },
]);

async function openMenuAt(x: number, y: number, focusMenu: boolean): Promise<void> {
  close();
  await openAt(x, y);
  if (focusMenu) focusFirstItem();
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  void openMenuAt(event.clientX, event.clientY, false);
}

function onMainKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
  event.preventDefault();
  const rect = mainRef.value?.getBoundingClientRect();
  if (rect !== undefined) void openMenuAt(rect.left + 16, rect.bottom, true);
}

function closeToOrigin(): void {
  close();
  mainRef.value?.focus();
}

function onSelect(id: string): void {
  close();
  if (id === 'edit') emit('edit');
  else if (id === 'prompt') emit('prompt');
  else emit('delete');
}
</script>

<template>
  <div
    class="dt-row"
    :class="{ 'is-active': menuOpen }"
    :data-hint="models.length > 1 ? `${role.name}\n${all}` : role.name"
    @click="emit('edit')"
    @contextmenu="onContextMenu"
  >
    <RoleIcon :icon="role.icon" :color="role.color" />
    <button ref="mainRef" type="button" class="dt-main" :aria-label="label" @keydown="onMainKeydown">
      <span class="dt-name">{{ role.name }}</span>
    </button>
    <span v-if="problem" class="role-problem" :data-hint="problem" aria-hidden="true"><Icon name="alert-triangle" size="sm" /></span>
    <span class="dt-meta">{{ first }}<i v-if="models.length > 1" class="role-more">+{{ models.length - 1 }}</i></span>
    <ActionMenu
      ref="menuRef"
      :open="menuOpen"
      :title="role.name"
      :in-dialog="inDialog"
      class="ui-menu-floating role-row-menu"
      :class="{ 'is-in-dialog': inDialog }"
      :style="menuStyle"
      @click.stop
      @keydown="onMenuKeydown($event, closeToOrigin)"
      @close="close"
    >
      <template v-for="item in items" :key="item.id">
        <MenuItem v-if="item.separated" separator />
        <MenuItem :danger="item.danger" @click="onSelect(item.id)">
          <Icon v-if="item.icon" :name="item.icon" size="md" />{{ item.label }}
        </MenuItem>
      </template>
    </ActionMenu>
  </div>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.dt-row { cursor: pointer; }
.dt-meta { position: relative; z-index: var(--z-raised); }
.role-more { margin-left: 5px; font-style: normal; color: var(--color-text-faint); }
.role-problem { position: relative; z-index: var(--z-raised); flex: none; display: flex; color: var(--color-warning); }
.role-problem :deep(svg) { width: 14px; height: 14px; }
:global(.role-row-menu.is-in-dialog) { z-index: var(--z-modal-dropdown); }
</style>
