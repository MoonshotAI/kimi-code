import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { __resetPluginsForTests, handlePluginsShelfEvent, usePlugins } from '../../../src/renderer/client/composables/usePlugins';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const entry = { id: 'tracker', displayName: 'Tracker', tier: 'official', source: 'https://example.com/tracker.zip' };
const plugin = { id: entry.id, displayName: entry.displayName, catalogId: entry.id, enabled: true };
const listPluginMarketplace = vi.fn();
const listPlugins = vi.fn();
const { state, refresh, probeSupport, installedRows, marketplaceRows } = usePlugins();
const initialState = { ...state };

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  listPluginMarketplace.mockReset().mockResolvedValue([entry]);
  listPlugins.mockReset().mockResolvedValue([plugin]);
  initClientApi(createFakeKimiWebApi({ listPluginMarketplace, listPlugins }));
});

afterEach(() => {
  __resetPluginsForTests();
  Object.assign(state, initialState);
  resetClientApi();
  resetKimiClientDeps();
});

it('keeps both plugin views loading when a live change supersedes the first snapshot', async () => {
  const replacement = Promise.withResolvers<typeof entry[]>();
  const liveRead = Promise.withResolvers<typeof plugin[]>();
  listPluginMarketplace.mockResolvedValueOnce([]).mockReturnValueOnce(replacement.promise);
  const first = refresh(true);
  listPlugins.mockReturnValueOnce(liveRead.promise);
  handlePluginsShelfEvent({ type: 'pluginsChanged' });
  await first;

  expect.soft(state).toMatchObject({ loading: true, loaded: false, error: null });
  expect.soft(installedRows.value).toEqual([]);
  expect.soft(marketplaceRows.value).toEqual([]);

  replacement.resolve([entry]);
  await vi.waitFor(() => expect(state.loading).toBe(false));
  liveRead.resolve([]);
  await liveRead.promise;
  expect(state.loaded).toBe(true);
  expect(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
  expect(marketplaceRows.value.map((row) => row.id)).toEqual([entry.id]);
});

it('retains the last accepted plugin rows while a replacement refresh is pending', async () => {
  await refresh();
  const replacement = Promise.withResolvers<typeof entry[]>();
  listPluginMarketplace.mockResolvedValueOnce([]).mockReturnValueOnce(replacement.promise);
  listPlugins.mockResolvedValue([]);
  const stale = refresh(true);
  await refresh(true);
  await stale;

  expect.soft(state).toMatchObject({ loading: true, loaded: true });
  expect.soft(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
  expect.soft(marketplaceRows.value.map((row) => row.id)).toEqual([entry.id]);

  replacement.resolve([]);
  await vi.waitFor(() => expect(state.loading).toBe(false));
  expect(state.loaded).toBe(true);
  expect(installedRows.value).toEqual([]);
  expect(marketplaceRows.value).toEqual([]);
});

it('keeps installed plugins available during a retry when only the marketplace failed', async () => {
  listPluginMarketplace.mockRejectedValueOnce(new Error('catalog offline'));
  await refresh();
  expect(state.catalogError).toBe('catalog offline');

  const retry = refresh(true);
  expect.soft(state).toMatchObject({ loading: true, loaded: true, error: null });
  expect.soft(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
  await retry;
  expect(state.catalogError).toBeNull();
  expect(marketplaceRows.value.map((row) => row.id)).toEqual([entry.id]);
});

it('keeps a previously loaded installed list available while retrying a transient failure', async () => {
  await refresh();
  listPlugins.mockRejectedValueOnce(new Error('offline'));
  await refresh(true);
  expect(state.error).toBe('offline');

  listPlugins.mockResolvedValueOnce([]);
  const retry = refresh(true);
  expect.soft(state).toMatchObject({ loading: true, loaded: true, error: null });
  expect.soft(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
  await retry;
  expect(installedRows.value).toEqual([]);
});

it('shows loading during a retry after the installed list failed to load', async () => {
  listPlugins.mockRejectedValueOnce(new Error('offline'));
  await refresh();
  expect(state.error).toBe('offline');

  const retry = refresh(true);
  expect.soft(state).toMatchObject({ loading: true, loaded: false, error: null });
  await retry;
  expect(state.loaded).toBe(true);
  expect(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
});

it.each(['probe', 'refresh'])(
  'reloads from scratch after a %s finds the plugin route missing and support returns',
  async (source) => {
    await refresh();
    listPlugins.mockRejectedValueOnce(new DaemonApiError({ code: 404, msg: 'Not Found', requestId: 'r' }));
    if (source === 'probe') await probeSupport();
    else await refresh(true);
    expect(state.unsupported).toBe(true);
    expect(installedRows.value).toEqual([]);
    await probeSupport();
    expect(state.unsupported).toBe(false);

    const retry = refresh(true);
    expect.soft(state).toMatchObject({ loading: true, loaded: false });
    await retry;
    expect(installedRows.value.map((row) => row.id)).toEqual([entry.id]);
  },
);
