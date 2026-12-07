// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

const confirmMock = vi.fn().mockResolvedValue(true);

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return { ...actual, useConfirmDialog: () => ({ confirm: confirmMock }) };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flushPromises = (): Promise<void> =>
  Promise.resolve().then(() => nextTick()).then(() => Promise.resolve()).then(() => nextTick());

describe('DebugMenu capsule with PR preview and custom backend environment', () => {
  beforeEach(() => {
    vi.resetModules();
    confirmMock.mockClear();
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

  it('displays concise capsule state, opens minimal PR preview and backend environment dialogs', async () => {
    const saveRuntimeEnvironment = vi.fn(async ({ enabled, rawJson }: { enabled: boolean; rawJson: string }) => {
      const overrides = rawJson.trim() === '' ? {} : JSON.parse(rawJson);
      return {
        status: 'saved' as const,
        state: { available: true, enabled, overrides, appliedEnabled: enabled, appliedOverrides: enabled ? overrides : {} },
      };
    });

    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true })),
      getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
      checkForUpdates: vi.fn(async () => ({ outcome: 'latest' })),
      onUpdateStatus: vi.fn(() => () => {}),
      downloadUpdate: vi.fn(async () => {}),
      installUpdate: vi.fn(async () => {}),
      getPrPreviewState: vi.fn(async () => ({
        available: true,
        hostVersion: '1.40.0-canary.2',
        active: {
          pr: 5970,
          commitSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          shortSha: 'a1b2c3d',
          branch: 'feat/preview',
          builtAt: '2026-12-04T00:00:00.000Z',
          activatedAt: '2026-12-04T00:01:00.000Z',
          nativeIncluded: false,
          nativeFallback: false,
        },
        lastRollback: null,
      })),
      startPrPreview: vi.fn(async () => ({ status: 'cancelled' as const })),
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
      getRuntimeEnvironmentState: vi.fn(async () => ({
        available: true,
        enabled: true,
        overrides: { KIMI_CODE_HOME: '~/.kimi-code-test', KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' },
        appliedEnabled: true,
        appliedOverrides: { KIMI_CODE_HOME: '/Users/dev/.kimi-code-test', KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' },
      })),
      saveRuntimeEnvironment,
    };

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

    expect(host.querySelector('.dbg')?.classList.contains('dbg--pr')).toBe(true);
    const pill = host.querySelector<HTMLButtonElement>('.dbg-pill');
    expect(pill?.textContent).toContain('PR #5970 · 自定义');
    expect(pill?.querySelector('.dbg-pill-pr-prefix')?.textContent).toBe('PR ');

    pill!.click();
    await flushPromises();

    const menuItems = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(menuItems.map((el) => el.textContent?.trim() ?? '')).toEqual([
      'PR 预览',
      '退出预览',
      '后台环境',
      '从正式版导入界面设置…',
    ]);

    menuItems.find((el) => el.textContent?.trim() === '后台环境')!.click();
    await flushPromises();

    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea?.disabled).toBe(false);
    expect(textarea?.value).toContain('"KIMI_CODE_HOME": "~/.kimi-code-test"');

    Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.trim() === '正式环境')!
      .click();
    await flushPromises();
    expect(textarea?.disabled).toBe(true);

    document.body.querySelector<HTMLFormElement>('form.re-form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenCalledWith({
      enabled: false,
      rawJson: expect.stringContaining('"KIMI_CODE_HOME": "~/.kimi-code-test"'),
    });
  });

  it('prefills PR number from deep-link openModal without auto-starting until user confirms', async () => {
    const startPrPreview = vi.fn(async () => ({ status: 'cancelled' as const }));
    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true })),
      getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
      checkForUpdates: vi.fn(async () => ({ outcome: 'latest' })),
      onUpdateStatus: vi.fn(() => () => {}),
      downloadUpdate: vi.fn(async () => {}),
      installUpdate: vi.fn(async () => {}),
      getPrPreviewState: vi.fn(async () => ({
        available: true,
        hostVersion: '1.40.0-canary.2',
        active: null,
        lastRollback: null,
      })),
      startPrPreview,
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
      getRuntimeEnvironmentState: vi.fn(async () => ({
        available: true,
        enabled: false,
        overrides: {},
        appliedEnabled: false,
        appliedOverrides: {},
      })),
      saveRuntimeEnvironment: vi.fn(),
    };

    const { usePrPreview } = await import('../../src/renderer/composables/usePrPreview');
    const { default: PrPreviewModal } = await import('../../src/renderer/components/PrPreviewModal.vue');
    const prPreview = usePrPreview();

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup() {
        return () =>
          h(PrPreviewModal, {
            open: prPreview.modalOpen.value,
            'onUpdate:open': (next: boolean) => {
              prPreview.modalOpen.value = next;
            },
          });
      },
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
    );
    app.mount(host);
    await flushPromises();

    prPreview.openModal('6054');
    await flushPromises();

    const input = document.body.querySelector<HTMLInputElement>('form.prp input');
    expect(input?.value).toBe('6054');
    expect(startPrPreview).not.toHaveBeenCalled();

    prPreview.openModal('6099');
    await flushPromises();
    expect(input?.value).toBe('6099');
    expect(startPrPreview).not.toHaveBeenCalled();

    document.body.querySelector<HTMLFormElement>('form.prp')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(startPrPreview).toHaveBeenCalledExactlyOnceWith('6099');
  });
});
