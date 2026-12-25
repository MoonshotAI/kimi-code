import { afterEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import {
  createClientConfigLoader,
  refreshClientConfigs,
} from '../../../src/renderer/client/stores/clientConfigLoader';
import { effortSwitchStore } from '../../../src/renderer/client/stores/effortSwitch';
import { modelSwitchConfirmStore } from '../../../src/renderer/client/stores/modelSwitchConfirm';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

afterEach(() => {
  resetClientApi();
  modelSwitchConfirmStore().resetForTest();
  effortSwitchStore().resetForTest();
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

  it('does not start a request or settle state when called with an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    const getClientConfigs = vi.fn(async () => ({}));
    const getClientConfig = vi.fn(async () => ({ enable: true }));
    initClientApi(createFakeKimiWebApi({ getClientConfig, getClientConfigs } as never));
    const model = createClientConfigLoader('model_switch_confirm', parse);

    await refreshClientConfigs([model], { signal: controller.signal });
    await model.refresh({ signal: controller.signal });

    expect(getClientConfigs).not.toHaveBeenCalled();
    expect(getClientConfig).not.toHaveBeenCalled();
    expect(model.value.value).toBeUndefined();
    expect(model.needsLoad()).toBe(true);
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

  it('falls back to a single fetch when a concurrent unsignaled refresh shares an aborted boot batch', async () => {
    const bootController = new AbortController();
    let rejectBatch!: (reason?: unknown) => void;
    const getClientConfigs = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((_resolve, reject) => {
          rejectBatch = reject;
        }),
    );
    const getClientConfig = vi.fn(async () => ({ enable: true }));
    initClientApi(createFakeKimiWebApi({ getClientConfig, getClientConfigs } as never));
    const model = createClientConfigLoader('model_switch_confirm', parse);
    const effort = createClientConfigLoader('effort_switch_confirm', parse);

    const batch = refreshClientConfigs([model, effort], { signal: bootController.signal });
    const single = model.refresh();
    expect(getClientConfig).not.toHaveBeenCalled();

    bootController.abort();
    rejectBatch(new DOMException('aborted', 'AbortError'));
    await Promise.all([batch, single]);

    expect(getClientConfig).toHaveBeenCalledExactlyOnceWith('model_switch_confirm', undefined);
    expect(model.value.value).toEqual({ enable: true });
    expect(model.needsLoad()).toBe(false);
    expect(effort.value.value).toBeUndefined();
    expect(effort.needsLoad()).toBe(true);
  });

  it('accepts Pinia store instances directly and deduplicates targets without exposing internal loader hooks', async () => {
    const getClientConfigs = vi.fn(async () => ({
      model_switch_confirm: { enable: true, rules: [] },
      effort_switch_confirm: {
        descriptions: { enable: true, items: {} },
        confirm: { enable: false, rules: [] },
      },
    }));
    initClientApi(createFakeKimiWebApi({ getClientConfigs } as never));
    const modelStore = modelSwitchConfirmStore();
    const effortStore = effortSwitchStore();

    expect('accept' in modelStore).toBe(false);
    expect('name' in modelStore).toBe(false);
    expect('accept' in effortStore).toBe(false);
    expect('name' in effortStore).toBe(false);

    await refreshClientConfigs([modelStore, effortStore, modelStore]);

    expect(getClientConfigs).toHaveBeenCalledExactlyOnceWith(
      ['model_switch_confirm', 'effort_switch_confirm'],
      undefined,
    );
    expect(modelStore.peek()).toEqual({ enable: true, rules: [] });
    expect(effortStore.peek()).toEqual({
      descriptions: { enable: true, items: {} },
      confirm: { enable: false, rules: [] },
    });
    expect(modelStore.needsLoad()).toBe(false);
    expect(effortStore.needsLoad()).toBe(false);
  });

  it('deduplicates concurrent batch refreshes and keeps existing values while a refresh is in flight', async () => {
    let releaseBatch!: (configs: Record<string, unknown>) => void;
    let callCount = 0;
    const getClientConfigs = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve({
          model_switch_confirm: { enable: true },
          effort_switch_confirm: { enable: false },
        });
      }
      return new Promise<Record<string, unknown>>((resolve) => {
        releaseBatch = resolve;
      });
    });
    initClientApi(createFakeKimiWebApi({ getClientConfigs } as never));
    const model = createClientConfigLoader('model_switch_confirm', parse);
    const effort = createClientConfigLoader('effort_switch_confirm', parse);

    await refreshClientConfigs([model, effort]);
    expect(model.value.value).toEqual({ enable: true });

    const first = refreshClientConfigs([model, effort]);
    const second = refreshClientConfigs([model, effort]);
    expect(getClientConfigs).toHaveBeenCalledTimes(2);
    expect(model.value.value).toEqual({ enable: true });

    releaseBatch({
      model_switch_confirm: { enable: false },
      effort_switch_confirm: { enable: true },
    });
    await Promise.all([first, second]);

    expect(model.value.value).toEqual({ enable: false });
    expect(effort.value.value).toEqual({ enable: true });
  });
});
