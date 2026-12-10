import { watch } from 'vue';
import { useUiDocument } from './uiDocument';

const COMPOSITION_END_GUARD_MS = 100;

export function useImeComposition(): {
  handleCompositionStart: () => void;
  handleCompositionEnd: () => void;
  resetComposition: () => void;
  isComposingKeyEvent: (e: KeyboardEvent) => boolean;
} {
  let isComposingText = false;
  let compositionEndedAt = 0;

  function handleCompositionStart(): void {
    isComposingText = true;
    compositionEndedAt = 0;
  }

  function handleCompositionEnd(): void {
    isComposingText = false;
    compositionEndedAt = Date.now();
  }

  function resetComposition(): void {
    isComposingText = false;
    compositionEndedAt = 0;
  }

  function isComposingKeyEvent(e: KeyboardEvent): boolean {
    return (
      isComposingText ||
      e.isComposing ||
      // oxlint-disable-next-line typescript/no-deprecated -- Chromium/Safari IME composition still reports keyCode 229
      e.keyCode === 229 ||
      Date.now() - compositionEndedAt < COMPOSITION_END_GUARD_MS
    );
  }

  const uiDocument = useUiDocument();
  watch(() => typeof document === 'undefined' ? undefined : uiDocument.value, (eventDocument, _previous, onCleanup) => {
    const eventWindow = eventDocument?.defaultView ?? (typeof window === 'undefined' ? undefined : window);
    if (eventWindow === undefined) return;
    resetComposition();
    eventWindow.addEventListener('focusin', resetComposition, true);
    eventWindow.addEventListener('focusout', resetComposition, true);
    onCleanup(() => {
      eventWindow.removeEventListener('focusin', resetComposition, true);
      eventWindow.removeEventListener('focusout', resetComposition, true);
    });
  }, { immediate: true });

  return { handleCompositionStart, handleCompositionEnd, resetComposition, isComposingKeyEvent };
}
