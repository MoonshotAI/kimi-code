// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest';
import { nextTick } from 'vue';
import {
  initClientApi, onToast, resetClientApi, resetKimiClientDeps, setKimiClientDeps,
  setSessionLifecycleHandlers, startKimiClient, type ToastEvent,
} from '../../../src/renderer/client/client';
import { useSessionToasts } from '../../../src/renderer/client/composables';
import { appSession, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { BatchSessionResponse, KimiWebApi } from '../../../src/renderer/core/api';
import AppToasts from '../../../src/renderer/features/AppToasts.vue';
import { cleanup, msg, render, screen } from '../features/helpers/dom';

function mountToasts(api: Partial<KimiWebApi>) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const destroyed = vi.fn();
  const shown: ToastEvent[] = [];
  initClientApi(createFakeKimiWebApi(api));
  setKimiClientDeps({ t: msg });
  setSessionLifecycleHandlers({ onSessionDestroyed: destroyed });
  const stop = startKimiClient();
  const off = onToast((event) => {
    if (event.type === 'show') shown.push(event);
  });
  onTestFinished(() => {
    off();
    cleanup();
    stop();
    setSessionLifecycleHandlers(null);
    resetClientApi();
    resetKimiClientDeps();
  });
  render(AppToasts);
  return { destroyed, shown, showActionToast: useSessionToasts().showActionToast };
}

async function checkFeedback(shown: ToastEvent[], dismissed: boolean) {
  await nextTick();
  expect(shown).toHaveLength(dismissed ? 1 : 2);
  await vi.waitFor(() => {
    expect(screen.queryAllByRole('status')).toHaveLength(dismissed ? 0 : 1);
  });
}

describe.each([
  { dismissed: true, outcome: 'does not return after dismissal' },
  { dismissed: false, outcome: 'is replaced with feedback if left open' },
])('action toast $outcome', ({ dismissed }) => {
  it('batch undo restores the archived sessions', async () => {
    const reply = deferred<BatchSessionResponse>();
    const restoreSessions = vi.fn(() => reply.promise);
    const { shown, showActionToast } = mountToasts({ restoreSessions });

    showActionToast({
      kind: 'adminBatch',
      plan: { direction: 'archive', ids: ['s1'], succeeded: 1, failed: 0 },
    });
    await nextTick();

    expect(screen.getByRole('status').textContent).toContain('1 marked as done');
    const action = shown[0]?.options?.actions?.find((item) => item.label === 'Undo');
    assert.isDefined(action);
    const batchUndo = vi.spyOn(action, 'onClick');
    screen.getByRole('button', { name: 'Undo' }).click();
    expect(restoreSessions).toHaveBeenCalledExactlyOnceWith(['s1']);
    if (dismissed) screen.getByRole('button', { name: 'Dismiss' }).click();
    expect(shown).toHaveLength(1);

    reply.resolve({ results: [{ id: 's1', ok: true }], succeeded: 1, failed: 0 });
    expect(batchUndo).toHaveBeenCalledTimes(1);
    await batchUndo.mock.results[0]!.value;
    expect(restoreSessions).toHaveBeenCalledTimes(1);
    await checkFeedback(shown, dismissed);
    expect(screen.queryAllByRole('status', { name: /1 moved back to open/ })).toHaveLength(dismissed ? 0 : 1);
  });

  it('reopen undo archives the reopened session', async () => {
    const reply = deferred<{ archived: true }>();
    const archiveSession = vi.fn(() => reply.promise);
    const restoreSession = vi.fn(async () => appSession({ id: 's1' }));
    const { destroyed, shown, showActionToast } = mountToasts({ archiveSession, restoreSession });

    showActionToast({ kind: 'archive', id: 's1', reopen: true });
    await nextTick();
    screen.getByRole('button', { name: 'Undo' }).click();
    expect(archiveSession).toHaveBeenCalledExactlyOnceWith('s1');
    if (dismissed) screen.getByRole('button', { name: 'Dismiss' }).click();
    expect(shown).toHaveLength(1);
    expect(destroyed).not.toHaveBeenCalled();

    reply.resolve({ archived: true });
    await vi.waitFor(() => expect(destroyed).toHaveBeenCalledExactlyOnceWith('s1'));
    await checkFeedback(shown, dismissed);

    expect(restoreSession).not.toHaveBeenCalled();
    if (!dismissed) screen.getByRole('button', { name: 'Undo' }).click();
    expect(restoreSession.mock.calls).toEqual(dismissed ? [] : [['s1']]);
    expect(archiveSession).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });
});
