import { Box, TuiEvent, type TuiDocument } from '@moonshot-ai/pi-tui/dom';
import { describe, expect, it } from 'vitest';

import { Button, Switch, Tabs, Toggle } from '#/tui/components/ui';

import {
  expectCleanComponentLifecycle,
  inspectComponentLifecycle,
} from '../helpers/component-lifecycle';

class FiredOnceListenerBox extends Box {
  override connectedCallback(): void {
    const handler = () => {};
    const doc = this.ownerDocument;
    if (doc === null) {
      return;
    }
    const rootAsTarget = doc.root as unknown as Pick<
      TuiDocument,
      'addEventListener' | 'dispatchEvent'
    >;
    doc.addEventListener('selectionchange', handler, { once: true });
    rootAsTarget.addEventListener('selectionchange', handler, { once: true });
    doc.dispatchEvent(
      new TuiEvent<TuiDocument, TuiDocument, 'selectionchange'>('selectionchange'),
    );
    rootAsTarget.dispatchEvent(
      new TuiEvent<TuiDocument, TuiDocument, 'selectionchange'>('selectionchange'),
    );
  }
}

class WellBehavedAnimatedBox extends Box {
  #abort: AbortController | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #rafId: number | null = null;

  override connectedCallback(): void {
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    this.ownerDocument?.addEventListener('selectionchange', () => {}, { signal });
    this.ownerDocument?.root.addEventListener('keydown', () => {}, { signal });
    this.#timer = setTimeout(() => {}, 5000);
    this.#rafId = requestAnimationFrame(() => {});
  }

  override disconnectedCallback(): void {
    this.#abort?.abort();
    this.#abort = null;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
  }
}

class LeakyBox extends Box {
  override connectedCallback(): void {
    this.ownerDocument?.addEventListener('selectionchange', () => {});
    this.ownerDocument?.root.addEventListener('keydown', () => {});
    setTimeout(() => {}, 5000);
    setInterval(() => {}, 5000);
    requestAnimationFrame(() => {});
  }
}

describe('universal DOM component mount/unmount leak harness', () => {
  it('detects leaked timers, intervals, animation frames, and document listeners', async () => {
    const { afterFirstUnmount } = await inspectComponentLifecycle(() => new LeakyBox());
    expect(afterFirstUnmount).toEqual({
      activeTimeouts: 1,
      activeIntervals: 1,
      activeAnimationFrames: 1,
      documentListeners: 1,
      rootListeners: 1,
    });
  });

  it('passes when timers, animation frames, and document listeners clean up on disconnect and re-connect', async () => {
    await expectCleanComponentLifecycle(() => new WellBehavedAnimatedBox());
    await expectCleanComponentLifecycle(() => new FiredOnceListenerBox());
  });

  it.each([
    { name: 'Button', create: () => new Button({ label: 'Run' }) },
    { name: 'Toggle', create: () => new Toggle({ label: 'Pin', pressed: true }) },
    { name: 'Switch', create: () => new Switch({ checked: true }) },
    {
      name: 'Tabs',
      create: () =>
        new Tabs({
          items: [
            { value: 'all', label: 'All' },
            { value: 'kimi', label: 'Kimi Code' },
          ],
          value: 'all',
        }),
    },
  ])('$name leaves no timers, animation frames, or document listeners after remove() and re-mount', async ({ create }) => {
    await expectCleanComponentLifecycle(create);
  });
});
