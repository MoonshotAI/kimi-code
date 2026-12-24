<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '@moonshot-ai/app-core/api';
import { Icon } from '@moonshot-ai/app-ui';
import { isRoleIconId, ROLE_COLORS, ROLE_ICON_IDS, roleColorVar, roleIconName } from './roleIcons';

const COLUMNS = 8;

const props = withDefaults(
  defineProps<{ icon: string; color: AppProjectColor; icons?: string[] }>(),
  { icons: () => ROLE_ICON_IDS },
);

const emit = defineEmits<{
  'update:icon': [icon: string];
  'update:color': [color: AppProjectColor];
}>();

const { t } = useI18n();
const el = ref<HTMLElement | null>(null);

function focusSelected(): void {
  const root = el.value;
  (root?.querySelector<HTMLElement>('.icp-icons .is-on') ?? root?.querySelector<HTMLElement>('button'))?.focus();
}
defineExpose({ el, focusSelected });

const STEP: Record<string, number> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS,
};

function onGridKeydown(event: KeyboardEvent): void {
  const grid = event.currentTarget as HTMLElement;
  const buttons = [...grid.querySelectorAll<HTMLElement>('button')];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at === -1) return;
  let next: number | undefined;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = buttons.length - 1;
  else if (event.key in STEP) next = at + STEP[event.key]!;
  if (next === undefined) return;
  event.preventDefault();
  buttons[next]?.focus();
}

function iconLabel(id: string): string {
  return isRoleIconId(id) ? t(`projectDetails.roleIcons.${id}`) : id;
}

function iconTabStop(id: string, index: number): 0 | -1 {
  return id === props.icon || (index === 0 && !props.icons.includes(props.icon)) ? 0 : -1;
}
</script>

<template>
  <div ref="el" class="icp" role="group" :aria-label="t('projectDetails.roleDialog.iconAndColour')">
    <div class="icp-grid" @keydown="onGridKeydown">
      <button
        v-for="c in ROLE_COLORS"
        :key="c"
        type="button"
        :class="{ 'is-on': c === color }"
        :aria-label="t(`projectDetails.roleColors.${c}`)"
        :title="t(`projectDetails.roleColors.${c}`)"
        :aria-pressed="c === color"
        :tabindex="c === color ? 0 : -1"
        :data-color="c"
        @click="emit('update:color', c)"
      >
        <i class="icp-swatch" :style="{ background: roleColorVar(c) }">
          <Icon v-if="c === color" name="check" size="sm" />
        </i>
      </button>
    </div>
    <hr class="icp-rule" />
    <div class="icp-grid icp-icons" :style="{ color: roleColorVar(color) }" @keydown="onGridKeydown">
      <button
        v-for="(id, index) in icons"
        :key="id"
        type="button"
        :class="{ 'is-on': id === icon }"
        :aria-label="iconLabel(id)"
        :title="iconLabel(id)"
        :aria-pressed="id === icon"
        :tabindex="iconTabStop(id, index)"
        :data-icon="id"
        @click="emit('update:icon', id)"
      >
        <Icon :name="roleIconName(id)" size="md" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.icp {
  width: max-content;
  padding: var(--space-2);
  background: var(--color-surface-raised);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  user-select: none;
}
.icp-grid { display: grid; grid-template-columns: repeat(8, 34px); gap: 2px; }
.icp-grid button {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: inherit;
  cursor: pointer;
}
.icp-grid button:hover { background: var(--color-hover); }
.icp-grid button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -1px; }
.icp-swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: var(--color-bg);
}
.is-on .icp-swatch { box-shadow: 0 0 0 2px var(--color-surface-raised), 0 0 0 3.5px var(--color-text); }
.icp-rule { height: 0; margin: var(--space-2) 0; border: 0; border-top: var(--p-hairline) solid var(--color-line); }
.icp-icons button:not(.is-on) { color: var(--color-text-muted); }
.icp-icons button.is-on { background: var(--color-selected); box-shadow: inset 0 0 0 1.5px var(--color-text); }
.icp-icons :deep(svg) { width: 18px; height: 18px; }
</style>
