import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import type { Element, ListenerOptions } from '@moonshot-ai/pi-tui/dom';
import { expect } from 'vitest';

import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

export interface LifecycleLeakSnapshot {
  readonly activeTimeouts: number;
  readonly activeIntervals: number;
  readonly activeAnimationFrames: number;
  readonly documentListeners: number;
  readonly rootListeners: number;
}

export async function inspectComponentLifecycle(
  create: (screen: TuiDomScreen) => Element,
): Promise<{
  readonly afterFirstUnmount: LifecycleLeakSnapshot;
  readonly afterSecondUnmount: LifecycleLeakSnapshot;
}> {
  const vt = new VirtualTerminal(80, 24);
  const screen = new TuiDomScreen(vt);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.start();
  screen.renderNow();
  await vt.flush();

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const activeTimeouts = new Set<unknown>();
  const activeIntervals = new Set<unknown>();
  const activeRafs = new Set<number>();
  const docListeners = new Set<string>();
  const rootListeners = new Set<string>();
  let listenerSeq = 0;

  const origDocAdd = screen.document.addEventListener.bind(screen.document);
  const origDocRemove = screen.document.removeEventListener.bind(screen.document);
  const origRootAdd = screen.document.root.addEventListener.bind(screen.document.root);
  const origRootRemove = screen.document.root.removeEventListener.bind(screen.document.root);

  const trackedListeners = new WeakMap<object, Map<string, string>>();
  const keyFor = (type: string, fn: object, capture: boolean): string => {
    let byKey = trackedListeners.get(fn);
    if (byKey === undefined) {
      byKey = new Map();
      trackedListeners.set(fn, byKey);
    }
    const mapKey = `${type}:${String(capture)}`;
    let token = byKey.get(mapKey);
    if (token === undefined) {
      listenerSeq += 1;
      token = `${mapKey}#${String(listenerSeq)}`;
      byKey.set(mapKey, token);
    }
    return token;
  };

  let tracking = false;

  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (!tracking) {
      return origSetTimeout(callback, ms, ...args);
    }
    const handle: unknown = origSetTimeout(
      (...cbArgs: unknown[]) => {
        activeTimeouts.delete(handle);
        callback(...cbArgs);
      },
      ms,
      ...args,
    );
    activeTimeouts.add(handle);
    return handle as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    activeTimeouts.delete(handle);
    origClearTimeout(handle);
  }) as typeof clearTimeout;

  globalThis.setInterval = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle: unknown = origSetInterval(callback, ms, ...args);
    if (tracking) {
      activeIntervals.add(handle);
    }
    return handle as ReturnType<typeof setInterval>;
  }) as typeof setInterval;

  globalThis.clearInterval = ((handle?: ReturnType<typeof setInterval>) => {
    activeIntervals.delete(handle);
    origClearInterval(handle);
  }) as typeof clearInterval;

  globalThis.requestAnimationFrame = (callback: (time: number) => void): number => {
    if (!tracking) {
      return origRaf(callback);
    }
    const id = origRaf((time) => {
      activeRafs.delete(id);
      callback(time);
    });
    activeRafs.add(id);
    return id;
  };

  globalThis.cancelAnimationFrame = (id: number): void => {
    activeRafs.delete(id);
    origCancelRaf(id);
  };

  const onceWrappers = new WeakMap<object, Map<string, (event: never) => void>>();
  const wrapAdd = <TFn>(targetId: 'doc' | 'root', origAdd: TFn, bucket: Set<string>): TFn =>
    ((type: string, listener: (event: never) => void, options?: ListenerOptions) => {
      const capture = options?.capture ?? false;
      const token = keyFor(type, listener, capture);
      let registered = listener;
      if (tracking && options?.signal?.aborted !== true) {
        bucket.add(token);
        options?.signal?.addEventListener(
          'abort',
          () => {
            bucket.delete(token);
          },
          { once: true },
        );
        if (options?.once === true) {
          const mapKey = `${targetId}:${type}:${String(capture)}`;
          let byKey = onceWrappers.get(listener);
          if (byKey === undefined) {
            byKey = new Map();
            onceWrappers.set(listener, byKey);
          }
          const existing = byKey.get(mapKey);
          if (existing !== undefined) {
            registered = existing;
          } else {
            registered = (event: never) => {
              bucket.delete(token);
              byKey.delete(mapKey);
              listener(event);
            };
            byKey.set(mapKey, registered);
          }
        }
      }
      (origAdd as (t: string, l: (e: never) => void, o?: ListenerOptions) => void)(
        type,
        registered,
        options,
      );
    }) as TFn;

  const wrapRemove = <TFn>(targetId: 'doc' | 'root', origRemove: TFn, bucket: Set<string>): TFn =>
    ((type: string, listener: (event: never) => void, options?: { readonly capture?: boolean }) => {
      const capture = options?.capture ?? false;
      const token = keyFor(type, listener, capture);
      bucket.delete(token);
      const mapKey = `${targetId}:${type}:${String(capture)}`;
      const byKey = onceWrappers.get(listener);
      const wrapped = byKey?.get(mapKey);
      if (wrapped !== undefined) {
        byKey?.delete(mapKey);
      }
      (origRemove as (t: string, l: (e: never) => void, o?: { readonly capture?: boolean }) => void)(
        type,
        wrapped ?? listener,
        options,
      );
    }) as TFn;

  screen.document.addEventListener = wrapAdd('doc', origDocAdd, docListeners);
  screen.document.removeEventListener = wrapRemove('doc', origDocRemove, docListeners);
  screen.document.root.addEventListener = wrapAdd('root', origRootAdd, rootListeners);
  screen.document.root.removeEventListener = wrapRemove('root', origRootRemove, rootListeners);

  const snapshot = (): LifecycleLeakSnapshot => ({
    activeTimeouts: activeTimeouts.size,
    activeIntervals: activeIntervals.size,
    activeAnimationFrames: activeRafs.size,
    documentListeners: docListeners.size,
    rootListeners: rootListeners.size,
  });

  const renderUntracked = async (): Promise<void> => {
    tracking = false;
    screen.renderNow();
    await vt.flush();
    tracking = true;
  };

  try {
    tracking = true;
    const element = create(screen);
    screen.document.root.append(element);
    await renderUntracked();

    element.remove();
    await renderUntracked();
    const afterFirstUnmount = snapshot();

    screen.document.root.append(element);
    await renderUntracked();

    element.remove();
    await renderUntracked();
    const afterSecondUnmount = snapshot();

    return { afterFirstUnmount, afterSecondUnmount };
  } finally {
    tracking = false;
    for (const handle of activeTimeouts) {
      origClearTimeout(handle as ReturnType<typeof setTimeout>);
    }
    for (const handle of activeIntervals) {
      origClearInterval(handle as ReturnType<typeof setInterval>);
    }
    for (const id of activeRafs) {
      origCancelRaf(id);
    }
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    screen.document.addEventListener = origDocAdd;
    screen.document.removeEventListener = origDocRemove;
    screen.document.root.addEventListener = origRootAdd;
    screen.document.root.removeEventListener = origRootRemove;
    screen.stop();
  }
}

export async function expectCleanComponentLifecycle(
  create: (screen: TuiDomScreen) => Element,
): Promise<void> {
  const ZERO: LifecycleLeakSnapshot = {
    activeTimeouts: 0,
    activeIntervals: 0,
    activeAnimationFrames: 0,
    documentListeners: 0,
    rootListeners: 0,
  };
  const { afterFirstUnmount, afterSecondUnmount } = await inspectComponentLifecycle(create);
  expect(afterFirstUnmount).toEqual(ZERO);
  expect(afterSecondUnmount).toEqual(ZERO);
}
