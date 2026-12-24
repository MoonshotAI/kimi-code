import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { AppProjectThread } from '@moonshot-ai/app-core/api';
import { projectNewsStore } from '@moonshot-ai/app-client/stores';

export function useThreadSeen(
  thread: () => AppProjectThread | undefined,
  element: () => HTMLElement | null | undefined,
): void {
  const inView = ref(typeof IntersectionObserver === 'undefined');
  const pageVisible = ref(document.visibilityState === 'visible');
  let observer: IntersectionObserver | undefined;

  function onVisibility(): void {
    pageVisible.value = document.visibilityState === 'visible';
  }

  watch(element, (el) => {
    observer?.disconnect();
    if (!el || typeof IntersectionObserver === 'undefined') return;
    observer = new IntersectionObserver((entries) => {
      inView.value = entries.at(-1)?.isIntersecting === true;
    });
    observer.observe(el);
  }, { immediate: true, flush: 'post' });

  watch(
    [() => (inView.value && pageVisible.value ? thread()?.id : undefined), () => thread()?.lastTurn?.at],
    ([id, finishedAt]) => {
      if (id !== undefined) projectNewsStore().markSeen(id, finishedAt);
    },
    { immediate: true },
  );

  onMounted(() => document.addEventListener('visibilitychange', onVisibility));
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibility);
    observer?.disconnect();
  });
}
