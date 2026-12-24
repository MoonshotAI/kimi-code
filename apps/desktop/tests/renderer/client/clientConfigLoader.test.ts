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
});
