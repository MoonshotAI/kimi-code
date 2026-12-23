import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  expose: vi.fn(),
  send: vi.fn(),
  invoke: vi.fn(),
  removeListener: vi.fn(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mocks.expose },
  ipcRenderer: {
    send: mocks.send,
    invoke: mocks.invoke,
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      mocks.listeners.set(channel, listener);
    }),
    removeListener: mocks.removeListener,
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.listeners.clear();
});

describe('browser chat layer preload', () => {
  it('exposes only the chat layer bridge and drops malformed events', async () => {
    await import('../../../src/main/browser/browser-chat-layer-preload');
    expect(mocks.expose).toHaveBeenCalledOnce();
    const [name, bridge] = mocks.expose.mock.calls[0]!;
    expect(name).toBe('kimiChatLayer');
    expect(Object.keys(bridge).toSorted()).toEqual(['favicons', 'onCommand', 'onView', 'ready', 'send']);

    bridge.ready();
    bridge.send({ type: 'minimize' });
    bridge.send({ type: 'set-state', state: 'collapsed' });
    bridge.send({ type: 'set-state', state: 'hidden' });
    bridge.send({ type: 'pointer-move', x: 'a', y: 1 });
    bridge.send({ type: 'minimize', extra: true });
    bridge.send({ type: 'navigate', url: 'https://example.com' });
    bridge.send({ type: 'resize-start', x: 1, y: 2, handle: { x: 'left' } });
    bridge.send({ type: 'session-action', action: 'pin' });
    bridge.send({ type: 'session-action', action: 'rename' });
    bridge.send({ type: 'session-rename', title: 'Renamed' });
    bridge.send({ type: 'menu-open', open: true });
    expect(mocks.send.mock.calls).toEqual([
      ['kimi:browser-chat-layer-ready'],
      ['kimi:browser-chat-layer-event', { type: 'minimize' }],
      ['kimi:browser-chat-layer-event', { type: 'set-state', state: 'collapsed' }],
      ['kimi:browser-chat-layer-event', { type: 'resize-start', x: 1, y: 2, handle: { x: 'left' } }],
      ['kimi:browser-chat-layer-event', { type: 'session-action', action: 'pin' }],
      ['kimi:browser-chat-layer-event', { type: 'session-rename', title: 'Renamed' }],
      ['kimi:browser-chat-layer-event', { type: 'menu-open', open: true }],
    ]);
  });

  it('reads favicons for the transcript and drops a malformed answer', async () => {
    await import('../../../src/main/browser/browser-chat-layer-preload');
    const bridge = mocks.expose.mock.calls[0]![1];
    const icons = [{ url: 'https://example.com/a', favicon: 'data:image/png;base64,AA' }];
    mocks.invoke.mockResolvedValueOnce(icons);
    await expect(bridge.favicons()).resolves.toEqual(icons);
    expect(mocks.invoke).toHaveBeenLastCalledWith('kimi:browser-chat-layer-favicons');
    mocks.invoke.mockResolvedValueOnce([{ url: 'https://example.com/a', favicon: 1 }]);
    await expect(bridge.favicons()).resolves.toEqual([]);
  });

  it('delivers only valid view models and unsubscribes', async () => {
    await import('../../../src/main/browser/browser-chat-layer-preload');
    const bridge = mocks.expose.mock.calls[0]![1];
    const cb = vi.fn();
    const stop = bridge.onView(cb);
    const listener = mocks.listeners.get('kimi:browser-chat-layer-view')!;
    const valid = {
      mode: 'card',
      state: 'open',
      title: 'T',
      sessionId: 'session-1',
      session: { id: 'session-1', title: 'T', pinned: true, unread: false, stateTag: 'open' },
      running: true,
      handles: [{ x: 'left', y: 'top' }],
      origin: { x: 0, y: 0 },
      viewport: { width: 400, height: 500 },
      size: { width: 400, height: 500 },
      content: { width: 400, align: 'right' },
      frame: { left: 0, top: 0, width: 400, height: 500 },
      parked: false,
    };
    listener({}, valid);
    listener({}, { ...valid, mode: 'window' });
    listener({}, { ...valid, title: 'x'.repeat(513) });
    listener({}, { ...valid, session: { ...valid.session, stateTag: 'archived' } });
    listener({}, { ...valid, frame: undefined });
    expect(cb.mock.calls).toEqual([[valid]]);
    stop();
    expect(mocks.removeListener).toHaveBeenCalledWith('kimi:browser-chat-layer-view', listener);
  });
});
