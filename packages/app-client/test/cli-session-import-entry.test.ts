// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionImportHint } from '@moonshot-ai/app-core/api';

import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

describe('CLI session import entry refresh', () => {
  beforeEach(() => {
    vi.stubGlobal('kimiDesktop', {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('re-reads the import hint when the window regains focus until the entry shows', async () => {
    vi.resetModules();
    const getSessionImportHint = vi.fn(async (): Promise<SessionImportHint> => ({ clientKinds: [] }));
    const { initClientApi, resetClientApi } = await import('../src/client/api');
    initClientApi(createFakeKimiWebApi({ getSessionImportHint }));
    await import('../src/client/useKimiWebClient');
    const { cliSessionImportStore } = await import('../src/stores/cliSessionImport');
    const store = cliSessionImportStore();
    vi.useFakeTimers();

    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(500);
    expect(getSessionImportHint).toHaveBeenCalledTimes(1);
    expect(getSessionImportHint).toHaveBeenLastCalledWith('desktop');
    expect(store.hasHiddenCliSessions).toBe(false);

    getSessionImportHint.mockResolvedValue({ clientKinds: ['cli'] });
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(500);
    expect(getSessionImportHint).toHaveBeenCalledTimes(2);
    expect(store.hasHiddenCliSessions).toBe(true);

    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(500);
    expect(getSessionImportHint).toHaveBeenCalledTimes(2);
    resetClientApi();
  });
});
