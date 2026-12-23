// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import type { ToastEvent } from '../../../src/renderer/client/client/toast';

const clientApiMock: Record<string, unknown> = {};

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(clientApiMock as never));
  setKimiClientDeps({ t: (key) => key });
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
  clientApiMock.connectEvents = vi.fn(() => ({
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn(),
    close: vi.fn(),
  }));
  vi.stubGlobal('WebSocket', class {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const NativeURL = URL;
  vi.stubGlobal('URL', class extends NativeURL {
    static createObjectURL = vi.fn(() => 'blob:export');
    static revokeObjectURL = vi.fn();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetClientApi();
  resetKimiClientDeps();
});

async function freshFacade() {
  vi.resetModules();
  const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
  initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
  const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
  startKimiClient();
  const { dismissToastByKey, onToast, toast } = await import('../../../src/renderer/client/client/toast');
  const events: ToastEvent[] = [];
  const off = onToast((event) => events.push(event));
  return { client: useKimiWebClient(), hooks: await import('../../../src/renderer/client/composables'), dismissToastByKey, events, off, toast };
}

describe('exportSessionWithToast', () => {
  it('shows completion when export finishes before the running delay', async () => {
    clientApiMock.exportSession = vi.fn(async () => ({ blob: new Blob(['zip']), fileName: 's1.zip' }));
    const { hooks, events, off } = await freshFacade();
    vi.useFakeTimers();

    await hooks.useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    off();

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['commands.export.done']);
  });

  it('replaces a visible running toast when a slow export completes', async () => {
    let resolveExport!: (value: { blob: Blob; fileName: string }) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((resolve) => { resolveExport = resolve; }));
    const { hooks, events, off } = await freshFacade();
    vi.useFakeTimers();

    const pending = hooks.useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;
    off();

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual([
      'commands.export.started',
      'commands.export.done',
    ]);
  });

  it('does not replace newer direct toast feedback with delayed export states', async () => {
    let resolveExport!: (value: { blob: Blob; fileName: string }) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((resolve) => { resolveExport = resolve; }));
    const { hooks, events, off, toast } = await freshFacade();
    vi.useFakeTimers();

    const pending = hooks.useSessionToasts().exportSessionWithToast('s1');
    toast({ layout: 'bar', mode: 'replace', title: 'conversation.undone' });
    await vi.advanceTimersByTimeAsync(400);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;
    off();

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['conversation.undone']);
  });

  it('does not show completion after the running toast is dismissed', async () => {
    let resolveExport!: (value: { blob: Blob; fileName: string }) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((resolve) => { resolveExport = resolve; }));
    const { hooks, dismissToastByKey, events, off } = await freshFacade();
    vi.useFakeTimers();

    const pending = hooks.useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    const running = events.find((event) => event.type === 'show' && event.options?.running);
    dismissToastByKey(running!.key!);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;
    off();

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['commands.export.started']);
  });

  it('dismisses the matching running toast when a slow export fails', async () => {
    let rejectExport!: (error: Error) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((_, reject) => { rejectExport = reject; }));
    const { hooks, events, off } = await freshFacade();
    vi.useFakeTimers();

    const pending = hooks.useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    rejectExport(new Error('export failed'));
    await pending;
    off();

    const running = events.find((event) => event.type === 'show' && event.options?.running);
    expect(events).toContainEqual({ type: 'dismiss', key: running?.key });
  });
});
