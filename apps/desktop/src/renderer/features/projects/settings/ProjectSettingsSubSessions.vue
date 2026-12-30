<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, PutProjectRoleInput } from '../../../core/api';
import { useConfirmDialog, useCoordinatorRequest } from '../../../client/composables';
import { projectActions } from '../../../client/composables/projectActions';
import { modelsStore, projectsStore } from '../../../client/stores';
import { Input, SendButton, Spinner, Tooltip, isImeKeyEvent } from '../../../ui';
import ProjectEmpty from '../empty/ProjectEmpty.vue';
import MoreMenu, { type MoreMenuItem } from '../MoreMenu.vue';
import { reportFailure } from '../reportFailure';
import RoleDialog from '../RoleDialog.vue';
import { firstOf, projectModelChoice } from '../roleModels';
import RoleRow from '../RoleRow.vue';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';

const props = defineProps<{ openRole?: string }>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const store = projectsStore();
const { projectId, project, foot, rolePrompt } = useProjectSettings();

const roles = computed(() => project.value?.roles ?? []);
const roleOpen = ref(false);
const openedRole = ref<AppProjectRole>();
const editedRole = computed(() => roles.value.find((role) => role.id === openedRole.value?.id) ?? openedRole.value);
const savingRole = ref(false);

const addMenu = computed<MoreMenuItem[]>(() => [
  { id: 'describe', icon: 'tower-ask-coordinator', label: t('projectDetails.roles.describeIt') },
  { id: 'form', icon: 'file-edit', label: t('projectDetails.roles.fillInForm') },
]);

const inherited = computed(() =>
  firstOf([projectModelChoice(project.value, 'defaultThreadModels'), projectModelChoice(project.value, 'coordinatorModels')], modelsStore().defaultModel));

function openRoleDialog(role?: AppProjectRole): void {
  if (roleOpen.value) return;
  openedRole.value = role;
  roleOpen.value = true;
}

function addRole(how: string): void {
  if (how === 'form') openRoleDialog();
  else rolePrompt({ mode: 'describe' });
}

const ask = ref('');
const asking = ref(false);
const askStatus = ref('');
const askedAt = ref<Record<string, string> | null>(null);
const coordinator = computed(() => project.value?.coordinatorSessionId);
const { running: coordinatorRunning, ask: askCoordinator } = useCoordinatorRequest(coordinator);

const roleContext = computed(() => {
  if (roles.value.length === 0) return t('projectSettings.subSessions.noRolesContext');
  return roles.value
    .map((role) => {
      const models = role.models.map((entry) => entry.model).join(', ') || inherited.value.model;
      const about = role.whenToUse || role.description;
      return `- ${role.name} (id: ${role.id}, models: ${models})${about ? `: ${about}` : ''}`;
    })
    .join('\n');
});

const changed = computed(
  () =>
    new Set(
      askedAt.value === null
        ? []
        : roles.value.filter((role) => askedAt.value?.[role.id] !== role.updatedAt).map((role) => role.id),
    ),
);

async function send(): Promise<void> {
  const text = ask.value.trim();
  if (text === '' || asking.value || coordinator.value === undefined) return;
  asking.value = true;
  askStatus.value = '';
  askedAt.value = Object.fromEntries(roles.value.map((role) => [role.id, role.updatedAt]));
  try {
    await askCoordinator(
      t('projectSettings.subSessions.askPrompt', {
        project: project.value?.name ?? '',
        projectId,
        count: roles.value.length,
        context: roleContext.value,
        text,
      }),
    );
    if (ask.value.trim() === text) ask.value = '';
  } catch (failure) {
    asking.value = false;
    askStatus.value = t('projectSettings.memory.askFailed', {
      detail: failure instanceof Error ? failure.message : String(failure),
    });
  }
}

watch(coordinatorRunning, (running, before) => {
  if (!asking.value || running || !before) return;
  asking.value = false;
  if (changed.value.size === 0) askStatus.value = t('projectSettings.subSessions.nothingChanged');
});
watch(changed, (ids) => {
  if (ids.size === 0) return;
  askStatus.value = '';
  if (!coordinatorRunning.value) asking.value = false;
});

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  void send();
}

async function refreshRoles(): Promise<void> {
  const loaded = await projectActions().loadProject(projectId, { background: true });
  if (loaded === null) throw new Error(store.loadErrorById[projectId] ?? '');
}

async function saveRole(input: PutProjectRoleInput): Promise<void> {
  savingRole.value = true;
  try {
    await projectActions().putRole(projectId, editedRole.value?.id ?? 'new', input);
    roleOpen.value = false;
  } catch (error) {
    reportFailure(t, error);
  } finally {
    savingRole.value = false;
  }
}

async function deleteRole(role: AppProjectRole | undefined): Promise<void> {
  if (role === undefined) return;
  const ok = await confirm({
    title: t('projectDetails.roles.deleteTitle', { name: role.name }),
    message: t('projectDetails.roles.deleteConfirm'),
    confirmLabel: t('projectDetails.roles.delete'),
    cancelLabel: t('projectDetails.roleDialog.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  try {
    await projectActions().deleteRole(projectId, role.id);
    roleOpen.value = false;
  } catch (error) {
    reportFailure(t, error);
  }
}

/** A template asked for from elsewhere, such as a line in the chat, opens once the project has it. */
const asked = ref(props.openRole);
watch(() => props.openRole, (roleId) => { asked.value = roleId; });
watch(
  [asked, project],
  () => {
    const wanted = asked.value;
    if (wanted === undefined || project.value === undefined) return;
    asked.value = undefined;
    const role = roles.value.find((item) => item.id === wanted);
    if (role) openRoleDialog(role);
  },
  { immediate: true, flush: 'post' },
);
</script>

<template>
  <SettingsSection :title="t('projectSettings.subSessions.templates')" :hint="t('projectSettings.subSessions.templatesHint')">
    <template v-if="roles.length > 0" #side>
      <MoreMenu
        class="add"
        in-dialog
        chevron
        :text="t('projectSettings.subSessions.add')"
        :label="t('projectSettings.subSessions.add')"
        :items="addMenu"
        @select="addRole"
      />
    </template>
    <div class="ps-group templates">
      <RoleRow
        v-for="role in roles"
        :key="role.id"
        in-dialog
        :role="role"
        @edit="openRoleDialog(role)"
        @prompt="rolePrompt({ roleId: role.id, mode: 'change' })"
        @delete="deleteRole(role)"
      />
      <ProjectEmpty v-if="roles.length === 0" class="ps-empty" kind="roles">
        <template #action="{ label }">
          <MoreMenu class="first" in-dialog :text="label" :label="label" :items="addMenu" @select="addRole" />
        </template>
      </ProjectEmpty>
    </div>
  </SettingsSection>

  <Teleport v-if="foot" :to="foot">
    <div class="ask">
      <p class="ps-hint" role="status">
        <template v-if="asking"><Spinner size="xs" />{{ t('projectSettings.subSessions.asking') }}</template>
        <template v-else>{{ coordinator === undefined ? t('projectSettings.memory.noCoordinator') : askStatus }}</template>
      </p>
      <div class="ask-box">
        <Input
          v-model="ask"
          embedded
          :disabled="coordinator === undefined"
          :aria-label="t('projectSettings.subSessions.ask')"
          :placeholder="t('projectSettings.subSessions.ask')"
          @keydown.enter="onEnter"
        />
        <Tooltip :text="t('projectSettings.memory.send')">
          <SendButton
            :label="t('projectSettings.memory.send')"
            :busy="asking"
            :disabled="ask.trim() === '' || asking || coordinator === undefined"
            @click="send"
          />
        </Tooltip>
      </div>
    </div>
  </Teleport>

  <RoleDialog
    :open="roleOpen"
    :role="editedRole"
    :roles="project?.roles"
    :models="modelsStore().models"
    :project-model="inherited.model"
    :project-thinking="inherited.thinking"
    :saving="savingRole"
    :refresh="refreshRoles"
    :load-servers="() => projectActions().projectTools(projectId)"
    @save="saveRole"
    @delete="deleteRole(editedRole)"
    @close="roleOpen = false"
  />
</template>

<style scoped src="./settings.css"></style>
<style scoped>
/* The rows of Details, sized like the other rows of settings. */
.templates :deep(.dt-row) { width: 100%; height: 44px; margin: 0; padding: 0 var(--space-4); gap: 10px; border-radius: 0; cursor: pointer; }
.templates :deep(.dt-row:first-child) { border-radius: var(--radius-xl) var(--radius-xl) 0 0; }
.templates :deep(.dt-row:last-child) { border-radius: 0 0 var(--radius-xl) var(--radius-xl); }
.templates :deep(.dt-row:only-child) { border-radius: var(--radius-xl); }
.templates :deep(.dt-row:hover) { background: var(--color-fill-2); }
.first { margin-top: 4px; }
.ask { padding: var(--space-1) 32px var(--space-6); }
.ask p { display: flex; align-items: center; gap: var(--space-2); min-height: 18px; margin: 0 0 var(--space-2) 2px; }
.ask-box { display: flex; align-items: center; gap: var(--space-2); height: 46px; padding: 0 7px 0 14px; border: var(--p-hairline) solid var(--color-composer-line); border-radius: 14px; background: var(--color-composer-bg); box-shadow: var(--shadow-input); }
.ask-box:focus-within { border-color: var(--color-composer-focus-line); }
.ask-box .ui-input { flex: 1; min-width: 0; }
.ask-box .ui-input.is-embedded { background: transparent; }
</style>
