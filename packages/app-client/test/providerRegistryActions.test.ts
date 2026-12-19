import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const facade = vi.hoisted(() => ({
  loadProviders: vi.fn(async () => {}),
  loadModels: vi.fn(async () => true),
}));

vi.mock('../src/client/useKimiWebClient', () => ({
  useKimiWebClient: () => facade,
}));

import { initClientApi, resetClientApi } from '../src/client/api';
import { useProviderRegistryActions } from '../src/composables/useProviderRegistryActions';
import { authStore } from '../src/stores/auth';
import { configStore } from '../src/stores/config';
import { warningsStore } from '../src/stores/warnings';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

const deleteProviderRegistry = vi.fn(async (_id: string) => {});
const loadConfig = vi.spyOn(configStore(), 'loadConfig');
const checkAuth = vi.spyOn(authStore(), 'checkAuth');
const pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure');

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({ deleteProviderRegistry }));
  deleteProviderRegistry.mockReset().mockResolvedValue(undefined);
  facade.loadProviders.mockClear();
  facade.loadModels.mockClear();
  loadConfig.mockReset().mockResolvedValue('committed');
  checkAuth.mockReset().mockResolvedValue('ok' as never);
  pushOperationFailure.mockReset();
});

afterEach(() => {
  resetClientApi();
});

describe('useProviderRegistryActions', () => {
  it('removes the registry and reloads providers, models, config and auth', async () => {
    await expect(useProviderRegistryActions().deleteProviderRegistry('corp')).resolves.toBe(true);

    expect(deleteProviderRegistry).toHaveBeenCalledExactlyOnceWith('corp');
    expect(facade.loadProviders).toHaveBeenCalledOnce();
    expect(facade.loadModels).toHaveBeenCalledOnce();
    expect(loadConfig).toHaveBeenCalledOnce();
    expect(checkAuth).toHaveBeenCalledOnce();
  });

  it('reports a failed removal and keeps the loaded state', async () => {
    const failure = new Error('boom');
    deleteProviderRegistry.mockRejectedValue(failure);

    await expect(useProviderRegistryActions().deleteProviderRegistry('corp')).resolves.toBe(false);

    expect(pushOperationFailure).toHaveBeenCalledWith('deleteProviderRegistry', failure, undefined, expect.anything());
    expect(facade.loadProviders).not.toHaveBeenCalled();
    expect(loadConfig).not.toHaveBeenCalled();
  });
});
