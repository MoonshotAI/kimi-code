import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const modelProvider = vi.hoisted(() => ({
  loadProviders: vi.fn(async () => {}),
  loadModels: vi.fn(async () => true),
}));

vi.mock('../../../src/renderer/client/composables/useModelProvider', () => ({
  useModelProvider: () => modelProvider,
}));

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useProviderRegistryActions } from '../../../src/renderer/client/composables/useProviderRegistryActions';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { configStore } from '../../../src/renderer/client/stores/config';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const deleteProviderRegistry = vi.fn(async (_id: string) => {});
const loadConfig = vi.spyOn(configStore(), 'loadConfig');
const checkAuth = vi.spyOn(authStore(), 'checkAuth');
const pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure');

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({ deleteProviderRegistry }));
  deleteProviderRegistry.mockReset().mockResolvedValue(undefined);
  modelProvider.loadProviders.mockClear();
  modelProvider.loadModels.mockClear();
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
    expect(modelProvider.loadProviders).toHaveBeenCalledOnce();
    expect(modelProvider.loadModels).toHaveBeenCalledOnce();
    expect(loadConfig).toHaveBeenCalledOnce();
    expect(checkAuth).toHaveBeenCalledOnce();
  });

  it('reports a failed removal and keeps the loaded state', async () => {
    const failure = new Error('boom');
    deleteProviderRegistry.mockRejectedValue(failure);

    await expect(useProviderRegistryActions().deleteProviderRegistry('corp')).resolves.toBe(false);

    expect(pushOperationFailure).toHaveBeenCalledWith('deleteProviderRegistry', failure, undefined, expect.anything());
    expect(modelProvider.loadProviders).not.toHaveBeenCalled();
    expect(loadConfig).not.toHaveBeenCalled();
  });
});
