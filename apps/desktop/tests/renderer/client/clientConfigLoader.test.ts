import { afterEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import {
  createClientConfigLoader,
  refreshClientConfigs,
} from '../../../src/renderer/client/stores/clientConfigLoader';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

afterEach(() => {
  resetClientApi();
});

describe('refreshClientConfigs', () => {
  const parse = (raw: unknown) => raw as { enable: boolean };

  it('fetches several loaders in one request and settles each with its parsed value', async () => {
    const getClientConfigs = vi.fn(async () => ({
      model_switch_confirm: { enable: true },
      effort_switch_confirm: null,
    }));
    initClientApi(createFakeKimiWebApi({ getClientConfigs } as never));
    const model = createClientConfigLoader('model_switch_confirm', parse);
    const effort = createClientConfigLoader('effort_switch_confirm', parse);

    await refreshClientConfigs([model, effort]);

    expect(getClientConfigs).toHaveBeenCalledExactlyOnceWith(
      ['model_switch_confirm', 'effort_switch_confirm'],
      undefined,
    );
    expect(model.value.value).toEqual({ enable: true });
    expect(effort.value.value).toBeUndefined();
    expect(model.needsLoad()).toBe(false);
    expect(effort.needsLoad()).toBe(false);
  });

  it('settles every loader as empty when the batch request fails', async () => {
    initClientApi(
      createFakeKimiWebApi({
        getClientConfigs: vi.fn(async () => {
          throw new Error('offline');
        }),
      } as never),
    );
    const model = createClientConfigLoader('model_switch_confirm', parse);

    await refreshClientConfigs([model]);

    expect(model.value.value).toBeUndefined();
    expect(model.needsLoad()).toBe(false);
  });

  it('keeps loaders needing a load when a batch request is aborted', async () => {
    const controller = new AbortController();
    initClientApi(
      createFakeKimiWebApi({
        getClientConfigs: vi.fn(async () => {
          controller.abort();
          throw new DOMException('aborted', 'AbortError');
        }),
      } as never),
    );
    const model = createClientConfigLoader('model_switch_confirm', parse);
    const effort = createClientConfigLoader('effort_switch_confirm', parse);

    await refreshClientConfigs([model, effort], { signal: controller.signal });

    expect(model.value.value).toBeUndefined();
    expect(effort.value.value).toBeUndefined();
    expect(model.needsLoad()).toBe(true);
    expect(effort.needsLoad()).toBe(true);
  });

  it('shares an in-flight batch with a concurrent single refresh and drops stale batch results after reset', async () => {
    let releaseBatch!: (configs: Record<string, unknown>) => void;
    const getClientConfigs = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          releaseBatch = resolve;
        }),
    );
    const getClientConfig = vi.fn(async () => ({ enable: false }));
    initClientApi(createFakeKimiWebApi({ getClientConfig, getClientConfigs } as never));
    const model = createClientConfigLoader('model_switch_confirm', parse);
    const effort = createClientConfigLoader('effort_switch_confirm', parse);

    const batch = refreshClientConfigs([model, effort]);
    const single = model.refresh();
    expect(getClientConfig).not.toHaveBeenCalled();

    effort.reset();
    releaseBatch({
      model_switch_confirm: { enable: true },
      effort_switch_confirm: { enable: true },
    });
    await Promise.all([batch, single]);

    expect(model.value.value).toEqual({ enable: true });
    expect(model.needsLoad()).toBe(false);
    expect(effort.value.value).toBeUndefined();
    expect(effort.needsLoad()).toBe(true);
  });
});
