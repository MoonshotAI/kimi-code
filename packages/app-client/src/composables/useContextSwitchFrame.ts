import { onScopeDispose, ref, watch, type Ref, type WatchSource } from 'vue';

export function useContextSwitchFrame(context: WatchSource<unknown>): Ref<boolean> {
  const switching = ref(false);
  let frame: number | undefined;

  watch(context, () => {
    switching.value = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = undefined;
        switching.value = false;
      });
    });
  }, { flush: 'sync' });

  onScopeDispose(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  });

  return switching;
}
