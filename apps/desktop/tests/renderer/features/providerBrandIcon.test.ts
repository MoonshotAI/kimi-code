// @vitest-environment jsdom
import { createApp, h, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    modelsStore: () => vue.reactive({
      catalogProviders: client.current.presetCatalogProviders,
      loadCatalogProviders: client.current.loadPresetCatalog,
    }),
  };
});
vi.mock('../../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
  useModelProvider: () => ({ providers: client.current.providers }),
}));

import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../../src/renderer/core/api';
import ProviderBrandIcon from '../../../src/renderer/features/settings/ProviderBrandIcon.vue';

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
});

function mountIcon(id: string): { loadPresetCatalog: ReturnType<typeof vi.fn>; icon: HTMLElement } {
  const loadPresetCatalog = vi.fn();
  client.current = { providers: ref([]), presetCatalogProviders: ref([]), loadPresetCatalog };
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ProviderBrandIcon, { id }) });
  app.mount(host);
  return { loadPresetCatalog, icon: host.querySelector<HTMLElement>('.pbi')! };
}

describe('ProviderBrandIcon', () => {
  it('asks for the preset catalog when the brand cannot be told from the provider id alone', () => {
    const { loadPresetCatalog, icon } = mountIcon('acme-gateway');

    expect(loadPresetCatalog).toHaveBeenCalledOnce();
    expect(icon.textContent).toBe('A');
  });

  it('leaves the catalog alone for the managed Kimi Code provider', () => {
    const { loadPresetCatalog, icon } = mountIcon(MANAGED_KIMI_CODE_PROVIDER_ID);

    expect(loadPresetCatalog).not.toHaveBeenCalled();
    expect(icon.querySelector('svg')).not.toBeNull();
  });
});
