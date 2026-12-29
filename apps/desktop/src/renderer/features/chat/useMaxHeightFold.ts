import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';

export function useMaxHeightFold(open: Ref<boolean>, innerEl: Ref<HTMLElement | null>): ComputedRef<{ maxHeight: string }> {
  const innerHeight = ref(0);
  let observer: ResizeObserver | null = null;

  watch(
    innerEl,
    (el) => {
      observer?.disconnect();
      observer = null;
      innerHeight.value = el ? el.offsetHeight : 0;
      if (el && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => {
          innerHeight.value = el.offsetHeight;
        });
        observer.observe(el);
      }
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    observer?.disconnect();
  });

  return computed(() => {
    const h = innerHeight.value || innerEl.value?.offsetHeight || 0;
    return { maxHeight: open.value ? `${h}px` : '0px' };
  });
}
