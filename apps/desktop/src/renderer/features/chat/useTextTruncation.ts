import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

export function useTextTruncation(targetEl: Ref<HTMLElement | null>) {
  const isTruncated = ref(false);
  let observer: ResizeObserver | null = null;

  function refreshTruncation(): void {
    const el = targetEl.value;
    const next = el !== null && el.scrollWidth > el.clientWidth + 1;
    if (isTruncated.value !== next) isTruncated.value = next;
  }

  watch(
    targetEl,
    (el, _prev, onCleanup) => {
      observer?.disconnect();
      observer = null;
      if (!el) {
        isTruncated.value = false;
        return;
      }
      refreshTruncation();
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(refreshTruncation);
        observer.observe(el);
      }
      onCleanup(() => {
        observer?.disconnect();
        observer = null;
      });
    },
    { immediate: true, flush: 'post' },
  );

  onBeforeUnmount(() => {
    observer?.disconnect();
    observer = null;
  });

  return { isTruncated, refreshTruncation };
}
