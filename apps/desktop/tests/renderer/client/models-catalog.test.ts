import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppCatalogProvider } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { modelsStore } from '../../../src/renderer/client/stores/models';

function catalogEntry(id: string): AppCatalogProvider {
  return {
    id,
    name: id,
    wireType: null,
    baseUrl: null,
    guessed: false,
    needsBaseUrl: false,
    rejected: false,
    rejectReason: null,
    envKey: null,
    models: [],
  };
}

const listCatalogProviders = vi.fn<() => Promise<AppCatalogProvider[]>>();

beforeEach(() => {
  listCatalogProviders.mockReset();
  initClientApi(createFakeKimiWebApi({ listCatalogProviders }));
});

afterEach(() => {
  resetClientApi();
});

describe('preset provider catalog', () => {
  it('is not requested until something asks for it', () => {
    expect(modelsStore().catalogState).toBe('idle');
    expect(listCatalogProviders).not.toHaveBeenCalled();
  });

  it('reports a failed load', async () => {
    listCatalogProviders.mockRejectedValueOnce(new Error('offline'));
    await modelsStore().loadCatalogProviders();

    expect(modelsStore().catalogState).toBe('error');
    expect(listCatalogProviders).toHaveBeenCalledOnce();
  });

  it('asks again after a failure, shares one request between callers, and keeps the result for later ones', async () => {
    let finish: (items: AppCatalogProvider[]) => void = () => {};
    listCatalogProviders.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = modelsStore().loadCatalogProviders();
    const second = modelsStore().loadCatalogProviders();
    expect(modelsStore().catalogState).toBe('loading');
    finish([catalogEntry('kimi-for-coding'), catalogEntry('not-a-preset')]);
    await Promise.all([first, second]);

    expect(modelsStore().catalogState).toBe('ready');
    expect(modelsStore().catalogProviders.map((entry) => entry.id)).toEqual(['kimi-for-coding']);

    await modelsStore().loadCatalogProviders();
    expect(listCatalogProviders).toHaveBeenCalledOnce();
  });
});
