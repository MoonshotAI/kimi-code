<script lang="ts">
import { ref } from 'vue';

/** One explanation shows at a time. */
const shownId = ref<string>();
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, TooltipBubble } from '../../ui';

defineOptions({ inheritAttrs: false });
defineProps<{ title: string; text: string }>();

const { t } = useI18n();
const id = useId();
const bubble = useTemplateRef<InstanceType<typeof TooltipBubble>>('bubble');
const button = useTemplateRef<InstanceType<typeof IconButton>>('button');
/** Takes no pointer events, so the bubble does not close by itself when the pointer or the focus leaves. */
const mark = useTemplateRef<HTMLElement>('mark');
const shown = computed(() => shownId.value === id);
/** Opened by a click or tap: it stays until the next one, Escape or a scroll. */
let kept = false;
let listeners: AbortController | undefined;

async function show(): Promise<void> {
  if (shown.value) return;
  shownId.value = id;
  await nextTick();
  bubble.value?.show();
}

function hide(): void {
  kept = false;
  if (shown.value) shownId.value = undefined;
}

function leave(): void {
  if (!kept) hide();
}

function onPointerenter(event: PointerEvent): void {
  if (event.pointerType !== 'touch') void show();
}

function onFocus(event: FocusEvent): void {
  if ((event.target as Element).matches(':focus-visible')) void show();
}

function onClick(): void {
  if (kept) {
    hide();
    return;
  }
  void show();
  kept = true;
}

function onPressOutside(event: Event): void {
  if (!(event.target instanceof Node && button.value?.el?.contains(event.target))) hide();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (kept) {
    event.preventDefault();
    event.stopPropagation();
  }
  hide();
}

function onScroll(event: Event): void {
  if (event.target instanceof Node && event.target.contains(mark.value)) hide();
}

watch(shown, (isShown) => {
  listeners?.abort();
  if (!isShown) {
    kept = false;
    return;
  }
  listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  document.addEventListener('pointerdown', onPressOutside, options);
  document.addEventListener('click', onPressOutside, options);
  document.addEventListener('keydown', onKeydown, options);
  document.addEventListener('scroll', onScroll, options);
}, { flush: 'sync' });

// The bubble closes by itself when a menu opens or the window changes its size.
watch(() => bubble.value?.open, (open) => {
  if (open === false) hide();
});

onBeforeUnmount(hide);
</script>

<template>
  <IconButton
    ref="button"
    v-bind="$attrs"
    class="section-info"
    size="inline"
    :label="t('projectDetails.aboutSection', { title })"
    :aria-describedby="id"
    @pointerenter="onPointerenter"
    @pointerleave="leave"
    @focus="onFocus"
    @blur="leave"
    @click="onClick"
  >
    <span ref="mark" class="section-info-mark"><Icon name="info" size="sm" /></span>
  </IconButton>
  <span :id="id" hidden>{{ text }}</span>
  <TooltipBubble ref="bubble" :target="shown ? mark : null" :text="text" :max-lines="12" />
</template>

<style scoped>
.section-info-mark { display: flex; pointer-events: none; }
.section-info .section-info-mark :deep(svg) { width: 14px; height: 14px; }
</style>
