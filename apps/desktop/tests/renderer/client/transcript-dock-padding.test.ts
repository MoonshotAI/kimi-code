// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';
import type { ResizeEntryLike } from '../../../src/renderer/core/lib';

import { TRANSCRIPT_DOCK_FADE_PX, useTranscriptScroll } from '../../../src/renderer/client/composables/useTranscriptScroll';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
});

function mountTranscript(dockOverlaysContent: () => boolean) {
  const resizeCallbacks: ((entries: readonly ResizeEntryLike[]) => void)[] = [];
  const scroller = document.createElement('div');
  const wrap = document.createElement('div');
  scroller.append(wrap);
  const dock = document.createElement('div');
  app = createApp({
    setup() {
      const scroll = useTranscriptScroll({
        sessionId: () => 'session-1',
        dockOverlaysContent,
        controller: {
          createResizeObserver: (callback) => {
            resizeCallbacks.push(callback);
            return { observe: () => undefined, unobserve: () => undefined, disconnect: () => undefined };
          },
          requestFrame: (callback) => {
            callback();
            return 1;
          },
        },
      });
      scroll.bindScroller(scroller);
      scroll.bindDock(dock);
      return () => null;
    },
  });
  app.mount(document.createElement('div'));
  const measureDock = (height: number) => {
    const entry = { target: dock, contentRect: { width: 400, height }, borderBoxSize: [{ blockSize: height, inlineSize: 400 }] };
    for (const callback of resizeCallbacks) callback([entry as unknown as ResizeEntryLike]);
  };
  return { wrap, measureDock };
}

describe('transcript padding for the composer dock', () => {
  it('reserves room under the transcript when the dock overlays it', () => {
    const { wrap, measureDock } = mountTranscript(() => true);
    measureDock(120);
    expect(wrap.style.paddingBottom).toBe(`${120 + TRANSCRIPT_DOCK_FADE_PX}px`);
  });

  it('leaves no dock gap when the dock sits below the transcript, and restores it when the dock overlays again', async () => {
    const overlays = ref(false);
    const { wrap, measureDock } = mountTranscript(() => overlays.value);
    measureDock(120);
    expect(wrap.style.paddingBottom).toBe('');
    overlays.value = true;
    await nextTick();
    expect(wrap.style.paddingBottom).toBe(`${120 + TRANSCRIPT_DOCK_FADE_PX}px`);
    overlays.value = false;
    await nextTick();
    expect(wrap.style.paddingBottom).toBe('');
  });
});
