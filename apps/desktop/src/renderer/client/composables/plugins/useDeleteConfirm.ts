import { computed, ref, watch, type Ref } from 'vue';

export function useDeleteConfirm<T>(
  busyOf: (entry: T) => boolean,
  onSettled?: (entry: T) => void,
) {
  const target = ref<T>() as Ref<T | undefined>;
  const busy = computed(() => target.value !== undefined && busyOf(target.value));
  let inFlight = false;

  watch(busy, (now) => {
    if (now) {
      inFlight = true;
      return;
    }
    if (!inFlight || target.value === undefined) return;
    inFlight = false;
    const settled = target.value;
    target.value = undefined;
    onSettled?.(settled);
  });

  function open(entry: T): void {
    target.value = entry;
  }

  function close(): void {
    if (!busy.value) target.value = undefined;
  }

  return { target, busy, open, close };
}
