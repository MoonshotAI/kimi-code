import { afterEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { refreshSwitchConfigs } from '../../../src/renderer/client/composables/switchConfigs';
import { effortSwitchStore } from '../../../src/renderer/client/stores/effortSwitch';
import { modelSwitchConfirmStore } from '../../../src/renderer/client/stores/modelSwitchConfirm';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

afterEach(() => {
  resetClientApi();
  modelSwitchConfirmStore().resetForTest();
  effortSwitchStore().resetForTest();
});

describe('refreshSwitchConfigs', () => {
  it('uses rules already present in the store without requesting them again', () => {
    const model = modelSwitchConfirmStore();
    model.config = { enable: true, rules: [] };

    expect(model.needsLoad()).toBe(false);
    expect(effortSwitchStore().needsLoad()).toBe(true);
  });

  it('settles without a rejection if the client is reset before idle prefetch runs', async () => {
    resetClientApi();
    await refreshSwitchConfigs();

    expect(modelSwitchConfirmStore().peek()).toBeUndefined();
    expect(effortSwitchStore().peek()).toBeUndefined();
    expect(modelSwitchConfirmStore().needsLoad()).toBe(false);
    expect(effortSwitchStore().needsLoad()).toBe(false);
  });

  it('fetches several loaders in one request and settles each with its parsed value', async () => {
    const getClientConfigs = vi.fn(async () => ({
      model_switch_confirm: { enable: true },
      effort_switch_confirm: null,
    }));
    initClientApi(createFakeKimiWebApi({ getClientConfigs } as never));
    const model = modelSwitchConfirmStore();
    const effort = effortSwitchStore();

    await refreshSwitchConfigs();

    expect(getClientConfigs).toHaveBeenCalledExactlyOnceWith(
      ['model_switch_confirm', 'effort_switch_confirm'],
      undefined,
    );
    expect(model.peek()).toEqual({ enable: true, rules: [] });
    expect(effort.peek()).toBeUndefined();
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
    const model = modelSwitchConfirmStore();

    await refreshSwitchConfigs();

    expect(model.peek()).toBeUndefined();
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
    const model = modelSwitchConfirmStore();
    const effort = effortSwitchStore();

    await refreshSwitchConfigs({ signal: controller.signal });

    expect(model.peek()).toBeUndefined();
    expect(effort.peek()).toBeUndefined();
    expect(model.needsLoad()).toBe(true);
    expect(effort.needsLoad()).toBe(true);
  });

  it('does not start a request or settle state when called with an already aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    const getClientConfigs = vi.fn(async () => ({}));
    const getClientConfig = vi.fn(async () => ({ enable: true }));
    initClientApi(createFakeKimiWebApi({ getClientConfig, getClientConfigs } as never));
    const model = modelSwitchConfirmStore();

    await refreshSwitchConfigs({ signal: controller.signal });
    await model.refresh({ signal: controller.signal });

    expect(getClientConfigs).not.toHaveBeenCalled();
    expect(getClientConfig).not.toHaveBeenCalled();
    expect(model.peek()).toBeUndefined();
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
    const model = modelSwitchConfirmStore();
    const effort = effortSwitchStore();

    const batch = refreshSwitchConfigs();
    const single = model.refresh();
    expect(getClientConfig).not.toHaveBeenCalled();

    effort.resetForTest();
    releaseBatch({
      model_switch_confirm: { enable: true },
      effort_switch_confirm: { confirm: { enable: true } },
    });
    await Promise.all([batch, single]);

    expect(model.peek()).toEqual({ enable: true, rules: [] });
    expect(model.needsLoad()).toBe(false);
    expect(effort.peek()).toBeUndefined();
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
    const model = modelSwitchConfirmStore();
    const effort = effortSwitchStore();

    const batch = refreshSwitchConfigs({ signal: bootController.signal });
    const single = model.refresh();
    expect(getClientConfig).not.toHaveBeenCalled();

    bootController.abort();
    rejectBatch(new DOMException('aborted', 'AbortError'));
    await Promise.all([batch, single]);

    expect(getClientConfig).toHaveBeenCalledExactlyOnceWith('model_switch_confirm', undefined);
    expect(model.peek()).toEqual({ enable: true, rules: [] });
    expect(model.needsLoad()).toBe(false);
    expect(effort.peek()).toBeUndefined();
    expect(effort.needsLoad()).toBe(true);
  });

  it('updates both switch stores without exposing loader hooks', async () => {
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

    await refreshSwitchConfigs();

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
    const model = modelSwitchConfirmStore();
    const effort = effortSwitchStore();

    await refreshSwitchConfigs();
    expect(model.peek()).toEqual({ enable: true, rules: [] });

    const first = refreshSwitchConfigs();
    const second = refreshSwitchConfigs();
    expect(getClientConfigs).toHaveBeenCalledTimes(2);
    expect(model.peek()).toEqual({ enable: true, rules: [] });

    releaseBatch({
      model_switch_confirm: { enable: false },
      effort_switch_confirm: { confirm: { enable: true } },
    });
    await Promise.all([first, second]);

    expect(model.peek()).toEqual({ enable: false, rules: [] });
    expect(effort.peek()?.confirm.enable).toBe(true);
  });
});
