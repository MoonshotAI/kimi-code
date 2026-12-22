import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type CompositionHandler = () => void;

function stubDocument(): {
  fire: (type: 'compositionstart' | 'compositionend' | 'focusin' | 'focusout') => void;
  listenerCount: (type: string) => number;
} {
  const listeners = new Map<string, CompositionHandler[]>();
  vi.stubGlobal('document', {
    addEventListener: (type: string, fn: CompositionHandler) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
  });
  return {
    fire(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length;
    },
  };
}

function keyEvent(key: string, keyCode: number, init: { isComposing?: boolean; keyCode?: number } = {}): KeyboardEvent {
  // oxlint-disable-next-line typescript/no-deprecated -- exercises the legacy keyCode 229 IME fallback
  return { key, isComposing: false, keyCode, ...init } as KeyboardEvent;
}

function escapeKey(init: { isComposing?: boolean; keyCode?: number } = {}): KeyboardEvent {
  return keyEvent('Escape', 27, init);
}

function enterKey(init: { isComposing?: boolean; keyCode?: number } = {}): KeyboardEvent {
  return keyEvent('Enter', 13, init);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('isImeKeyEvent', () => {
  it('lets plain Escape and Enter through when no IME composition is active', async () => {
    stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    expect(isImeKeyEvent(escapeKey())).toBe(false);
    expect(isImeKeyEvent(enterKey())).toBe(false);
  });

  it('registers document listeners once without requiring callers to install a latch', async () => {
    const doc = stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    isImeKeyEvent(escapeKey());
    isImeKeyEvent(escapeKey());
    expect(doc.listenerCount('compositionstart')).toBe(1);
    expect(doc.listenerCount('compositionend')).toBe(1);
    expect(doc.listenerCount('focusin')).toBe(1);
    expect(doc.listenerCount('focusout')).toBe(1);
  });

  it('tracks composition that started before the first key event arrives', async () => {
    const doc = stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    doc.fire('compositionstart');
    expect(isImeKeyEvent(escapeKey())).toBe(true);
    expect(isImeKeyEvent(enterKey())).toBe(true);
  });

  it('installs lazily if the module was loaded before a document existed', async () => {
    vi.stubGlobal('document', undefined);
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    const doc = stubDocument();
    isImeKeyEvent(escapeKey());
    doc.fire('compositionstart');
    expect(isImeKeyEvent(enterKey())).toBe(true);
  });

  it('keeps claiming the candidate-confirming keydown within 100ms after compositionend', async () => {
    const doc = stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    doc.fire('compositionstart');
    doc.fire('compositionend');
    expect(isImeKeyEvent(enterKey())).toBe(true);
    vi.advanceTimersByTime(50);
    expect(isImeKeyEvent(escapeKey())).toBe(true);
    vi.advanceTimersByTime(100);
    expect(isImeKeyEvent(enterKey())).toBe(false);
  });

  it('self-heals on focusout and focusin when compositionend never arrives', async () => {
    const doc = stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    doc.fire('compositionstart');
    expect(isImeKeyEvent(escapeKey())).toBe(true);
    doc.fire('focusout');
    expect(isImeKeyEvent(escapeKey())).toBe(false);
    doc.fire('compositionstart');
    expect(isImeKeyEvent(escapeKey())).toBe(true);
    doc.fire('focusin');
    expect(isImeKeyEvent(escapeKey())).toBe(false);
  });

  it('recovers immediately when resetImeComposition is called', async () => {
    const doc = stubDocument();
    const { isImeKeyEvent, resetImeComposition } = await import('../../../src/renderer/ui/composables/imeComposition');
    doc.fire('compositionstart');
    expect(isImeKeyEvent(escapeKey())).toBe(true);
    resetImeComposition();
    expect(isImeKeyEvent(escapeKey())).toBe(false);
    vi.advanceTimersByTime(1);
    expect(isImeKeyEvent(escapeKey())).toBe(false);
  });

  it('claims keys on the event flags alone (isComposing / legacy keyCode 229)', async () => {
    stubDocument();
    const { isImeKeyEvent } = await import('../../../src/renderer/ui/composables/imeComposition');
    expect(isImeKeyEvent(escapeKey({ isComposing: true }))).toBe(true);
    expect(isImeKeyEvent(enterKey({ keyCode: 229 }))).toBe(true);
  });
});
