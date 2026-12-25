<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel, AppProjectRoleModel } from '../../core/api';
import { providerDisplayName } from '../../core/lib';
import { useWrapReorderDrag } from '../../client/composables';
import { modelsStore } from '../../client/stores';
import { Icon, IconButton } from '../../ui';
import MoreMenu, { type MoreMenuItem } from './MoreMenu.vue';
import RoleModelAdd from './RoleModelAdd.vue';
import ThinkingRange from './ThinkingRange.vue';
import SettingsSection from './settings/SettingsSection.vue';
import { levelText } from './settings/format';
import { findModel, moved, newRoleModel, roleModelName, withLevel } from './roleModels';
import { useModelAvailability } from './useModelAvailability';

const props = defineProps<{
  title: string;
  hint?: string;
  whenEmpty: string;
  entries: AppProjectRoleModel[];
  level?: string;
  models: AppModel[];
  inheritedModel?: string;
  inheritedThinking?: string;
}>();
const emit = defineEmits<{ change: [entries: AppProjectRoleModel[]] }>();

const { t } = useI18n();
const { problemOf, signedOut, refresh } = useModelAvailability(() => props.models);
onMounted(refresh);

const list = ref<HTMLElement | null>(null);
const add = ref<InstanceType<typeof RoleModelAdd> | null>(null);
const announcement = ref('');

const rows = computed(() => {
  const seen = new Map<string, number>();
  return props.entries.map((entry) => {
    const count = seen.get(entry.model) ?? 0;
    seen.set(entry.model, count + 1);
    const model = findModel(entry.model, props.models);
    return {
      key: count === 0 ? entry.model : `${entry.model}#${count}`,
      entry,
      model,
      name: roleModelName(entry.model, props.models),
      provider: model === undefined ? '' : providerDisplayName(model.provider, t, modelsStore().providers),
      problem: problemOf(entry.model),
    };
  });
});
const used = computed(() => props.entries.map((entry) => findModel(entry.model, props.models)?.id ?? entry.model));

const usedNow = computed(() => {
  if (!props.inheritedModel) return '';
  const name = roleModelName(props.inheritedModel, props.models);
  const thinking = props.level ?? props.inheritedThinking;
  const level = thinking ? ` · ${levelText(t, thinking)}` : '';
  return t('projectDetails.roleModels.usedNow', { model: `${name}${level}` });
});

function menuOf(index: number): MoreMenuItem[] {
  return [
    { id: 'up', icon: 'chevron-up', label: t('projectDetails.roleModels.moveUp'), disabled: index === 0 },
    { id: 'down', icon: 'chevron-down', label: t('projectDetails.roleModels.moveDown'), disabled: index === props.entries.length - 1 },
    { id: 'remove', icon: 'trash', label: t('projectDetails.roleModels.remove'), separated: true },
  ];
}

function rowPart(key: string, selector: string): HTMLElement | undefined {
  return [...(list.value?.querySelectorAll<HTMLElement>('[data-reorder-id]') ?? [])]
    .find((row) => row.dataset['reorderId'] === key)
    ?.querySelector<HTMLElement>(selector) ?? undefined;
}

async function move(from: number, to: number, focus?: string): Promise<void> {
  if (to < 0 || to >= props.entries.length || from === to) return;
  const { key, name } = rows.value[from]!;
  emit('change', moved(props.entries, from, to));
  announcement.value = t('projectDetails.roleModels.position', { name, current: to + 1, total: props.entries.length });
  if (focus === undefined) return;
  await nextTick();
  rowPart(key, focus)?.focus();
}

const drag = useWrapReorderDrag({
  ids: () => rows.value.map((row) => row.key),
  container: list,
  move: (key, to) => void move(rows.value.findIndex((row) => row.key === key), to),
});

function onGripKeydown(event: KeyboardEvent, index: number): void {
  const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
  if (step === 0) return;
  event.preventDefault();
  void move(index, index + step, '.grip');
}

async function onMenu(action: string, index: number): Promise<void> {
  if (action !== 'remove') return move(index, index + (action === 'up' ? -1 : 1), '.more-menu-trigger');
  await clear(props.entries.filter((_, at) => at !== index));
}

async function clear(rest: AppProjectRoleModel[]): Promise<void> {
  emit('change', rest);
  await nextTick();
  add.value?.focus();
}

function setRange(index: number, range: { from: string; to: string }): void {
  emit('change', props.entries.map((entry, at) => (at === index ? { model: entry.model, ...range } : entry)));
}
</script>

<template>
  <SettingsSection role="group" :aria-label="title" :title="title" :hint="hint">
    <div class="group">
      <div v-if="entries.length > 0" ref="list" class="rows" role="list">
        <div
          v-for="(row, index) in rows"
          :key="row.key"
          class="model"
          :class="{ 'is-off': row.problem, 'is-dragged': drag.draggingId.value === row.key, 'is-still': drag.draggingId.value === null }"
          :style="drag.styleFor(row.key)"
          role="listitem"
          :data-reorder-id="row.key"
        >
          <button
            type="button"
            class="grip"
            :aria-label="`${t('projectDetails.roleModels.move', { name: row.name })}, ${index + 1}`"
            :data-hint="t('projectDetails.roleModels.dragHint')"
            :aria-description="t('projectDetails.roleModels.dragHint')"
            @pointerdown="drag.onPointerDown($event, row.key)"
            @keydown="onGripKeydown($event, index)"
          >
            <span aria-hidden="true">{{ index + 1 }}</span>
            <Icon name="grip" size="sm" />
          </button>
          <span class="who">
            <span class="name" :data-hint="row.name">{{ row.name }}</span>
            <span class="hint">{{ row.provider }}<template v-if="row.provider && row.problem"> · </template><em v-if="row.problem">{{ row.problem }}</em></span>
          </span>
          <ThinkingRange class="range" :entry="row.entry" :model="row.model" :name="row.name" @change="setRange(index, $event)" />
          <MoreMenu in-dialog :items="menuOf(index)" :label="t('projectDetails.roleModels.moreFor', { name: row.name })" @select="onMenu($event, index)" />
        </div>
      </div>
      <div v-else class="same">
        <span class="who">
          <span class="name">{{ withLevel(t, whenEmpty, level) }}</span>
          <span v-if="usedNow" class="hint">{{ usedNow }}</span>
        </span>
        <IconButton
          v-if="level !== undefined"
          size="sm"
          :label="t('projectDetails.roleModels.removeLevel')"
          :tooltip="t('projectDetails.roleModels.removeLevel')"
          @click="clear([])"
        >
          <Icon name="close" size="sm" />
        </IconButton>
      </div>
      <RoleModelAdd ref="add" :models="models" :used="used" :problem-of="problemOf" :signed-out="signedOut" @add="emit('change', [...entries, newRoleModel($event)])" />
    </div>
    <span class="spoken" role="status">{{ announcement }}</span>
  </SettingsSection>
</template>

<style scoped>
.group { border-radius: var(--radius-xl); background: var(--color-well); }
.rows { padding: var(--space-1) 0; }
.model {
  position: relative;
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto 24px;
  align-items: center;
  column-gap: 10px;
  min-height: 52px;
  padding: 0 10px 0 14px;
}
.model:not(.is-dragged, .is-still) { transition: transform var(--duration-base) var(--ease-out); }
.model.is-dragged { z-index: 1; border-radius: var(--radius-lg); background: var(--color-surface-raised); box-shadow: var(--shadow-menu), 0 0 0 var(--p-hairline) var(--color-line); }
.grip {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 28px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text-faint);
  font: inherit;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  cursor: grab;
  touch-action: none;
}
.grip :deep(svg) { display: none; width: 14px; height: 14px; }
.model:is(:hover, .is-dragged) .grip :deep(svg),
.grip:focus-visible :deep(svg) { display: block; }
.model:is(:hover, .is-dragged) .grip > span,
.grip:focus-visible > span { display: none; }
.grip:focus-visible { outline: none; border-radius: var(--radius-xs); box-shadow: var(--p-focus-ring); }
.is-dragged .grip { cursor: grabbing; }
.who { display: flex; flex-direction: column; gap: 1px; min-width: 0; line-height: 20px; }
.same { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 52px; padding: 10px 10px 10px var(--space-4); }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--weight-option-label); }
.is-off .name { color: var(--color-text-faint); }
.hint { font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.hint em { font-style: normal; color: var(--color-warning); }
.spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (hover: none) {
  .grip :deep(svg) { display: block; }
  .grip > span { display: none; }
}
@media (max-width: 640px) {
  .model { padding-block: var(--space-2); }
  .range { grid-area: 2 / 2 / auto / 4; }
}
@media (prefers-reduced-motion: reduce) {
  .model:not(.is-dragged, .is-still) { transition: none; }
}
</style>
