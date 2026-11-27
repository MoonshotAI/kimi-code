import { describe, expect, it } from 'vitest';

import {
  asBrowserChatLayerUpdate,
  scaleBrowserChatLayerEvent,
} from '../../../src/shared/browser-chat-layer';

describe('browser chat layer contract', () => {
  it('accepts a well-formed update and rejects unknown fields', () => {
    const update = {
      visible: true,
      bounds: { x: 10, y: 20, width: 300, height: 400 },
      view: {
        mode: 'button',
        state: 'collapsed',
        title: '',
        sessionId: '',
        session: null,
        running: false,
        handles: [],
        frame: { left: 0, top: 0, width: 300, height: 400 },
      },
    };
    expect(asBrowserChatLayerUpdate(update)).toEqual(update);
    expect(asBrowserChatLayerUpdate({ ...update, url: 'https://example.com' })).toBeNull();
    expect(asBrowserChatLayerUpdate({ ...update, view: { ...update.view, mode: 'page' } })).toBeNull();
  });

  it('converts pointer coordinates to host CSS pixels and leaves other events alone', () => {
    expect(scaleBrowserChatLayerEvent({ type: 'drag-start', screenX: 300, screenY: 150, offsetX: 12, offsetY: 8 }, 1.5))
      .toEqual({ type: 'drag-start', screenX: 200, screenY: 100, offsetX: 12, offsetY: 8 });
    expect(scaleBrowserChatLayerEvent({ type: 'pointer-end', screenX: 50, screenY: 40 }, 2))
      .toEqual({ type: 'pointer-end', screenX: 25, screenY: 20 });
    expect(scaleBrowserChatLayerEvent({ type: 'content-height', height: 90 }, 2))
      .toEqual({ type: 'content-height', height: 90 });
    expect(scaleBrowserChatLayerEvent({ type: 'session-action', action: 'pin' }, 2))
      .toEqual({ type: 'session-action', action: 'pin' });
    expect(scaleBrowserChatLayerEvent({ type: 'overlay', open: true }, 2)).toEqual({ type: 'overlay', open: true });
  });
});
