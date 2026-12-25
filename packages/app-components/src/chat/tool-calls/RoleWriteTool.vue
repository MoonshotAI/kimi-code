<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { modelsStore } from '@moonshot-ai/app-client/stores';
import { modelChangeLines, readRoleAccess, readRoleModels, toolChangeLines, type RoleChangeLine } from '../../projects/roleChanges';
import ActivityLine from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { useProjectChatContext } from '../projectChatContext';
import { projectToolKind, projectToolResult } from '../projectTools';
import { parseArgRecord, str } from './toolArgs';

interface FieldChange {
  field: string;
  before: string;
  kept: string;
  added: string;
  rest: string;
}

const FIELDS: Record<string, string> = {
  name: 'name',
  when_to_use: 'whenToUse',
  whenToUse: 'whenToUse',
  model: 'model',
  thinking: 'thinking',
  prompt: 'prompt',
  instructions: 'prompt',
  icon: 'icon',
  color: 'color',
};

const props = defineProps<{ tool: ToolCall }>();
const emit = defineEmits<{ editRole: [roleId: string] }>();

const { t } = useI18n();
const context = useProjectChatContext();

const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const result = computed(() => projectToolResult(props.tool));
const deleted = computed(() => projectToolKind(props.tool) === 'roledelete');
const created = computed(() => (typeof result.value.created === 'boolean' ? result.value.created : str(args.value.role) === undefined));
const roleId = computed(() => str(result.value.role_id));
const name = computed(() => str(result.value.name) ?? str(args.value.name) ?? str(args.value.role) ?? '');
const title = computed(() =>
  deleted.value ? 'projects.activity.roleDeleted' : created.value ? 'projects.activity.roleAdded' : 'projects.activity.roleChanged');

const icon = computed(() => (deleted.value ? 'trash' : created.value ? 'tower-add-role' : 'pencil'));

function splitAdded(before: string, after: string): Pick<FieldChange, 'kept' | 'added' | 'rest'> {
  let head = 0;
  while (head < before.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  if (before === '' || head + tail < before.length) return { kept: after, added: '', rest: '' };
  if (head > 0 && /\S/.test(after[head - 1]!) && /\S/.test(after[head] ?? '')) return { kept: after, added: '', rest: '' };
  return { kept: after.slice(0, head), added: after.slice(head, after.length - tail), rest: after.slice(after.length - tail) };
}

const recorded = computed(() => {
  const raw = Array.isArray(result.value.changes) ? result.value.changes : [];
  return raw.filter((item: unknown): item is Record<string, unknown> => item !== null && typeof item === 'object');
});
const changeOf = (field: string) => recorded.value.find((change) => change.field === field);
const lists = computed<{ field: 'models' | 'tools'; lines: RoleChangeLine[] }[]>(() => {
  const [models, tools] = [changeOf('models'), changeOf('tools')];
  const all = [
    { field: 'models' as const, lines: models === undefined ? [] : modelChangeLines(t, readRoleModels(str(models.before)), readRoleModels(str(models.after)), modelsStore().models) },
    { field: 'tools' as const, lines: tools === undefined ? [] : toolChangeLines(t, readRoleAccess(str(tools.before)), readRoleAccess(str(tools.after))) },
  ];
  return all.filter(({ lines }) => lines.length > 0);
});

const changes = computed<FieldChange[]>(() => {
  const listed = changeOf('models') !== undefined;
  return recorded.value.flatMap((change) => {
    const field = FIELDS[str(change.field) ?? ''];
    if (field === undefined || (listed && (field === 'model' || field === 'thinking'))) return [];
    const before = str(change.before) ?? '';
    return [{ field, before, ...splitAdded(before, str(change.after) ?? '') }];
  });
});
const purpose = computed(() => {
  const change = changes.value.find((item) => item.field === 'whenToUse');
  return change === undefined ? str(args.value.when_to_use) ?? '' : `${change.kept}${change.added}${change.rest}`;
});
const expandable = computed(() => !deleted.value && (changes.value.length > 0 || lists.value.length > 0 || purpose.value !== ''));
const open = useHistoryState(`tool:${props.tool.id}:open`, false);

function edit(): void {
  if (roleId.value === undefined) return;
  emit('editRole', roleId.value);
  context.editRole?.(roleId.value);
}
</script>

<template>
  <ActivityLine v-if="!expandable" kind="role" :title="title" :name="name" :icon="icon" :status="tool.status === 'running' ? 'running' : undefined" />
  <ActivityLine v-else kind="role" :title="title" :name="name" :icon="icon" :status="tool.status === 'running' ? 'running' : undefined" :open="open" @toggle="open = !open">
    <p v-if="created && purpose">{{ purpose }}</p>
    <template v-else>
      <section v-for="change in changes" :key="change.field" class="role-change">
        <p class="role-change-field">{{ t(`projects.activity.fields.${change.field}`) }}</p>
        <div class="role-change-grid">
          <span>{{ t('projects.activity.before') }}</span>
          <div>{{ change.before || t('projects.activity.nothing') }}</div>
          <span>{{ t('projects.activity.after') }}</span>
          <div><template v-if="change.kept || change.added || change.rest">{{ change.kept }}<b v-if="change.added">{{ change.added }}</b>{{ change.rest }}</template><template v-else>{{ t('projects.activity.nothing') }}</template></div>
        </div>
      </section>
      <div v-if="lists.length > 0" class="role-lists">
        <template v-for="list in lists" :key="list.field">
          <span>{{ t(`projects.activity.fields.${list.field}`) }}</span>
          <div>
            <i18n-t v-for="line in list.lines" :key="`${line.key}:${line.name}`" tag="p" :keypath="line.key" scope="global">
              <template #name><b>{{ line.name }}</b></template>
              <template #detail>{{ line.detail }}</template>
            </i18n-t>
          </div>
        </template>
      </div>
    </template>
    <button v-if="roleId && context.editRole" type="button" class="role-change-edit" @click="edit">{{ t('projects.activity.edit') }}</button>
  </ActivityLine>
</template>

<style scoped>
p { margin: 0; }
.role-change + .role-change { margin-top: 10px; }
.role-change-field { color: var(--color-text-muted); }
.role-change-grid { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 10px; row-gap: 8px; margin: 4px 0 6px; line-height: 22px; }
.role-change-grid > span { min-width: 42px; color: var(--color-text-muted); }
.role-change-grid > div { white-space: pre-wrap; overflow-wrap: anywhere; }
.role-change-grid b,
.role-lists b { font-weight: 600; }
.role-lists { display: grid; grid-template-columns: max-content minmax(0, 1fr); column-gap: 10px; row-gap: 2px; margin: 8px 0 6px; line-height: 22px; }
.role-lists > span { min-width: 42px; color: var(--color-text-muted); }
.role-lists > div { min-width: 0; overflow-wrap: anywhere; }
button.role-change-edit { display: block; padding: 0; border: 0; background: none; color: var(--color-text-muted); font: inherit; font-size: var(--text-sm); line-height: 22px; cursor: pointer; }
button.role-change-edit:hover { color: var(--color-text); }
button.role-change-edit:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; border-radius: var(--radius-xs); }
</style>
