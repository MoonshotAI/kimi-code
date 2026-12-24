<script lang="ts">
import type { FigureName } from './figures';

export type ProjectEmptyKind =
  | FigureName
  | 'projects-search'
  | 'usage-search'
  | 'files-search'
  | 'worktrees-search';

interface EmptyText {
  readonly figure: FigureName;
  readonly text: string;
  readonly more?: string;
  readonly action?: string;
}

const CLEAR = 'projectEmpty.clearSearch';

const EMPTY: Record<ProjectEmptyKind, EmptyText> = {
  tower: { figure: 'tower', text: 'projectEmpty.tower', more: 'projectEmpty.towerMode', action: 'projectEmpty.newProject' },
  projects: { figure: 'projects', text: 'projectEmpty.projects', action: 'projectEmpty.newProject' },
  'projects-search': { figure: 'search', text: 'projectEmpty.projectsSearch', action: CLEAR },
  threads: { figure: 'threads', text: 'projectEmpty.threads', action: 'projectEmpty.newThread' },
  search: { figure: 'search', text: 'projectEmpty.search', action: CLEAR },
  'usage-search': { figure: 'search', text: 'projectEmpty.search', action: CLEAR },
  'files-search': { figure: 'search', text: 'projectEmpty.filesSearch', action: CLEAR },
  'worktrees-search': { figure: 'search', text: 'projectEmpty.worktreesSearch', action: CLEAR },
  instructions: { figure: 'instructions', text: 'projectEmpty.instructions', action: 'projectEmpty.writeInstructions' },
  files: { figure: 'files', text: 'projectEmpty.files', action: 'projectEmpty.addFiles' },
  made: { figure: 'made', text: 'projectEmpty.made' },
  roles: { figure: 'roles', text: 'projectEmpty.roles', action: 'projectEmpty.addRole' },
  memory: { figure: 'memory', text: 'projectEmpty.memory', action: 'projectEmpty.addNote' },
  worktrees: { figure: 'worktrees', text: 'projectEmpty.worktrees' },
  norepo: { figure: 'norepo', text: 'projectEmpty.norepo', action: 'projectEmpty.createRepository' },
  usage: { figure: 'usage', text: 'projectEmpty.usage' },
  archive: { figure: 'archive', text: 'projectEmpty.archive' },
  folder: { figure: 'folder', text: 'projectEmpty.folder' },
};
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { useFigureMotion } from './figureMotion';
import ProjectFigure from './ProjectFigure.vue';

const props = withDefaults(
  defineProps<{
    kind: ProjectEmptyKind;
    size?: 'sm' | 'lg' | 'xl';
    query?: string;
    action?: string | false;
    busy?: boolean;
  }>(),
  { size: 'sm', query: '', action: undefined },
);
const emit = defineEmits<{ act: [] }>();
defineSlots<{ action?: (props: { label: string }) => unknown }>();

const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const { moving, onLoopEnd } = useFigureMotion(root, () => props.size === 'sm');

const empty = computed(() => EMPTY[props.kind]);
const isSearch = computed(() => empty.value.figure === 'search');
const label = computed(() => {
  if (props.action === false) return '';
  return props.action ?? (empty.value.action === undefined ? '' : t(empty.value.action));
});

function sentences(key: string | undefined): string[] {
  if (key === undefined) return [];
  const text = t(key === 'projectEmpty.folder' && !isMacosDesktop ? 'projectEmpty.folderElsewhere' : key, { query: props.query });
  return text.match(/[^。]+。?/g) ?? [];
}
const text = computed(() => sentences(empty.value.text));
const more = computed(() => sentences(empty.value.more));
</script>

<template>
  <div
    ref="root"
    class="project-empty"
    :class="[`is-${size}`, `is-${empty.figure}`, { 'is-search': isSearch }]"
    :data-empty="kind"
    @animationiteration="onLoopEnd"
  >
    <ProjectFigure :name="empty.figure" :moving="moving" />
    <div class="project-empty-text">
      <p :role="isSearch ? 'status' : undefined">
        <span v-for="(part, index) in text" :key="index" :class="{ 'is-whole': text.length > 1 }">{{ part }}</span>
      </p>
      <p v-if="more.length > 0" class="project-empty-more">
        <span v-for="(part, index) in more" :key="index" :class="{ 'is-whole': more.length > 1 }">{{ part }}</span>
      </p>
      <slot v-if="label" name="action" :label="label">
        <button type="button" class="project-empty-action" :disabled="busy" @click="emit('act')">{{ label }}</button>
      </slot>
    </div>
  </div>
</template>

<style scoped>
.project-empty {
  display: flex;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 20px;
  color: var(--color-text-muted);
}
.project-empty-text { min-width: 0; }
.project-empty p { margin: 0; text-wrap: pretty; overflow-wrap: anywhere; }
.project-empty-action {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.project-empty-action:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.project-empty-action:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }

.is-sm { --inset: 0px; flex-wrap: wrap; align-items: center; gap: 8px 18px; }
.is-sm > .project-figure { margin: 0 var(--inset) 0 calc(-1 * var(--inset)); }
.is-sm > .project-empty-text { flex: 1 1 200px; }
.is-sm .project-empty-action { display: block; margin-top: 4px; }
.is-sm.is-projects { --inset: 14px; }
.is-sm.is-files { --inset: 16px; }
.is-sm.is-memory { --inset: 21px; }
.is-sm.is-usage { --inset: 15px; }
.is-sm:is(.is-search, .is-norepo) { --inset: 11px; }
.is-sm:is(.is-archive, .is-worktrees, .is-roles, .is-made, .is-instructions) { --inset: 6px; }

.is-lg,
.is-xl {
  box-sizing: border-box;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}
.is-lg p,
.is-xl p { text-wrap: balance; }
.is-whole { display: inline-block; }
.is-sm .is-whole { display: inline; }
.is-lg { min-height: 100%; gap: 20px; padding: 24px 24px 56px; }
.is-lg > .project-figure { --figure-width: .8; width: 180px; height: 120px; }
.is-lg > .project-empty-text { max-width: 320px; }
.is-lg.is-search { justify-content: flex-start; padding-top: 36px; }
.is-lg .project-empty-action { height: 28px; margin-top: 14px; padding: 0 12px; border-radius: var(--radius-md); background: var(--color-fill-1); }
.is-lg .project-empty-action:hover { background: var(--color-fill-2); text-decoration: none; }

.is-xl { min-height: 100%; gap: 28px; padding: 32px 32px 72px; }
.is-xl > .project-figure { --figure-width: .8; width: 320px; height: 192px; }
.is-xl > .project-empty-text { max-width: 440px; }
.is-xl p { font-size: var(--text-lg); font-weight: var(--weight-medium); line-height: 24px; color: var(--color-text); }
.is-xl .project-empty-more { margin-top: 8px; font-size: var(--text-sm); font-weight: var(--weight-regular); line-height: 20px; color: var(--color-text-muted); }
.is-xl .project-empty-action {
  height: 32px;
  margin-top: 20px;
  padding: 0 14px;
  border-radius: var(--radius-button);
  background: var(--color-text);
  color: var(--color-bg);
  font-size: var(--text-base);
}
.is-xl .project-empty-action:hover { opacity: .88; text-decoration: none; }
</style>
