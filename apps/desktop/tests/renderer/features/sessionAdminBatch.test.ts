import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionAdminBatchOutcome } from '../../../src/renderer/client/client';

const client = vi.hoisted(() => ({
  notify: vi.fn(),
}));
const admin = vi.hoisted(() => ({
  archiveSessions: vi.fn(),
  restoreSessions: vi.fn(),
}));
const toasts = vi.hoisted(() => ({
  showActionToast: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables', () => ({
  useSessionAdmin: () => admin,
  useSessionToasts: () => toasts,
}));

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    warningsStore: () => vue.reactive({ pushWarning: client.notify }),
  };
});
vi.mock('../../../src/renderer/client/client', () => ({
  useKimiWebClient: () => client,
  planAdminBatchToast: (direction: 'archive' | 'restore', outcome: SessionAdminBatchOutcome) =>
    outcome.succeeded === 0
      ? null
      : { direction, ids: outcome.okIds, succeeded: outcome.succeeded, failed: outcome.failed },
}));

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => `${key}:${JSON.stringify(params ?? {})}`,
  }),
}));

import { useSessionAdminBatch } from '../../../src/renderer/features/admin/useSessionAdminBatch';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('useSessionAdminBatch', () => {
  beforeEach(() => {
    admin.archiveSessions.mockReset();
    admin.restoreSessions.mockReset();
    client.notify.mockReset();
    toasts.showActionToast.mockReset();
  });

  it('ignores a new batch while one is running', async () => {
    const pending = deferred<SessionAdminBatchOutcome>();
    admin.archiveSessions.mockReturnValue(pending.promise);
    admin.restoreSessions.mockResolvedValue({ okIds: ['c'], succeeded: 1, failed: 0 });
    const { sessionAdminBatchRunning, runSessionAdminBatch } = useSessionAdminBatch();

    const first = runSessionAdminBatch('archive', ['a', 'b']);
    expect(sessionAdminBatchRunning.value).toBe('archive');
    await runSessionAdminBatch('restore', ['c']);
    await runSessionAdminBatch('archive', ['d']);

    expect(admin.archiveSessions).toHaveBeenCalledTimes(1);
    expect(admin.archiveSessions).toHaveBeenCalledWith(['a', 'b']);
    expect(admin.restoreSessions).not.toHaveBeenCalled();

    pending.resolve({ okIds: ['a', 'b'], succeeded: 2, failed: 0 });
    await first;

    expect(sessionAdminBatchRunning.value).toBeNull();
    expect(toasts.showActionToast).toHaveBeenCalledTimes(1);
    expect(toasts.showActionToast).toHaveBeenCalledWith({
      kind: 'adminBatch',
      plan: { direction: 'archive', ids: ['a', 'b'], succeeded: 2, failed: 0 },
    });
  });

  it('notifies instead of showing a toast when every session fails', async () => {
    admin.restoreSessions.mockResolvedValue({ okIds: [], succeeded: 0, failed: 3 });
    const { sessionAdminBatchRunning, runSessionAdminBatch } = useSessionAdminBatch();

    await runSessionAdminBatch('restore', ['a', 'b', 'c']);

    expect(client.notify).toHaveBeenCalledTimes(1);
    expect(client.notify).toHaveBeenCalledWith({
      severity: 'error',
      title: 'admin.batchReopenFailedNotice:{"n":3}',
    });
    expect(toasts.showActionToast).not.toHaveBeenCalled();
    expect(sessionAdminBatchRunning.value).toBeNull();
  });
});
