<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Tooltip from './Tooltip.vue';

type Placement = 'top' | 'bottom' | 'left' | 'right';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    text: string;
    placement?: Placement;
    maxWidth?: number;
    maxLines?: number;
  }>(),
  {
    placement: 'top',
    maxWidth: 280,
    maxLines: 6,
  },
);

const contentEl = ref<HTMLElement | null>(null);
const overflowed = ref(false);
const fontSet = typeof document === 'undefined' ? undefined : document.fonts;

function syncOverflow(): void {
  const el = contentEl.value;
  overflowed.value = el !== null && el.isConnected && el.scrollWidth > el.clientWidth;
}

watch(
  contentEl,
  (el, _, onCleanup) => {
    void nextTick(syncOverflow);
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncOverflow);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  },
  { immediate: true, flush: 'post' },
);

watch(
  () => props.text,
  () => {
    void nextTick(syncOverflow);
  },
  { flush: 'post' },
);

if (fontSet) {
  void fontSet.ready.then(syncOverflow);
  fontSet.addEventListener('loadingdone', syncOverflow);
}

onBeforeUnmount(() => {
  fontSet?.removeEventListener('loadingdone', syncOverflow);
});
</script>

<template>
  <Tooltip :text="overflowed ? text : null" :placement="placement" :max-width="maxWidth" :max-lines="maxLines">
    <span ref="contentEl" v-bind="$attrs" class="ui-overflow-tip"><slot /></span>
  </Tooltip>
</template>

<style scoped>
.ui-overflow-tip {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
