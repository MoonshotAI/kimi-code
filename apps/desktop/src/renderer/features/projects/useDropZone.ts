import { computed, ref, watch, type ComputedRef } from 'vue';

const DRAG_END_EVENTS = ['dragend', 'pointermove'] as const;
const WANTED_TYPES = new Set(['Files', 'text/uri-list', 'text/plain']);

export function useDropZone(onItems: (event: DragEvent) => void, enabled: () => boolean = () => true): {
  dropping: ComputedRef<boolean>;
  dropListeners: Record<'dragenter' | 'dragover' | 'dragleave' | 'drop', (event: DragEvent) => void>;
} {
  const depth = ref(0);
  const dropping = computed(() => depth.value > 0);

  function endDrag(): void {
    depth.value = 0;
  }
  watch(dropping, (now, _before, onCleanup) => {
    if (!now) return;
    for (const type of DRAG_END_EVENTS) document.addEventListener(type, endDrag, true);
    onCleanup(() => {
      for (const type of DRAG_END_EVENTS) document.removeEventListener(type, endDrag, true);
    });
  });

  return {
    dropping,
    dropListeners: {
      dragenter: (event) => {
        if (!enabled() || !event.dataTransfer?.types.some((type) => WANTED_TYPES.has(type))) return;
        event.preventDefault();
        depth.value += 1;
      },
      dragover: (event) => {
        if (!dropping.value) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      },
      dragleave: () => {
        depth.value = Math.max(0, depth.value - 1);
      },
      drop: (event) => {
        if (!dropping.value) return;
        event.preventDefault();
        event.stopPropagation();
        endDrag();
        onItems(event);
      },
    },
  };
}
