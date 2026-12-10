
interface CompositionState { composing: boolean; endedAt: number }
const states = new WeakMap<Document, CompositionState>();

const COMPOSITION_END_GUARD_MS = 100;

export function installImeCompositionLatch(eventDocument: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
  if (eventDocument === undefined || states.has(eventDocument)) return;
  const state: CompositionState = { composing: false, endedAt: 0 };
  states.set(eventDocument, state);
  const reset = (): void => { state.composing = false; state.endedAt = 0; };
  eventDocument.addEventListener('compositionstart', () => { state.composing = true; state.endedAt = 0; }, true);
  eventDocument.addEventListener('compositionend', () => { state.composing = false; state.endedAt = Date.now(); }, true);
  eventDocument.addEventListener('focusin', reset, true);
  eventDocument.addEventListener('focusout', reset, true);
}

export function isImeKeyEvent(event: KeyboardEvent): boolean {
  const eventDocument = (event.target as Node | null)?.ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
  const state = eventDocument === undefined ? undefined : states.get(eventDocument);
  return (
    state?.composing === true ||
    event.isComposing ||
    // oxlint-disable-next-line typescript/no-deprecated -- Chromium/Safari IME composition still reports keyCode 229
    event.keyCode === 229 ||
    Date.now() - (state?.endedAt ?? 0) < COMPOSITION_END_GUARD_MS
  );
}
