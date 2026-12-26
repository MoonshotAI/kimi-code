// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flushPromises = (): Promise<void> =>
  Promise.resolve().then(() => nextTick()).then(() => Promise.resolve()).then(() => nextTick());

function previewBridge(prAvailable: boolean) {
  const info = {
    pr: 5970,
    commitSha: '90c8b741228f670ec739a902b9c2f4d7c094391c',
    shortSha: '90c8b74',
    branch: 'feat/pr-preview',
    builtAt: '2026-12-26T00:00:00.000Z',
    activatedAt: '2026-12-26T00:01:00.000Z',
    nativeIncluded: false,
    nativeFallback: false,
  };
  const startPrPreview = vi.fn(async () => ({ status: 'relaunching' as const, info }));
  const openPrPreviewWindow = vi.fn(async () => ({ status: 'opened' as const, info }));
  const checkForUpdates = vi.fn(async () => ({ outcome: 'latest' as const }));
  (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
    getCanaryInfo: vi.fn(async () => ({ enabled: false, isCanaryBuild: false, isRealCanaryBuild: false })),
    getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
    checkForUpdates,
    onUpdateStatus: vi.fn(() => () => {}),
    getPrPreviewState: vi.fn(async () => ({
      available: prAvailable,
      hostVersion: prAvailable ? '1.9.0-preview.123.1.g12345678' : '1.9.0',
      active: null,
      lastRollback: null,
    })),
    startPrPreview,
    openPrPreviewWindow,
    cancelPrPreviewDownload: vi.fn(async () => {}),
    exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
    dismissPrPreviewRollback: vi.fn(async () => {}),
    onPrPreviewProgress: vi.fn(() => () => {}),
    getRuntimeEnvironmentState: vi.fn(async () => ({
      available: false,
      enabled: false,
      overrides: {},
      appliedEnabled: false,
      appliedOverrides: {},
    })),
    saveRuntimeEnvironment: vi.fn(),
  };
  return { startPrPreview, openPrPreviewWindow, checkForUpdates };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  document.body.innerHTML = '';
  delete (globalThis as { kimiDesktop?: unknown }).kimiDesktop;
  vi.unstubAllGlobals();
});

describe('DebugMenu on Preview-only channels', () => {
  it('opens PR preview from the capsule without Canary controls and submits typed PR input', async () => {
    const bridge = previewBridge(true);
    const { initClientApi, resetClientApi } = await import('../../src/renderer/client/client');
    const { createFakeKimiWebApi } = await import('../../src/renderer/client/testing');
    const { configStore } = await import('../../src/renderer/client/stores');
    initClientApi(createFakeKimiWebApi({} as never));
    configStore().experimentalFeatures = [
      {
        id: 'ui_plugins',
        title: 'UI extensions',
        description: 'Enable sandboxed UI plugin extensions',
        env: 'KIMI_CODE_EXPERIMENTAL_UI_PLUGINS',
        stage: 'canary',
        effectTiming: 'immediate',
        enabled: true,
        active: true,
        source: 'default',
      },
    ];

    try {
      const { IconResolverKey: DynamicIconResolverKey } = await import('../../src/renderer/ui');
      const { usePrPreview } = await import('../../src/renderer/composables/usePrPreview');
      const { default: DebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');
      const { default: PrPreviewModal } = await import('../../src/renderer/components/PrPreviewModal.vue');
      const prPreview = usePrPreview();

      host = document.createElement('div');
      document.body.append(host);
      app = createApp({
        setup() {
          return () =>
            h('div', [
              h(DebugMenu),
              h(PrPreviewModal, {
                open: prPreview.modalOpen.value,
                'onUpdate:open': (next: boolean) => {
                  prPreview.modalOpen.value = next;
                },
              }),
            ]);
        },
      });
      app.use(createKimiI18n({ locale: 'zh' }));
      app.provide(DynamicIconResolverKey, (name: string) =>
        defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
      );
      app.mount(host);
      await flushPromises();

      const pill = host.querySelector<HTMLButtonElement>('.dbg-pill')!;
      expect(pill.textContent?.trim()).toBe('PR 预览');
      expect(pill.querySelector('[data-icon="git-pull-request"]')).not.toBeNull();
      expect(pill.querySelector('[data-icon="flask"]')).toBeNull();

      pill.click();
      await flushPromises();

      const menuTexts = Array.from(document.body.querySelectorAll<HTMLElement>('.dbg-menu [role="menuitem"]')).map(
        (el) => el.textContent?.trim() ?? '',
      );
      expect(menuTexts).toContain('PR 预览');
      expect(menuTexts.some((text) => text.includes('更新 Canary') || text.includes('从正式版导入'))).toBe(false);
      expect(document.body.querySelector('.dbg-section-label')).toBeNull();
      expect(document.body.querySelectorAll('[data-testid^="debug-menu-canary-feature-"]').length).toBe(0);

      Array.from(document.body.querySelectorAll<HTMLButtonElement>('.dbg-menu [role="menuitem"]'))
        .find((el) => el.textContent?.trim() === 'PR 预览')!
        .click();
      await flushPromises();

      expect(prPreview.modalOpen.value).toBe(true);
      const input = document.body.querySelector<HTMLInputElement>('form.prp input')!;
      input.value = '5970';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flushPromises();

      Array.from(document.body.querySelectorAll<HTMLButtonElement>('form.prp .prp-actions button'))
        .find((el) => el.textContent?.trim() === '在额外窗口打开')!
        .click();
      await flushPromises();
      expect(bridge.openPrPreviewWindow).toHaveBeenCalledExactlyOnceWith('5970');
      expect(bridge.startPrPreview).not.toHaveBeenCalled();

      document.body.querySelector<HTMLFormElement>('form.prp')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flushPromises();
      expect(bridge.startPrPreview).toHaveBeenCalledExactlyOnceWith('5970');
      expect(prPreview.modalOpen.value).toBe(false);
      expect(bridge.checkForUpdates).not.toHaveBeenCalled();
    } finally {
      configStore().resetConfig();
      resetClientApi();
    }
  });

  it('stays hidden on stable where both Canary and PR preview are disabled', async () => {
    previewBridge(false);
    const { default: DebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(DebugMenu) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
    );
    app.mount(host);
    await flushPromises();

    expect(host.querySelector('.dbg')).toBeNull();
  });
});
