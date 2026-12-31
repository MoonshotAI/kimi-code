import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

export function useAnimatedFoldBody(effectiveOpen: Ref<boolean>, open: Ref<boolean>) {
  const bodyMounted = ref(effectiveOpen.value);
  const bodyOpen = ref(effectiveOpen.value);
  const bodyStyle = ref<{ transition: 'none' }>();
  let unmountTimer: ReturnType<typeof setTimeout> | null = null;

  function foldOnCompletion() {
    open.value = false;
    if (!effectiveOpen.value) bodyStyle.value = { transition: 'none' };
  }

  watch(effectiveOpen, (now) => {
    if (now) {
      bodyStyle.value = undefined;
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

  return { bodyMounted, bodyOpen, bodyStyle, foldOnCompletion };
}
