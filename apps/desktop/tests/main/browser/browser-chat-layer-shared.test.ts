import { describe, expect, it } from 'vitest';

import { asBrowserChatLayerEvent, asBrowserChatLayerUpdate } from '../../../src/shared/browser-chat-layer';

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
        origin: { x: 10, y: 20 },
        viewport: { width: 300, height: 400 },
        size: { width: 300, height: 400 },
        content: { width: 300, align: 'left' },
        frame: { left: 0, top: 0, width: 300, height: 400 },
      },
    };
    expect(asBrowserChatLayerUpdate(update)).toEqual(update);
    expect(asBrowserChatLayerUpdate({ ...update, url: 'https://example.com' })).toBeNull();
    expect(asBrowserChatLayerUpdate({ ...update, view: { ...update.view, mode: 'page' } })).toBeNull();
  });

  it('carries pointer positions as host page points', () => {
    expect(asBrowserChatLayerEvent({ type: 'pointer-end', x: 50, y: 40, cancelled: false }))
      .toEqual({ type: 'pointer-end', x: 50, y: 40, cancelled: false });
    expect(asBrowserChatLayerEvent({ type: 'pointer-move', screenX: 50, screenY: 40 })).toBeNull();
    expect(asBrowserChatLayerEvent({ type: 'pointer-end', x: 50, y: 40 })).toBeNull();
  });

  it('accepts the covered signal only with a boolean', () => {
    expect(asBrowserChatLayerEvent({ type: 'covered', covered: true })).toEqual({ type: 'covered', covered: true });
    expect(asBrowserChatLayerEvent({ type: 'covered' })).toBeNull();
  });
});
