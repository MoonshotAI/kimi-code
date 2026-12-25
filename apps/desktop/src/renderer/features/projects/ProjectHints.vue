<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { TooltipBubble } from '../../ui';
import { hintAround, hintForFocus, hintText } from './hints';

const bubble = useTemplateRef<InstanceType<typeof TooltipBubble>>('bubble');
const target = shallowRef<HTMLElement | null>(null);
const text = ref('');
let clicked: HTMLElement | null = null;

function point(el: HTMLElement | null): void {
  if (el === target.value) return;
  target.value = el;
  text.value = el === null ? '' : hintText(el);
}

function onPointerover(event: PointerEvent): void {
  const el = event.pointerType !== 'touch' && event.target instanceof Element ? hintAround(event.target) : null;
  if (el !== null && el === clicked) return;
  clicked = null;
  point(el);
}

async function onFocusin(event: FocusEvent): Promise<void> {
  if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
  const el = hintForFocus(event.target);
  point(el);
  if (el === null) return;
  await nextTick();
  if (target.value === el) bubble.value?.show();
}

function onFocusout(): void {
  point(null);
}

function onPress(): void {
  clicked = target.value ?? clicked;
  point(null);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') onPress();
}

function onScroll(event: Event): void {
  if (bubble.value?.open && event.target instanceof Node && event.target.contains(target.value)) point(null);
}

const changes = new MutationObserver(() => {
  const el = target.value;
  if (el === null) return;
  if (el.isConnected) text.value = hintText(el);
  else point(null);
});

watch(target, (el) => {
  changes.disconnect();
  if (el === null) return;
  changes.observe(document.body, { childList: true, subtree: true });
  changes.observe(el, { attributeFilter: ['data-hint'] });
});

const listeners = new AbortController();
onMounted(() => {
  const options = { capture: true, passive: true, signal: listeners.signal };
  document.addEventListener('pointerover', onPointerover, options);
  document.addEventListener('focusin', onFocusin, options);
  document.addEventListener('focusout', onFocusout, options);
  document.addEventListener('pointerdown', onPress, options);
  document.addEventListener('click', onPress, options);
  document.addEventListener('keydown', onKeydown, options);
  document.addEventListener('scroll', onScroll, options);
});
onBeforeUnmount(() => {
  listeners.abort();
  changes.disconnect();
});
</script>

<template>
  <TooltipBubble ref="bubble" :target="target" :text="text" :max-lines="12" />
</template>
