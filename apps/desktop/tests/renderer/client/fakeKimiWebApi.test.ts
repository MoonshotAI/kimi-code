import { describe, expect, it, vi } from 'vitest';
import type { AppWorkspace, KimiWebApi } from '../../../src/renderer/core/api';

import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

describe('createFakeKimiWebApi', () => {
  it('answers background reads like an empty daemon that trusts every workspace', async () => {
    const api = createFakeKimiWebApi();

    await expect(api.listWorkspaces()).resolves.toEqual([]);
    await expect(api.getWorkspaceTrust('wd_1')).resolves.toEqual({ trusted: true });
    await expect(api.getSessionWarnings('s_1')).resolves.toEqual([]);
    await expect(api.listCronJobs('s_1')).resolves.toEqual([]);
    await expect(api.listSessions()).resolves.toEqual({ items: [], hasMore: false, nextPageToken: null, total: 0 });
    await expect(api.getAuth()).resolves.toEqual({ modelsReady: false, providersCount: 0, managedProvider: null });
    expect(api.connectEvents({}).health()).toEqual({ connected: true, open: true, stale: false });
  });

  it('throws a named error for entity reads and writes nobody scripted', () => {
    const api = createFakeKimiWebApi();

    expect(() => api.getSession('s_1')).toThrow('fake KimiWebApi: getSession is not scripted');
    expect(() => api.createSession({})).toThrow('fake KimiWebApi: createSession is not scripted');
  });

  it('prefers scripted methods, including ones assigned or deleted after creation', async () => {
    const workspace = { id: 'wd_1' } as AppWorkspace;
    const scripted: Partial<KimiWebApi> = { listWorkspaces: vi.fn(async () => [workspace]) };
    const api = createFakeKimiWebApi(scripted);

    await expect(api.listWorkspaces()).resolves.toEqual([workspace]);

    scripted.getWorkspaceTrust = vi.fn(async () => ({ trusted: false }));
    await expect(api.getWorkspaceTrust('wd_1')).resolves.toEqual({ trusted: false });

    delete scripted.listWorkspaces;
    await expect(api.listWorkspaces()).resolves.toEqual([]);
  });

  it('leaves properties outside the API undefined so it is not mistaken for a thenable or a host router', () => {
    const api = createFakeKimiWebApi() as unknown as Record<string, unknown>;

    expect(api.then).toBeUndefined();
    expect(api.deviceApi).toBeUndefined();
  });
});
