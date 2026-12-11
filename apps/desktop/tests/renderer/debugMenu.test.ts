// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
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
    let runtimeState = {
      available: true,
      enabled: true,
      overrides: { KIMI_CODE_HOME: '~/.kimi-code-test', KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' },
      appliedEnabled: true,
      appliedOverrides: { KIMI_CODE_HOME: '/Users/dev/.kimi-code-test', KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' },
    };
    const saveRuntimeEnvironment = vi.fn(async ({ enabled, rawJson }: { enabled: boolean; rawJson: string }) => {
      const overrides = rawJson.trim() === '' ? {} : JSON.parse(rawJson);
      runtimeState = {
        available: true,
        enabled,
        overrides,
        appliedEnabled: enabled,
        appliedOverrides: enabled ? overrides : {},
      };
      return {
        status: 'saved' as const,
        state: runtimeState,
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
      getRuntimeEnvironmentState: vi.fn(async () => runtimeState),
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
    expect(host.querySelector('.dbg')?.classList.contains('dbg--test')).toBe(true);
    const pill = host.querySelector<HTMLButtonElement>('.dbg-pill');
    expect(pill?.textContent).toContain('PR #5970 · 测试环境');
    expect(pill?.querySelector('.dbg-pill-pr-prefix')?.textContent).toBe('PR ');

    pill!.click();
    await flushPromises();

    const radioItems = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    expect(radioItems.map((el) => el.textContent?.trim() ?? '')).toEqual([
      '正式环境',
      expect.stringContaining('测试环境'),
    ]);
    expect(radioItems[1]?.getAttribute('aria-checked')).toBe('true');
    expect(radioItems[1]?.textContent).toContain('api.example.com/coding/v1');

    const menuItems = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(menuItems.map((el) => el.textContent?.trim() ?? '')).toEqual([
      'PR 预览',
      '退出预览',
      '从正式版导入界面设置…',
    ]);

    document.body.querySelector<HTMLButtonElement>('[aria-label="配置测试环境"]')!.click();
    await flushPromises();

    expect(document.body.querySelector('.re-head')?.textContent).toContain('生效中');
    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea?.disabled).toBe(false);
    expect(textarea?.value).toContain('"KIMI_CODE_HOME": "~/.kimi-code-test"');

    Array.from(document.body.querySelectorAll<HTMLButtonElement>('.re-foot button'))
      .find((btn) => btn.textContent?.trim() === '切回正式环境')!
      .click();
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenCalledWith({
      enabled: false,
      rawJson: expect.stringContaining('"KIMI_CODE_HOME": "~/.kimi-code-test"'),
    });
    expect(host.querySelector('.dbg')?.classList.contains('dbg--test')).toBe(false);

    pill!.click();
    await flushPromises();
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
      .find((el) => el.textContent?.includes('测试环境'))!
      .click();
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenLastCalledWith({
      enabled: true,
      rawJson: expect.stringContaining('"KIMI_CODE_HOME": "~/.kimi-code-test"'),
    });
    expect(host.querySelector('.dbg')?.classList.contains('dbg--test')).toBe(true);

    pill!.click();
    await flushPromises();
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
      .find((el) => el.textContent?.trim() === '正式环境')!
      .click();
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenLastCalledWith({
      enabled: false,
      rawJson: expect.stringContaining('"KIMI_CODE_HOME": "~/.kimi-code-test"'),
    });
  });

  it('keeps Test Environment editor immediately editable in Production and enables Test Env on submit', async () => {
    const saveRuntimeEnvironment = vi.fn(async ({ enabled, rawJson }: { enabled: boolean; rawJson: string }) => {
      const overrides = rawJson.trim() === '' ? {} : JSON.parse(rawJson);
      return {
        status: 'relaunching' as const,
        state: { available: true, enabled, overrides, appliedEnabled: enabled, appliedOverrides: overrides },
      };
    });

    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: false })),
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
      startPrPreview: vi.fn(async () => ({ status: 'cancelled' as const })),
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

    expect(host.querySelector('.dbg')?.classList.contains('dbg--test')).toBe(false);
    host.querySelector<HTMLButtonElement>('.dbg-pill')!.click();
    await flushPromises();

    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
      .find((el) => el.textContent?.includes('测试环境'))!
      .click();
    await flushPromises();

    expect(document.body.querySelector('.re-head')?.textContent).not.toContain('生效中');
    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea')!;
    expect(textarea.disabled).toBe(false);
    expect(textarea.value).toBe('');

    textarea.value = JSON.stringify({ KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' });
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();

    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ui-dialog__foot button'))
      .find((btn) => btn.textContent?.trim() === '启用并重启')!;
    expect(submitBtn.disabled).toBe(false);

    submitBtn.click();
    await flushPromises();
    expect(saveRuntimeEnvironment).toHaveBeenCalledWith({
      enabled: true,
      rawJson: expect.stringContaining('"KIMI_CODE_BASE_URL":"https://api.example.com/coding/v1"'),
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

  it('keeps the macOS capsule clipped and side by side with the update button in narrow headers', () => {
    const styleOf = (rel: string) =>
      Array.from(
        readFileSync(new URL(rel, import.meta.url), 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g),
        (m) => m[1],
      ).join('\n');
    const dbgStyle = styleOf('../../src/renderer/components/DebugMenu.vue');
    const sidebarStyle = styleOf('../../src/renderer/components/Sidebar.vue');

    expect(dbgStyle).toMatch(/\.dbg-pill\s*\{[^}]*overflow:\s*hidden;/);
    expect(dbgStyle).toMatch(
      /@container sidebar-header \(max-width:\s*120px\)\s*\{[^@]*\.dbg--macos[^{]*\.dbg-pill\s*\{[^}]*padding:\s*var\(--space-1\);[^@]*\.dbg--macos[^{]*\.dbg-pill-text\s*\{[^}]*display:\s*none;/,
    );
    expect(sidebarStyle).toMatch(/\.side\.macos-desktop\.history-nav \.ch-tail\s*\{[^}]*max-width:\s*100%;/);
  });
});
