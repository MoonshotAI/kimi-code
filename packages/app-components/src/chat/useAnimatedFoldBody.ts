import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

export function useAnimatedFoldBody(effectiveOpen: Ref<boolean>) {
  const bodyMounted = ref(effectiveOpen.value);
  const bodyOpen = ref(effectiveOpen.value);
  let unmountTimer: ReturnType<typeof setTimeout> | null = null;

  watch(effectiveOpen, (now) => {
    if (now) {
      if (unmountTimer !== null) {
        clearTimeout(unmountTimer);
        unmountTimer = null;
      }
      if (bodyMounted.value) {
        bodyOpen.value = true;
        return;
      }
      bodyMounted.value = true;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (effectiveOpen.value) bodyOpen.value = true;
        });
      });
      return;
    }
    bodyOpen.value = false;
    unmountTimer = setTimeout(() => {
      unmountTimer = null;
      bodyMounted.value = false;
    }, 200);
  });

  onBeforeUnmount(() => {
    if (unmountTimer !== null) {
      clearTimeout(unmountTimer);
      unmountTimer = null;
    }
  });

  return { bodyMounted, bodyOpen };
}
