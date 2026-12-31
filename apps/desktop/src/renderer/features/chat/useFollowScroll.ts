import { watch, type Ref } from 'vue';

export function useFollowScroll(target: Ref<HTMLElement | null>) {
  let following = true;

  function onScroll(): void {
    const el = target.value;
    if (el) following = el.scrollHeight - el.scrollTop - el.clientHeight <= 16;
  }

  watch(
    target,
    (el, _prev, onCleanup) => {
      if (!el) return;
      el.addEventListener('scroll', onScroll, { passive: true });
      onCleanup(() => el.removeEventListener('scroll', onScroll));
    },
    { immediate: true, flush: 'post' },
  );

  function followToEnd(force = false): void {
    const el = target.value;
    if (!el || (!force && !following)) return;
    el.scrollTop = el.scrollHeight;
    following = true;
  }

  function resetToStart(): void {
    const el = target.value;
    if (!el) return;
    el.scrollTop = 0;
    following = false;
  }

  return { followToEnd, resetToStart };
}
