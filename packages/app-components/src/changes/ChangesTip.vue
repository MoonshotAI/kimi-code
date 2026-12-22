<script setup lang="ts">
import { ref, watch } from 'vue';
import { TooltipBubble } from '@moonshot-ai/app-ui';

const props = defineProps<{ root: HTMLElement | undefined }>();

const target = ref<HTMLElement | null>(null);
const text = ref('');

function isCut(el: HTMLElement): boolean {
  return [el, ...el.querySelectorAll<HTMLElement>('*')].some(
    (part) => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).textOverflow === 'ellipsis',
  ) || [...el.querySelectorAll('[data-tip-part]')].some((part) => part.getClientRects().length === 0);
}

function onPointerover(event: PointerEvent): void {
  const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null;
  if (el === target.value) return;
  const wanted = el !== null && (el.dataset.tipWhen !== 'cut' || isCut(el));
  target.value = wanted ? el : null;
  text.value = wanted ? el.dataset.tip ?? '' : '';
}

watch(() => props.root, (root, _previous, onCleanup) => {
  root?.addEventListener('pointerover', onPointerover);
  onCleanup(() => root?.removeEventListener('pointerover', onPointerover));
}, { immediate: true });
</script>

<template>
  <TooltipBubble :target="target" :text="text" />
</template>
