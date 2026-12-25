<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '@moonshot-ai/app-core/api';
import { Icon } from '@moonshot-ai/app-ui';
import { isRoleIconId, ROLE_COLORS, ROLE_ICON_GROUPS, ROLE_ICON_IDS, roleColorVar, roleIconName } from './roleIcons';

const COLUMNS = 8;
const SEARCH_LOCALES = ['en', 'zh'] as const;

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
const search = ref<HTMLInputElement | null>(null);
const query = ref('');

function iconLabel(id: string): string {
  return isRoleIconId(id) ? t(`projectDetails.roleIcons.${id}`) : id;
}

const haystacks = computed(() => {
  const words = new Map<string, string>();
  for (const id of props.icons) {
    const parts = [id.replace(/^x-/, '')];
    if (isRoleIconId(id)) {
      for (const locale of SEARCH_LOCALES) {
        parts.push(
          t(`projectDetails.roleIcons.${id}`, {}, { locale }),
          t(`projectDetails.roleIconKeywords.${id}`, {}, { locale }),
        );
      }
    }
    words.set(id, parts.join(' ').toLowerCase());
  }
  return words;
});

interface Section {
  readonly id: string;
  readonly label: string | undefined;
  readonly icons: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

const sections = computed<Section[]>(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (id: string): boolean => terms.every((term) => haystacks.value.get(id)?.includes(term) ?? false);
  const offered = new Set(props.icons);
  const placed = new Set<string>();
  const groups: { id: string; label: string | undefined; icons: string[] }[] = [];
  for (const group of ROLE_ICON_GROUPS) {
    const icons = group.icons.filter((id) => offered.has(id));
    icons.forEach((id) => placed.add(id));
    groups.push({ id: group.id, label: t(`projectDetails.roleIconGroups.${group.id}`), icons });
  }
  const rest = props.icons.filter((id) => !placed.has(id));
  if (rest.length > 0) groups.push({ id: 'other', label: undefined, icons: rest });
  return groups
    .map((group) => ({ ...group, icons: group.icons.filter(matches) }))
    .filter((group) => group.icons.length > 0)
    .map((group) => ({
      id: group.id,
      label: group.label,
      icons: group.icons,
      rows: Array.from({ length: Math.ceil(group.icons.length / COLUMNS) }, (_, row) =>
        group.icons.slice(row * COLUMNS, (row + 1) * COLUMNS),
      ),
    }));
});

const rows = computed(() => sections.value.flatMap((section) => section.rows));
const visible = computed(() => rows.value.flat());
const tabIcon = computed(() => (visible.value.includes(props.icon) ? props.icon : visible.value[0]));

function iconButton(id: string | undefined): HTMLElement | null {
  if (id === undefined) return null;
  return [...(el.value?.querySelectorAll<HTMLElement>('.icp-icons [data-icon]') ?? [])].find((b) => b.dataset['icon'] === id) ?? null;
}

function focusIcon(id: string | undefined): boolean {
  const button = iconButton(id);
  if (!button) return false;
  button.focus();
  return true;
}

function focusSelected(): void {
  if (!focusIcon(tabIcon.value)) el.value?.querySelector<HTMLElement>('button')?.focus();
}
function clearQuery(): boolean {
  if (query.value === '') return false;
  query.value = '';
  return true;
}
defineExpose({ el, focusSelected, clearQuery });

function nextIcon(at: string, key: string): string | undefined {
  const list = visible.value;
  const index = list.indexOf(at);
  if (key === 'Home') return list[0];
  if (key === 'End') return list.at(-1);
  if (key === 'ArrowRight') return list[index + 1];
  if (key === 'ArrowLeft') return list[index - 1];
  const row = rows.value.findIndex((items) => items.includes(at));
  const target = rows.value[row + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : NaN)];
  if (!target) return undefined;
  const column = rows.value[row]!.indexOf(at);
  return target[Math.min(column, target.length - 1)];
}

function typesText(event: KeyboardEvent): boolean {
  return event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
}

function onIconsKeydown(event: KeyboardEvent): void {
  const at = (document.activeElement as HTMLElement | null)?.dataset['icon'];
  if (at === undefined) return;
  if (typesText(event) && search.value) {
    event.preventDefault();
    query.value += event.key;
    search.value.focus();
    return;
  }
  if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  focusIcon(nextIcon(at, event.key));
}

const COLOR_STEP: Record<string, number> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS,
};

function onColorsKeydown(event: KeyboardEvent): void {
  const grid = event.currentTarget as HTMLElement;
  const buttons = [...grid.querySelectorAll<HTMLElement>('button')];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at === -1) return;
  let next: number | undefined;
  if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = buttons.length - 1;
  else if (event.key in COLOR_STEP) next = at + COLOR_STEP[event.key]!;
  if (next === undefined) return;
  event.preventDefault();
  buttons[next]?.focus();
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || (event.key === 'Enter' && visible.value.length > 0)) {
    event.preventDefault();
    if (event.key === 'Enter' && visible.value.length === 1) emit('update:icon', visible.value[0]!);
    void nextTick(() => focusIcon(tabIcon.value));
  }
}
</script>

<template>
  <div ref="el" class="icp" role="group" :aria-label="t('projectDetails.roleDialog.iconAndColour')">
    <div class="icp-grid" role="group" :aria-label="t('projectDetails.roleDialog.iconColours')" @keydown="onColorsKeydown">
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
    <label class="icp-search">
      <Icon name="search" size="sm" />
      <input
        ref="search"
        v-model="query"
        type="search"
        :placeholder="t('projectDetails.roleDialog.searchIcons')"
        :aria-label="t('projectDetails.roleDialog.searchIcons')"
        autocomplete="off"
        spellcheck="false"
        @keydown="onSearchKeydown"
      />
    </label>
    <div
      class="icp-icons"
      role="group"
      :aria-label="t('projectDetails.roleDialog.icons')"
      :style="{ color: roleColorVar(color) }"
      @keydown="onIconsKeydown"
    >
      <section v-for="section in sections" :key="section.id" class="icp-section" role="group" :aria-label="section.label">
        <div v-if="section.label" class="icp-heading" aria-hidden="true">{{ section.label }}</div>
        <div class="icp-grid">
          <button
            v-for="id in section.icons"
            :key="id"
            type="button"
            :class="{ 'is-on': id === icon }"
            :aria-label="iconLabel(id)"
            :title="iconLabel(id)"
            :aria-pressed="id === icon"
            :tabindex="id === tabIcon ? 0 : -1"
            :data-icon="id"
            @click="emit('update:icon', id)"
          >
            <Icon :name="roleIconName(id)" size="md" />
          </button>
        </div>
      </section>
      <p v-if="sections.length === 0" class="icp-empty" role="status">{{ t('projectDetails.roleDialog.noIconFound') }}</p>
    </div>
  </div>
</template>

<style scoped>
.icp {
  width: max-content;
  max-width: calc(100vw - 16px);
  padding: var(--space-2);
  background: var(--color-surface-raised);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  user-select: none;
}
.icp-grid { display: grid; grid-template-columns: repeat(8, minmax(0, 34px)); gap: 2px; }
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
.icp-rule { height: 0; margin: var(--space-1) 0; border: 0; border-top: var(--p-hairline) solid var(--color-line); }
.icp-search {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  height: 30px;
  margin-bottom: var(--space-1);
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  color: var(--color-text-muted);
}
.icp-search:focus-within { border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
.icp-search input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: none;
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
}
.icp-search input::-webkit-search-cancel-button { display: none; }
.icp-icons {
  height: min(212px, 40dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding: 22px 0 2px;
  scrollbar-gutter: stable;
}
.icp-section + .icp-section { margin-top: var(--space-1); }
.icp-heading {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 6px 2px;
  background: var(--color-surface-raised);
  color: var(--color-text-faint);
  font-size: 11px;
  line-height: 14px;
}
.icp-empty { margin: 0; padding: var(--space-4) 0; color: var(--color-text-muted); font-size: 13px; text-align: center; }
.icp-icons button:not(.is-on) { color: var(--color-text-muted); }
.icp-icons button.is-on { background: var(--color-selected); box-shadow: inset 0 0 0 1.5px var(--color-text); }
.icp-icons :deep(svg) { width: 18px; height: 18px; }
</style>
