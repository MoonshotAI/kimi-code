// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

const clientStub = vi.hoisted(() => ({
  presetCatalogProviders: null as unknown as { value: [] },
  presetCatalogState: null as unknown as { value: string },
  providers: null as unknown as { value: [] },
  config: null as unknown as { value: Record<string, never> },
  loadPresetCatalog: vi.fn(async () => {}),
  addProvider: vi.fn(async () => null),
}));

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@moonshot-ai/app-client/client')>()),
  useKimiWebClient: () => clientStub,
}));

import ProviderForm from '../src/settings/ProviderForm.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  clientStub.presetCatalogProviders = ref([]);
  clientStub.presetCatalogState = ref('ready');
  clientStub.providers = ref([]);
  clientStub.config = ref({});
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

async function flush(): Promise<void> {
  await nextTick();
  await nextTick();
}

describe('ProviderForm field errors', () => {
  it('marks the failing input with a red border and inline message, clearing it as the user types', async () => {
    app = createApp({ render: () => h(ProviderForm, { mode: 'add' }) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await flush();

    const saveButton = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '保存')!;
    saveButton.click();
    await flush();

    expect(host.querySelector('.ui-input.has-error')).not.toBeNull();
    expect(host.querySelector('.pf-field-error')?.textContent).toBe('名称不能为空');

    const nameInput = host.querySelector<HTMLInputElement>('.pf-field input')!;
    nameInput.value = 'My Provider';
    nameInput.dispatchEvent(new Event('input'));
    await flush();
    expect(host.querySelector('.pf-field-error')?.textContent).not.toBe('名称不能为空');

    saveButton.click();
    await flush();
    expect(host.querySelector('.pf-field-error')?.textContent).toBe('API Key 不能为空');
    expect(host.querySelector('.pf-key-wrap .ui-input.has-error')).not.toBeNull();

    const keyInput = host.querySelector<HTMLInputElement>('.pf-key-wrap input')!;
    keyInput.value = 'YOUR_API_KEY';
    keyInput.dispatchEvent(new Event('input'));
    await flush();
    saveButton.click();
    await flush();
    expect(host.querySelector('.pf-field-error')?.textContent).toBe('Base URL 不能为空');
    expect(clientStub.addProvider).not.toHaveBeenCalled();
  });
});
