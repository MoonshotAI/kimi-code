<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole } from '../../core/api';
import { modelsStore } from '../../client/stores';
import { Icon } from '../../ui';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import RoleIcon from './RoleIcon.vue';
import { roleModelChoice, roleModelName, sameAsProjectText } from './roleModels';

/** `inDialog` lifts its menu above a dialog the row is shown in. */
const props = defineProps<{ role: AppProjectRole; inDialog?: boolean }>();
const emit = defineEmits<{ edit: []; prompt: []; delete: [] }>();

const { t } = useI18n();
const menuOpen = ref(false);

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

function onSelect(id: string): void {
  if (id === 'edit') emit('edit');
  else if (id === 'prompt') emit('prompt');
  else emit('delete');
}
</script>

<template>
  <div class="dt-row" :class="{ 'is-active': menuOpen }" :data-hint="models.length > 1 ? `${role.name}\n${all}` : role.name">
    <RoleIcon :icon="role.icon" :color="role.color" />
    <button type="button" class="dt-main" :aria-label="label" @click="emit('edit')">
      <span class="dt-name">{{ role.name }}</span>
    </button>
    <span v-if="problem" class="role-problem" :data-hint="problem" aria-hidden="true" @click="emit('edit')"><Icon name="alert-triangle" size="sm" /></span>
    <span class="dt-meta">{{ first }}<i v-if="models.length > 1" class="role-more">+{{ models.length - 1 }}</i></span>
    <span class="dt-acts">
      <MoreMenu
        class="dt-icon"
        wide
        :in-dialog="inDialog"
        :items="items"
        :label="t('projectDetails.more')"
        @select="onSelect"
        @toggle="menuOpen = $event"
      />
    </span>
  </div>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.role-more { margin-left: 5px; font-style: normal; color: var(--color-text-faint); }
.role-problem { position: relative; z-index: var(--z-raised); flex: none; display: flex; color: var(--color-warning); cursor: pointer; }
.role-problem :deep(svg) { width: 14px; height: 14px; }
</style>
