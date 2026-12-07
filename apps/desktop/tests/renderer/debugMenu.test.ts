// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

const confirmMock = vi.fn().mockResolvedValue(true);

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: confirmMock }),
  };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

function flushPromises(): Promise<void> {
  return Promise.resolve()
    .then(() => nextTick())
    .then(() => Promise.resolve())
    .then(() => nextTick());
}

describe('DebugMenu capsule with PR preview and custom backend environment', () => {
  beforeEach(() => {
    vi.resetModules();
    confirmMock.mockClear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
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
        state: {
          available: true,
          enabled,
          overrides,
          appliedEnabled: enabled,
          appliedOverrides: enabled ? overrides : {},
        },
      };
    });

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
        active: {
          pr: 5970,
          commitSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          shortSha: 'a1b2c3d',
          branch: 'feat/preview',
          title: 'Preview support',
          builtAt: '2026-12-04T00:00:00.000Z',
          activatedAt: '2026-12-04T00:01:00.000Z',
          nativeIncluded: false,
          nativeFallback: false,
        },
        lastRollback: null,
      })),
      startPrPreview,
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
      getRuntimeEnvironmentState: vi.fn(async () => ({
        available: true,
        enabled: true,
        overrides: {
          KIMI_CODE_HOME: '~/.kimi-code-test',
          KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
        },
        appliedEnabled: true,
        appliedOverrides: {
          KIMI_CODE_HOME: '/Users/dev/.kimi-code-test',
          KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
        },
      })),
      saveRuntimeEnvironment,
    };

    const { default: DebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(DebugMenu) });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name: string) =>
      defineComponent({
        name: `StubIcon_${name}`,
        render: () => h('span', { 'data-icon': name }),
      }),
    );
    app.mount(host);
    await flushPromises();

    const root = host.querySelector<HTMLElement>('.dbg');
    expect(root?.classList.contains('dbg--pr')).toBe(true);

    const pill = host.querySelector<HTMLButtonElement>('.dbg-pill');
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain('PR #5970 · 自定义');
    expect(pill?.querySelector('.dbg-pill-pr-prefix')?.textContent).toBe('PR ');

    pill!.click();
    await flushPromises();

    const menuItems = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const labels = menuItems.map((el) => el.textContent?.trim() ?? '');
    expect(labels).toEqual(['PR 预览', '退出预览', '后台环境', '从正式版导入界面设置…']);

    const envItem = menuItems.find((el) => el.textContent?.trim() === '后台环境');
    envItem!.click();
    await flushPromises();

    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();
    expect(textarea?.disabled).toBe(false);
    expect(textarea?.value).toContain('"KIMI_CODE_HOME": "~/.kimi-code-test"');

    const defaultTab = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === '正式环境',
    );
    expect(defaultTab).toBeDefined();
    defaultTab!.click();
    await flushPromises();
    expect(textarea?.disabled).toBe(true);
    expect(textarea?.value).toContain('"KIMI_CODE_HOME": "~/.kimi-code-test"');

    const form = document.body.querySelector<HTMLFormElement>('form.re-form');
    expect(form).not.toBeNull();
    form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenCalledWith({
      enabled: false,
      rawJson: expect.stringContaining('"KIMI_CODE_HOME": "~/.kimi-code-test"'),
    });
  });
});
