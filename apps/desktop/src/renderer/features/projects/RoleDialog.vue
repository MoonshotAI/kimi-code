<script setup lang="ts">
import { computed, nextTick, ref, shallowReactive, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppModel,
  AppProjectColor,
  AppProjectRole,
  AppProjectRoleAccess,
  AppProjectToolServer,
  PutProjectRoleInput,
} from '../../core/api';
import { Button, Dialog, FormField, Icon, IconButton, Input, Textarea } from '../../ui';
import { useBackStep, useIsMobile } from '../../client/composables';
import ConflictChoice from './ConflictChoice.vue';
import IconColorButton from './IconColorButton.vue';
import RoleIcon from './RoleIcon.vue';
import RoleModels from './RoleModels.vue';
import RoleTools from './RoleTools.vue';
import { reportFailure } from './reportFailure';
import { accessKey, fullAccess, isFullAccess } from './roleAccess';
import { changeLineText, toolChangeLines } from './roleChanges';
import { findModel, rangeText, roleModelChoice, roleModelName, sameAsProjectText, type RoleModelChoice } from './roleModels';
import { useDiscardQuestion } from './useDiscardQuestion';
import { DEFAULT_ROLE_COLOR, DEFAULT_ROLE_ICON, isRoleIconId, suggestRoleLook } from './roleIcons';

const props = defineProps<{
  open: boolean;
  role?: AppProjectRole;
  models: AppModel[];
  roles?: AppProjectRole[];
  projectModel?: string;
  projectThinking?: string;
  saving?: boolean;
  refresh?: () => Promise<unknown>;
  loadServers?: () => Promise<AppProjectToolServer[]>;
}>();
const emit = defineEmits<{ save: [input: PutProjectRoleInput]; delete: []; close: [] }>();

const isMobile = useIsMobile();
const { t } = useI18n();

interface Draft {
  name: string;
  icon: string;
  color: AppProjectColor;
  whenToUse: string;
  prompt: string;
  models: RoleModelChoice;
  access: AppProjectRoleAccess;
}

function draftOf(role: AppProjectRole | undefined): Draft {
  const look = role ?? suggestRoleLook(props.roles ?? []);
  return {
    name: role?.name ?? '',
    icon: look.icon ?? DEFAULT_ROLE_ICON,
    color: look.color ?? DEFAULT_ROLE_COLOR,
    whenToUse: role?.whenToUse ?? role?.description ?? '',
    prompt: role?.prompt ?? '',
    models: roleModelChoice(role),
    access: role?.access ?? fullAccess(),
  };
}

const PARTS = {
  general: { icon: 'settings', fields: ['name', 'icon', 'color', 'whenToUse', 'prompt'] },
  models: { icon: 'model', fields: ['models'] },
  tools: { icon: 'tool', fields: ['access'] },
} as const satisfies Record<string, { icon: string; fields: readonly (keyof Draft)[] }>;
type Part = keyof typeof PARTS;
type Field = keyof Draft;
const PART_IDS = Object.keys(PARTS) as Part[];
const FIELDS: readonly Field[] = PART_IDS.flatMap((id) => [...PARTS[id].fields]);

function keyOf(field: Field, value: Draft[Field]): string {
  if (field === 'access') return accessKey(value as AppProjectRoleAccess);
  if (field === 'models') {
    const { entries, level } = value as RoleModelChoice;
    return JSON.stringify([level, entries.map(({ model, from, to }) => [model, from, to])]);
  }
  return value as string;
}
const same = (field: Field, a: Draft, b: Draft): boolean => keyOf(field, a[field]) === keyOf(field, b[field]);

const part = ref<Part>('general');
const draft = shallowReactive<Draft>(draftOf(props.role));
const base = shallowReactive<Draft>({ ...draft });
const theirs = ref<Partial<Draft>>({});
const checking = ref(false);
const newServersChosen = ref(false);
const toolsSeen = ref(false);
const body = ref<HTMLElement | null>(null);

watch(
  [() => props.open, () => props.role?.id] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    Object.assign(draft, draftOf(props.role));
    Object.assign(base, draft);
    theirs.value = {};
    part.value = 'general';
    newServersChosen.value = false;
    toolsSeen.value = false;
  },
  { immediate: true },
);

watch(
  () => props.role,
  (role) => {
    if (!props.open || role === undefined) return;
    const latest = draftOf(role);
    const conflicts: Partial<Draft> = {};
    for (const field of FIELDS) {
      const untouched = same(field, draft, base);
      if (untouched) Object.assign(draft, { [field]: latest[field] });
      if (untouched || same(field, draft, latest)) Object.assign(base, { [field]: latest[field] });
      else if (!same(field, latest, base)) Object.assign(conflicts, { [field]: latest[field] });
    }
    theirs.value = conflicts;
  },
);

function resolve(field: Field, use: 'theirs' | 'mine'): void {
  const { [field]: latest, ...rest } = theirs.value;
  Object.assign(base, { [field]: latest });
  if (use === 'theirs') Object.assign(draft, { [field]: latest });
  theirs.value = rest;
}

function modelsText({ entries, level }: RoleModelChoice): string {
  if (entries.length === 0) return sameAsProjectText(t, level);
  return entries
    .map((entry) => [roleModelName(entry.model, props.models), rangeText(t, entry, findModel(entry.model, props.models))].filter(Boolean).join(' · '))
    .join('\n');
}

function accessText(access: AppProjectRoleAccess): string {
  const lines = toolChangeLines(t, fullAccess(), access).map((line) => changeLineText(t, line));
  return lines.join('\n') || t('projectDetails.roleTools.everything');
}

function theirText(field: Field): string {
  const { icon, color, models, access } = theirs.value;
  if (field === 'icon') return icon !== undefined && isRoleIconId(icon) ? t(`projectDetails.roleIcons.${icon}`) : icon ?? '';
  if (field === 'color') return t(`projectDetails.roleColors.${color}`);
  if (field === 'models') return modelsText(models ?? { entries: [] });
  if (field === 'access') return accessText(access ?? fullAccess());
  return theirs.value[field] ?? '';
}

const conflicting = computed(() => FIELDS.filter((field) => theirs.value[field] !== undefined));
const hasConflict = (id: Part): boolean => PARTS[id].fields.some((field) => theirs.value[field] !== undefined);
const changed = computed(() => FIELDS.some((field) => !same(field, draft, base)));
const repairs = computed(() => props.role?.accessUnreadable === true && toolsSeen.value);
const ready = computed(() => draft.name.trim() !== '' && conflicting.value.length === 0);
const title = computed(() => t(props.role ? 'projectDetails.roleDialog.editTitle' : 'projectDetails.roleDialog.newTitle'));

function show(id: Part): void {
  if (part.value === id) return;
  part.value = id;
  if (id === 'tools') toolsSeen.value = true;
  void nextTick(() => {
    if (body.value) body.value.scrollTop = 0;
  });
}

async function refreshed(): Promise<boolean> {
  if (props.role === undefined || props.refresh === undefined) return true;
  checking.value = true;
  try {
    await props.refresh();
    await nextTick();
    if (conflicting.value.length === 0) return true;
    if (!hasConflict(part.value)) show(PART_IDS.find(hasConflict)!);
    return false;
  } catch (error) {
    reportFailure(t, error);
    return false;
  } finally {
    checking.value = false;
  }
}

async function save(): Promise<void> {
  if (!ready.value || props.saving || checking.value) return;
  if (props.refresh !== undefined && !(await refreshed())) return;
  if (!props.open) return;
  if (props.role !== undefined && !changed.value && !repairs.value) {
    emit('close');
    return;
  }
  const edited = FIELDS.filter((field) => (props.role === undefined && field !== 'access') || (field === 'access' && repairs.value) || !same(field, draft, base));
  const input: PutProjectRoleInput = Object.fromEntries(edited.map((field) => [field, field === 'models' ? draft.models.entries : draft[field]]));
  if (input.name !== undefined) input.name = input.name.trim();
  if (input.whenToUse !== undefined) input.whenToUse = input.whenToUse.trim();
  if (input.access && isFullAccess(input.access)) input.access = fullAccess();
  emit('save', input);
}

const leave = useDiscardQuestion(
  () => changed.value,
  () => emit('close'),
);
useBackStep(() => props.open, leave);
</script>

<template>
  <Dialog
    :open="open"
    :aria-label="title"
    size="xl"
    height="fixed"
    panel-class="role-dialog"
    :padded="false"
    hide-close
    :initial-focus="isMobile ? undefined : '.role-name-input input'"
    @close="leave"
  >
    <div class="frame">
      <nav class="nav" :aria-label="title">
        <h2>{{ title }}</h2>
        <div class="who">
          <RoleIcon :icon="draft.icon" :color="draft.color" :size="16" />
          <span :class="{ 'is-unnamed': !draft.name.trim() }" :data-hint="draft.name">{{ draft.name.trim() || t('projectDetails.roleDialog.noName') }}</span>
        </div>
        <button
          v-for="id in PART_IDS"
          :key="id"
          type="button"
          class="tab"
          :class="{ 'is-active': part === id }"
          :aria-current="part === id ? 'page' : undefined"
          :data-part="id"
          @click="show(id)"
        >
          <Icon :name="PARTS[id].icon" size="md" />
          <span>{{ t(`projectDetails.roleDialog.parts.${id}`) }}</span>
          <i v-if="hasConflict(id)" class="mark" role="img" :aria-label="t('projectDetails.roleDialog.changedElsewhere')" :data-hint="t('projectDetails.roleDialog.changedElsewhere')" />
        </button>
      </nav>
      <div class="main">
        <header>
          <div />
          <IconButton size="sm" :label="t('projectDetails.roleDialog.close')" :tooltip="t('projectDetails.roleDialog.close')" @click="leave">
            <Icon name="close" size="md" />
          </IconButton>
        </header>
        <div ref="body" class="body">
          <template v-if="part === 'general'">
            <div class="role-name">
              <IconColorButton v-model:icon="draft.icon" v-model:color="draft.color" />
              <FormField class="role-grow" :label="t('projectDetails.roleDialog.name')">
                <Input
                  v-model="draft.name"
                  class="role-name-input"
                  :aria-label="t('projectDetails.roleDialog.name')"
                  :placeholder="t('projectDetails.roleDialog.name')"
                />
              </FormField>
            </div>
            <template v-for="name in (['icon', 'color', 'name'] as const)" :key="name">
              <ConflictChoice
                v-if="theirs[name] !== undefined"
                class="role-conflict"
                :theirs="theirText(name)"
                @theirs="resolve(name, 'theirs')"
                @mine="resolve(name, 'mine')"
              />
            </template>
            <FormField :label="t('projectDetails.roleDialog.whenToUse')">
              <Textarea
                v-model="draft.whenToUse"
                class="role-when"
                :rows="2"
                :resize="false"
                :aria-label="t('projectDetails.roleDialog.whenToUse')"
                :placeholder="t('projectDetails.roleDialog.whenToUsePlaceholder')"
              />
              <ConflictChoice
                v-if="theirs.whenToUse !== undefined"
                class="role-conflict"
                :theirs="theirText('whenToUse')"
                @theirs="resolve('whenToUse', 'theirs')"
                @mine="resolve('whenToUse', 'mine')"
              />
            </FormField>
            <FormField class="role-instructions" :label="t('projectDetails.roleDialog.instructions')">
              <Textarea
                v-model="draft.prompt"
                class="role-text"
                :resize="false"
                :aria-label="t('projectDetails.roleDialog.instructions')"
                :placeholder="t('projectDetails.roleDialog.instructionsPlaceholder')"
              />
              <ConflictChoice
                v-if="theirs.prompt !== undefined"
                class="role-conflict"
                :theirs="theirText('prompt')"
                @theirs="resolve('prompt', 'theirs')"
                @mine="resolve('prompt', 'mine')"
              />
            </FormField>
          </template>
          <ConflictChoice
            v-if="part === 'models' && theirs.models !== undefined"
            class="role-conflict"
            :theirs="theirText('models')"
            @theirs="resolve('models', 'theirs')"
            @mine="resolve('models', 'mine')"
          />
          <ConflictChoice
            v-if="part === 'tools' && theirs.access !== undefined"
            class="role-conflict"
            :theirs="theirText('access')"
            @theirs="resolve('access', 'theirs')"
            @mine="resolve('access', 'mine')"
          />
          <KeepAlive>
            <RoleModels
              v-if="part === 'models'"
              :entries="draft.models.entries"
              :level="draft.models.level"
              :models="models"
              :title="t('projectDetails.roleModels.title')"
              :hint="draft.models.entries.length > 0 ? t('projectDetails.roleModels.hint') : undefined"
              :when-empty="t('projectDetails.roleModels.sameAsProject')"
              :inherited-model="projectModel"
              :inherited-thinking="projectThinking"
              @change="draft.models = { entries: $event }"
            />
            <RoleTools
              v-else-if="part === 'tools'"
              :access="draft.access"
              :new-servers-chosen="newServersChosen"
              :file-limits="Boolean(role?.tools?.length || role?.disallowedTools?.length)"
              :unreadable="role?.accessUnreadable === true"
              :load-servers="loadServers"
              @change="draft.access = $event"
              @new-servers-chosen="newServersChosen = true"
            />
          </KeepAlive>
        </div>
        <div class="foot">
          <button v-if="role" type="button" class="role-delete" @click="emit('delete')">
            {{ t('projectDetails.roleDialog.deleteRole') }}
          </button>
          <Button variant="secondary" @click="leave">{{ t('projectDetails.roleDialog.cancel') }}</Button>
          <Button :disabled="!ready" :loading="saving || checking" @click="save">{{ t('projectDetails.roleDialog.save') }}</Button>
        </div>
      </div>
    </div>
  </Dialog>
</template>

<style scoped src="./settings/settings-dialog.css"></style>
<style scoped>
.who > .is-unnamed { color: var(--color-text-faint); }
.mark { flex: none; width: 6px; height: 6px; margin-left: auto; border-radius: 50%; background: var(--color-warning); }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--space-4); overflow: hidden auto; scrollbar-width: none; padding: var(--space-1) 32px var(--space-4); }
.body > :deep(.section) { padding: 0 0 6px; }
.body > :deep(.ui-field > .ui-field__label) { line-height: var(--leading-tight); }
.role-name { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 10px; row-gap: var(--space-1-5); }
.role-name :deep(.role-grow) { display: contents; }
.role-name :deep(.role-grow > .ui-form-field__label) { grid-column: 2; grid-row: 1; }
.role-name :deep(.role-name-input) { grid-column: 2; grid-row: 2; }
.role-name :deep(.role-grow > .ui-form-field__message) { grid-column: 2; grid-row: 3; }
.role-name :deep(.icb) { grid-column: 1; grid-row: 2; align-self: center; }
.role-instructions { flex: 1 0 auto; }
.ui-textarea.role-when,
.ui-textarea.role-text { display: block; padding: var(--space-2) var(--space-3); line-height: 21px; }
.ui-textarea.role-when { min-height: 0; }
.ui-textarea.role-text { flex: 1; min-height: 200px; }
.role-conflict { flex: none; margin-top: 0; }
.foot { flex: none; display: flex; align-items: center; justify-content: flex-end; gap: var(--space-2); padding: var(--space-3) 32px 22px; }
.role-delete {
  margin-right: auto;
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  cursor: pointer;
}
.role-delete:hover { color: var(--color-text); }
.role-delete:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
@media (max-width: 640px) {
  .body { padding-inline: var(--space-3); }
  .foot { padding: var(--space-3); }
}
</style>

<style>
.ui-dialog.role-dialog { width: min(800px, 100%); }
.ui-dialog.ui-dialog--fixed-height.role-dialog { height: min(720px, calc(var(--app-height, 100vh) - var(--space-8) * 2)); }
</style>
