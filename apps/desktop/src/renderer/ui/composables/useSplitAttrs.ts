import { computed, useAttrs, type ComputedRef, type HTMLAttributes, type StyleValue } from 'vue';

export function useSplitAttrs(): {
  wrapperClass: ComputedRef<HTMLAttributes['class']>;
  wrapperStyle: ComputedRef<StyleValue>;
  controlAttrs: ComputedRef<Record<string, unknown>>;
} {
  const attrs = useAttrs();
  return {
    wrapperClass: computed(() => attrs.class as HTMLAttributes['class']),
    wrapperStyle: computed(() => attrs.style as StyleValue),
    controlAttrs: computed(() =>
      Object.fromEntries(Object.entries(attrs).filter(([key]) => key !== 'class' && key !== 'style')),
    ),
  };
}
