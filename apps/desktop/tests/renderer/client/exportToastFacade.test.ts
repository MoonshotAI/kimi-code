// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { dismissToastByKey, onToast, toast, type ToastEvent } from '../../../src/renderer/client/client/toast';
import { useSessionToasts } from '../../../src/renderer/client/composables/useSessionToasts';

const clientApiMock: Record<string, unknown> = {};
let events: ToastEvent[] = [];
const cleanups: Array<() => void> = [];
const exportResolvers: Array<() => void> = [];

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
  vi.useFakeTimers();
  events = [];
  cleanups.push(onToast((event) => events.push(event)));
  cleanups.push(useSessionToasts().observeActionToastDismiss());
});

afterEach(async () => {
  for (const settle of exportResolvers.splice(0)) settle();
  await vi.advanceTimersByTimeAsync(0);
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetClientApi();
  resetKimiClientDeps();

});

function deferredExport() {
  let resolveFn!: (value: { blob: Blob; fileName: string }) => void;
  let rejectFn!: (error: Error) => void;
  clientApiMock.exportSession = vi.fn(() => new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
    exportResolvers.push(() => resolve({ blob: new Blob(['zip']), fileName: 's1.zip' }));
  }));
  return {
    resolve: (value: { blob: Blob; fileName: string }) => resolveFn(value),
    reject: (error: Error) => rejectFn(error),
  };
}

describe('exportSessionWithToast', () => {
  it('shows completion when export finishes before the running delay', async () => {
    clientApiMock.exportSession = vi.fn(async () => ({ blob: new Blob(['zip']), fileName: 's1.zip' }));

    await useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['commands.export.done']);
  });

  it('replaces a visible running toast when a slow export completes', async () => {
    const { resolve: resolveExport } = deferredExport();

    const pending = useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual([
      'commands.export.started',
      'commands.export.done',
    ]);
  });

  it('does not replace newer direct toast feedback with delayed export states', async () => {
    let resolveExport!: (value: { blob: Blob; fileName: string }) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((resolve) => { resolveExport = resolve; }));

    const pending = useSessionToasts().exportSessionWithToast('s1');
    toast({ layout: 'bar', mode: 'replace', title: 'conversation.undone' });
    await vi.advanceTimersByTimeAsync(400);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['conversation.undone']);
  });

  it('does not show completion after the running toast is dismissed', async () => {
    let resolveExport!: (value: { blob: Blob; fileName: string }) => void;
    clientApiMock.exportSession = vi.fn(() => new Promise((resolve) => { resolveExport = resolve; }));

    const pending = useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    const running = events.find((event) => event.type === 'show' && event.options?.running);
    dismissToastByKey(running!.key!);
    resolveExport({ blob: new Blob(['zip']), fileName: 's1.zip' });
    await pending;

    const shown = events.filter((event) => event.type === 'show');
    expect(shown.map((event) => event.options?.title)).toEqual(['commands.export.started']);
  });

  it('dismisses the matching running toast when a slow export fails', async () => {
    const { reject: rejectExport } = deferredExport();

    const pending = useSessionToasts().exportSessionWithToast('s1');
    await vi.advanceTimersByTimeAsync(400);
    rejectExport(new Error('export failed'));
    await pending;

    const running = events.find((event) => event.type === 'show' && event.options?.running);
    expect(events).toContainEqual({ type: 'dismiss', key: running?.key });
  });
});
