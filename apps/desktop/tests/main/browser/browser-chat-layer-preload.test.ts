import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  expose: vi.fn(),
  send: vi.fn(),
  removeListener: vi.fn(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: mocks.expose },
  ipcRenderer: {
    send: mocks.send,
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
    expect(Object.keys(bridge).toSorted()).toEqual(['onCommand', 'onView', 'ready', 'send']);

    bridge.ready();
    bridge.send({ type: 'minimize' });
    bridge.send({ type: 'set-state', state: 'collapsed' });
    bridge.send({ type: 'set-state', state: 'hidden' });
    bridge.send({ type: 'pointer-move', screenX: 'a', screenY: 1 });
    bridge.send({ type: 'minimize', extra: true });
    bridge.send({ type: 'navigate', url: 'https://example.com' });
    bridge.send({ type: 'resize-start', screenX: 1, screenY: 2, handle: { x: 'left' } });
    expect(mocks.send.mock.calls).toEqual([
      ['kimi:browser-chat-layer-ready'],
      ['kimi:browser-chat-layer-event', { type: 'minimize' }],
      ['kimi:browser-chat-layer-event', { type: 'set-state', state: 'collapsed' }],
      ['kimi:browser-chat-layer-event', { type: 'resize-start', screenX: 1, screenY: 2, handle: { x: 'left' } }],
    ]);
  });

  it('delivers only valid view models and unsubscribes', async () => {
    await import('../../../src/main/browser/browser-chat-layer-preload');
    const bridge = mocks.expose.mock.calls[0]![1];
    const cb = vi.fn();
    const stop = bridge.onView(cb);
    const listener = mocks.listeners.get('kimi:browser-chat-layer-view')!;
    const valid = { mode: 'card', state: 'open', title: 'T', sessionId: 'session-1', running: true, handles: [{ x: 'left', y: 'top' }] };
    listener({}, valid);
    listener({}, { ...valid, mode: 'window' });
    listener({}, { ...valid, title: 'x'.repeat(513) });
    expect(cb.mock.calls).toEqual([[valid]]);
    stop();
    expect(mocks.removeListener).toHaveBeenCalledWith('kimi:browser-chat-layer-view', listener);
  });
});
