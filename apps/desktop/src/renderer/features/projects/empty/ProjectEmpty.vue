<script lang="ts">
import type { EmptyKind } from './figures';

export type ProjectEmptyKind = EmptyKind;

interface EmptyText {
  readonly text: string;
  readonly more?: string;
  readonly action?: string;
}

const CLEAR = 'projectEmpty.clearSearch';

const EMPTY: Record<ProjectEmptyKind, EmptyText> = {
  tower: { text: 'projectEmpty.tower', more: 'projectEmpty.towerMode', action: 'projectEmpty.newProject' },
  projects: { text: 'projectEmpty.projects', action: 'projectEmpty.newProject' },
  'projects-search': { text: 'projectEmpty.projectsSearch', action: CLEAR },
  threads: { text: 'projectEmpty.threads', action: 'projectEmpty.newThread' },
  search: { text: 'projectEmpty.search', action: CLEAR },
  'usage-search': { text: 'projectEmpty.search', action: CLEAR },
  'files-search': { text: 'projectEmpty.filesSearch', action: CLEAR },
  'worktrees-search': { text: 'projectEmpty.worktreesSearch', action: CLEAR },
  instructions: { text: 'projectEmpty.instructions', action: 'projectEmpty.writeInstructions' },
  files: { text: 'projectEmpty.files', action: 'projectEmpty.addFiles' },
  made: { text: 'projectEmpty.made' },
  roles: { text: 'projectEmpty.roles', action: 'projectEmpty.addRole' },
  memory: { text: 'projectEmpty.memory', action: 'projectEmpty.addNote' },
  worktrees: { text: 'projectEmpty.worktrees' },
  norepo: { text: 'projectEmpty.norepo', action: 'projectEmpty.createRepository' },
  usage: { text: 'projectEmpty.usage' },
  archive: { text: 'projectEmpty.archive' },
  folder: { text: 'projectEmpty.folder' },
};
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isMacosDesktop } from '../../../core/lib';
import { Icon, IconButton } from '../../../ui';
import EmptyFigure from './EmptyFigure.vue';
import { figureOf } from './figures';
import { useFigureMotion } from './figureMotion';

const props = withDefaults(
  defineProps<{
    kind: ProjectEmptyKind;
    size?: 'sm' | 'lg' | 'xl';
    query?: string;
    action?: string | false;
    busy?: boolean;
    boxed?: boolean;
  }>(),
  { size: 'sm', query: '', action: undefined },
);
const emit = defineEmits<{ act: []; dismiss: [] }>();
defineSlots<{ action?: (props: { label: string }) => unknown }>();

const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const { moving, onLoopEnd } = useFigureMotion(root, () => props.size === 'sm');

const empty = computed(() => EMPTY[props.kind]);
const figure = computed(() => figureOf(props.kind));
const isSearch = computed(() => figure.value === 'search');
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
    :class="[`is-${size}`, `is-${figure}`, { 'is-search': isSearch, 'is-boxed': boxed }]"
    :data-figure-area="boxed ? '' : undefined"
    :data-empty="kind"
    @animationiteration="onLoopEnd"
  >
    <EmptyFigure :kind="kind" :moving="moving" />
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
    <IconButton
      v-if="boxed"
      class="project-empty-dismiss"
      size="xs"
      :label="t('projectEmpty.dismiss')"
      :tooltip="t('projectEmpty.dismiss')"
      @click="emit('dismiss')"
    >
      <Icon name="close" size="sm" />
    </IconButton>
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

/* Every drawing fills x 4..92 of its 96px frame, so one inset lines it up with the title and keeps the gap even. */
.is-sm { --inset: 4px; flex-wrap: wrap; align-items: center; gap: 8px 18px; }
.is-sm > .project-figure { margin: 0 calc(-1 * var(--inset)); }
.is-sm > .project-empty-text { flex: 1 1 200px; }
.is-sm .project-empty-action { display: block; margin-top: 4px; }

.is-sm.is-boxed {
  --figure-behind: color-mix(in srgb, var(--color-text-strong) 7%, var(--color-sidebar-bg));
  position: relative;
  box-sizing: border-box;
  flex-flow: column nowrap;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 16px 14px 14px;
  border: 1px solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--figure-behind);
  text-align: center;
}
/* The drawing is symmetric in its frame; only its few pixels of air above and below are trimmed. */
.is-boxed > .project-figure { --figure-width: 2; width: 60px; height: 40px; margin: -3px 0 -2px; }
.is-boxed > .project-empty-text { flex: none; width: 100%; }
.is-boxed p { text-wrap: balance; }
.is-sm.is-boxed .project-empty-action { margin: 6px auto 0; }
.project-empty-dismiss { position: absolute; top: 6px; right: 6px; }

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
