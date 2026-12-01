import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { armSideChatFocus } from '../../src/renderer/lib/sideChatFocus';

interface Registration {
  target: 'document' | 'window';
  type: string;
  listener: unknown;
  capture: boolean;
}

const TRACKED_TYPES = ['pointerdown', 'keydown', 'blur', 'visibilitychange'] as const;

function captureFlag(options: unknown): boolean {
  if (typeof options === 'boolean') return options;
  if (typeof options === 'object' && options !== null) {
    return (options as { capture?: boolean }).capture === true;
  }
  return false;
}

function trackListeners() {
  const added: Registration[] = [];
  const removed: Registration[] = [];
  const restore: Array<() => void> = [];
  const targets: Array<['document' | 'window', Document | Window]> = [
    ['document', document],
    ['window', window],
  ];
  for (const [name, target] of targets) {
    const originalAdd = target.addEventListener.bind(target);
    const originalRemove = target.removeEventListener.bind(target);
    target.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
      added.push({ target: name, type, listener, capture: captureFlag(options) });
      (originalAdd as (...args: unknown[]) => void)(type, listener, options);
    }) as typeof target.addEventListener;
    target.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
      removed.push({ target: name, type, listener, capture: captureFlag(options) });
      (originalRemove as (...args: unknown[]) => void)(type, listener, options);
    }) as typeof target.removeEventListener;
    restore.push(() => {
      target.addEventListener = originalAdd;
      target.removeEventListener = originalRemove;
    });
  }
  return { added, removed, restore: () => { for (const undo of restore) undo(); } };
}

function leftovers(added: Registration[], removed: Registration[]): Registration[] {
  return added.filter(
    (entry) =>
      !removed.some(
        (gone) =>
          gone.target === entry.target &&
          gone.type === entry.type &&
          gone.listener === entry.listener &&
          gone.capture === entry.capture,
      ),
  );
}

function armWithSpies(overrides: Partial<Parameters<typeof armSideChatFocus>[0]> = {}) {
  const onUserAction = vi.fn();
  const focus = vi.fn();
  const arm = armSideChatFocus({
    onUserAction,
    canFocus: () => true,
    focus,
    ...overrides,
  });
  return { arm, onUserAction, focus };
}

let tracker: ReturnType<typeof trackListeners> | null = null;

afterEach(() => {
  tracker?.restore();
  tracker = null;
});

describe('armSideChatFocus', () => {
  it('registers the four global listeners and drops every one of them on disarm', () => {
    tracker = trackListeners();
    const { arm, onUserAction } = armWithSpies();

    expect(tracker.added.map((entry) => `${entry.target}:${entry.type}`).sort()).toEqual([
      'document:keydown',
      'document:pointerdown',
      'document:visibilitychange',
      'window:blur',
    ]);

    arm.disarm();
    expect(leftovers(tracker.added, tracker.removed)).toEqual([]);

    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onUserAction).not.toHaveBeenCalled();
  });

  it('stays armed until it is settled, and reports the first user action', () => {
    tracker = trackListeners();
    const { arm, onUserAction } = armWithSpies();

    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(onUserAction).toHaveBeenCalledTimes(1);
    expect(arm.acted()).toBe(true);
    expect(leftovers(tracker.added, tracker.removed)).toHaveLength(4);
  });

  it('removes the listeners and focuses when the panel is ready', async () => {
    tracker = trackListeners();
    const { arm, focus } = armWithSpies();

    arm.focusWhenReady();
    expect(leftovers(tracker.added, tracker.removed)).toHaveLength(4);
    await nextTick();

    expect(leftovers(tracker.added, tracker.removed)).toEqual([]);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('removes the listeners without focusing when the window cannot take focus', async () => {
    tracker = trackListeners();
    const { arm, focus } = armWithSpies({ canFocus: () => false });

    arm.focusWhenReady();
    await nextTick();

    expect(leftovers(tracker.added, tracker.removed)).toEqual([]);
    expect(focus).not.toHaveBeenCalled();
  });

  it('is idempotent, so a double disarm or a late focusWhenReady cannot leak or refocus', async () => {
    tracker = trackListeners();
    const { arm, focus } = armWithSpies();

    arm.disarm();
    arm.disarm();
    arm.focusWhenReady();
    await nextTick();

    expect(tracker.removed).toHaveLength(4);
    expect(leftovers(tracker.added, tracker.removed)).toEqual([]);
    expect(focus).not.toHaveBeenCalled();
  });

  it('app.vue disarms on every path that never opens the side chat', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/renderer/App.vue', import.meta.url)),
      'utf8',
    );
    const start = source.indexOf('function toggleBtwPanel');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n}\n', start));
    const disarms = body.match(/sideChatFocus\.disarm\(\)/g) ?? [];
    expect(disarms.length).toBeGreaterThanOrEqual(3);
    expect(body).toContain('void pending.then(');
    expect(body.match(/\.catch\(/g) ?? []).toHaveLength(2);
  });

  it('keeps the tracked listener types in sync with the component', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../src/renderer/lib/sideChatFocus.ts', import.meta.url)),
      'utf8',
    );
    for (const type of TRACKED_TYPES) {
      expect(source).toContain(`addEventListener('${type}'`);
      expect(source).toContain(`removeEventListener('${type}'`);
    }
  });
});
