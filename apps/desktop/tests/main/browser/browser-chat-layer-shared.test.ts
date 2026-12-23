import { describe, expect, it } from 'vitest';

import { asBrowserChatLayerEvent, asBrowserChatLayerFavicons, asBrowserChatLayerUpdate, browserChatLayerFavicons } from '../../../src/shared/browser-chat-layer';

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
        parked: false,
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

  it('hands the layer only the favicons it can render, within the size limits', () => {
    const icons = browserChatLayerFavicons([
      { url: 'https://example.com/a', favicon: 'data:image/png;base64,AA' },
      { url: 'https://example.com/b' },
      { url: 'https://example.com/c', favicon: '' },
      { url: 'https://example.com/d', favicon: `data:image/png;base64,${'A'.repeat(300_000)}` },
    ]);
    expect(icons).toEqual([{ url: 'https://example.com/a', favicon: 'data:image/png;base64,AA' }]);
    expect(asBrowserChatLayerFavicons(icons)).toEqual(icons);
    expect(asBrowserChatLayerFavicons([{ url: 'https://example.com/a' }])).toBeNull();
  });

  it('keeps the newest favicons when the history holds more than the layer accepts', () => {
    const history = Array.from({ length: 250 }, (_, i) => ({ url: `https://example.com/${i}`, favicon: 'data:image/png;base64,AA' }));
    const icons = browserChatLayerFavicons(history);
    expect(icons).toHaveLength(200);
    expect(icons[0]?.url).toBe('https://example.com/0');
    expect(asBrowserChatLayerFavicons(icons)).toEqual(icons);
  });

  it('accepts the covered signal only with a boolean', () => {
    expect(asBrowserChatLayerEvent({ type: 'covered', covered: true })).toEqual({ type: 'covered', covered: true });
    expect(asBrowserChatLayerEvent({ type: 'covered' })).toBeNull();
  });
});
