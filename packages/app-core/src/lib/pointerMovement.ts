interface PointerState {
  previousX: number;
  previousY: number;
  x: number;
  y: number;
  armed: boolean;
}

const states = new WeakMap<Document, PointerState>();

export function ensurePointerTracking(eventDocument: Document | undefined = typeof document === 'undefined' ? undefined : document): void {
  if (eventDocument === undefined || states.has(eventDocument)) return;
  const state: PointerState = { previousX: -1, previousY: -1, x: -1, y: -1, armed: false };
  states.set(eventDocument, state);
  const invalidate = (): void => {
    state.previousX = -1;
    state.previousY = -1;
    state.x = -1;
    state.y = -1;
    state.armed = false;
  };
  eventDocument.addEventListener('pointermove', (event: PointerEvent) => {
    const hadBaseline = state.x >= 0;
    state.previousX = state.x;
    state.previousY = state.y;
    state.x = event.clientX;
    state.y = event.clientY;
    if (hadBaseline && (state.x !== state.previousX || state.y !== state.previousY)) state.armed = true;
  }, { capture: true, passive: true });
  (eventDocument.defaultView ?? window).addEventListener('blur', invalidate);
  eventDocument.documentElement.addEventListener('pointerleave', invalidate);
}

export function isSyntheticPointerMove(event: PointerEvent): boolean {
  const eventDocument = (event.target as Node | null)?.ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
  const state = eventDocument === undefined ? undefined : states.get(eventDocument);
  if (state?.armed !== true) return true;
  return event.clientX === state.previousX && event.clientY === state.previousY;
}

export function lastPointerPosition(eventDocument: Document | undefined = typeof document === 'undefined' ? undefined : document): { x: number; y: number } {
  const state = eventDocument === undefined ? undefined : states.get(eventDocument);
  return { x: state?.x ?? -1, y: state?.y ?? -1 };
}
