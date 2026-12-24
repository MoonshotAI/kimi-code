<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel, AppProjectRoleModel } from '@moonshot-ai/app-core/api';
import { hasOwnRange, rangeOf, rangeText, thinkingLevels } from './roleModels';
import { levelText } from './settings/format';

type End = 'from' | 'to';

const WIDTH = 132;
const KNOB = 18;

const props = defineProps<{ entry: AppProjectRoleModel; model?: AppModel; name: string }>();
const emit = defineEmits<{ change: [range: { from: string; to: string }] }>();

const { t } = useI18n();
const track = ref<HTMLElement | null>(null);
const levels = computed(() => thinkingLevels(props.model));
const range = computed(() => rangeOf(props.entry, props.model));
const text = computed(() => rangeText(t, props.entry, props.model));
const spoken = computed(() => rangeText(t, props.entry, props.model, true));

const at = (level: number): number => KNOB / 2 + (level * (WIDTH - KNOB)) / (levels.value.length - 1);
const fill = computed(() => ({
  left: `${at(range.value.from) - KNOB / 2}px`,
  width: `${at(range.value.to) - at(range.value.from) + KNOB}px`,
}));

function put(end: End, wanted: number): void {
  const level = Math.max(0, Math.min(levels.value.length - 1, wanted));
  const { from, to } = range.value;
  const next = end === 'from' ? { from: level, to: Math.max(level, to) } : { from: Math.min(level, from), to: level };
  if (hasOwnRange(props.entry) && next.from === from && next.to === to) return;
  emit('change', { from: levels.value[next.from]!, to: levels.value[next.to]! });
}

function onKeydown(event: KeyboardEvent, end: End): void {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
  let level: number;
  if (event.key === 'Home') level = 0;
  else if (event.key === 'End') level = levels.value.length - 1;
  else if (event.key in steps) level = range.value[end] + steps[event.key]!;
  else return;
  event.preventDefault();
  put(end, level);
}

let dragged: { pointer: number; end?: End } | undefined;

function follow(event: PointerEvent): void {
  if (dragged === undefined || dragged.pointer !== event.pointerId || track.value === null) return;
  const box = track.value.getBoundingClientRect();
  const scale = box.width === 0 ? 1 : box.width / WIDTH;
  const along = ((event.clientX - box.left) / scale - KNOB / 2) / (WIDTH - KNOB);
  const level = Math.max(0, Math.min(levels.value.length - 1, Math.round(along * (levels.value.length - 1))));
  const { from, to } = range.value;
  dragged.end ??= level < from || (from !== to && level - from < to - level) ? 'from' : level > to || from !== to ? 'to' : undefined;
  if (dragged.end !== undefined) put(dragged.end, level);
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary) return;
  dragged = { pointer: event.pointerId };
  track.value?.setPointerCapture?.(event.pointerId);
  follow(event);
}

function onPointerEnd(event: PointerEvent): void {
  if (dragged?.pointer === event.pointerId) dragged = undefined;
}
</script>

<template>
  <span v-if="levels.length === 0" class="tr-none">{{ text }}</span>
  <span v-else class="tr" role="group" :aria-label="spoken">
    <span class="tr-text" aria-hidden="true">{{ text }}</span>
    <span
      ref="track"
      class="tr-track"
      :title="levels.map((level) => levelText(t, level)).join(' · ')"
      @pointerdown="onPointerDown"
      @pointermove="follow"
      @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd"
    >
      <i v-for="(level, index) in levels" :key="level" class="tr-dot" :style="{ left: `${at(index)}px` }" />
      <span class="tr-fill" :style="fill">
        <span
          v-for="end in (['from', 'to'] as const)"
          :key="end"
          class="tr-knob"
          :class="`is-${end}`"
          role="slider"
          tabindex="0"
          :data-end="end"
          :aria-label="t(end === 'from' ? 'projectDetails.roleModels.least' : 'projectDetails.roleModels.most', { model: name })"
          aria-valuemin="0"
          :aria-valuemax="levels.length - 1"
          :aria-valuenow="range[end]"
          :aria-valuetext="levelText(t, levels[range[end]]!)"
          @keydown="onKeydown($event, end)"
        />
      </span>
    </span>
  </span>
</template>

<style scoped>
.tr { display: flex; align-items: center; gap: 14px; }
.tr-text { text-align: right; color: var(--color-text-muted); white-space: nowrap; }
.tr-none { color: var(--color-text-faint); white-space: nowrap; }
.tr-track {
  position: relative;
  flex: none;
  width: 132px;
  height: 18px;
  border-radius: 9px;
  background: var(--color-fill-2);
  cursor: pointer;
  touch-action: none;
}
.tr-track::before { content: ''; position: absolute; inset: -8px 0; }
.tr-dot {
  position: absolute;
  top: 7px;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 50%;
  background: var(--color-text-quaternary);
}
.tr-fill { position: absolute; top: 0; height: 18px; border-radius: 9px; background: var(--color-accent); }
.tr-knob {
  position: absolute;
  top: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--color-text-on-accent);
  box-shadow: var(--shadow-xs);
}
.tr-knob.is-from { left: 2px; }
.tr-knob.is-to { right: 2px; }
.tr-knob:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 3px; }
</style>
