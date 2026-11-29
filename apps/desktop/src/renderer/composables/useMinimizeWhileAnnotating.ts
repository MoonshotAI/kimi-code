import { watch, type Ref } from 'vue';

export interface MinimizeWhileAnnotatingOptions {
  annotating: Ref<boolean>;
  enabled: () => boolean;
  minimized: () => boolean;
  minimize: () => void;
  restore: () => void;
}

export function useMinimizeWhileAnnotating(options: MinimizeWhileAnnotatingOptions): void {
  const { annotating, enabled, minimized, minimize, restore } = options;
  let minimizedForAnnotation = false;
  watch(annotating, (active) => {
    if (!enabled()) return;
    if (active) {
      if (minimized()) return;
      minimizedForAnnotation = true;
      minimize();
      return;
    }
    if (!minimizedForAnnotation) return;
    minimizedForAnnotation = false;
    if (minimized()) restore();
  });
}
