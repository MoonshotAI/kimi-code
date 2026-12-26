// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';

const confirmMock = vi.fn().mockResolvedValue(true);
const refreshPluginsMock = vi.fn().mockResolvedValue(undefined);

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: confirmMock }),
    usePlugins: () => ({ ...actual.usePlugins(), refresh: refreshPluginsMock }),
  };
});

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flushPromises = (): Promise<void> =>
  Promise.resolve().then(() => nextTick()).then(() => Promise.resolve()).then(() => nextTick());

describe('DebugMenu capsule with PR preview and custom backend environment', () => {
  beforeEach(() => {
    vi.resetModules();
    confirmMock.mockClear();
    refreshPluginsMock.mockClear();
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

  it('shows Not latest while a new PR commit is building, switches to Update ready when published, and updates in one click', async () => {
    const activeInfo = {
      pr: 12345,
      commitSha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      shortSha: 'a1b2c3d',
      branch: 'feat/preview',
      builtAt: '2026-12-04T00:00:00.000Z',
      activatedAt: '2026-12-04T00:01:00.000Z',
      nativeIncluded: false,
      nativeFallback: false,
    };
    let currentState = {
      available: true,
      hostVersion: '1.40.0-canary.2',
      active: activeInfo,
      lastRollback: null,
      update: {
        latestCommitSha: 'e5f6a7b8e5f6a7b8e5f6a7b8e5f6a7b8e5f6a7b8',
        latestShortSha: 'e5f6a7b',
        phase: 'pending' as 'pending' | 'ready',
      },
    };
    const stateListeners: Array<(next: typeof currentState) => void> = [];
    const startPrPreview = vi.fn(async () => ({ status: 'relaunching' as const, info: activeInfo }));

    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true })),
      getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
      checkForUpdates: vi.fn(async () => ({ outcome: 'latest' })),
      onUpdateStatus: vi.fn(() => () => {}),
      downloadUpdate: vi.fn(async () => {}),
      installUpdate: vi.fn(async () => {}),
      getPrPreviewState: vi.fn(async () => currentState),
      checkPrPreviewUpdate: vi.fn(async () => currentState),
      startPrPreview,
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
      onPrPreviewState: vi.fn((cb: (next: typeof currentState) => void) => {
        stateListeners.push(cb);
        return () => {
          const idx = stateListeners.indexOf(cb);
          if (idx !== -1) stateListeners.splice(idx, 1);
        };
      }),
      getRuntimeEnvironmentState: vi.fn(async () => ({
        available: true,
        enabled: false,
        overrides: {},
        appliedEnabled: false,
        appliedOverrides: {},
      })),
      saveRuntimeEnvironment: vi.fn(),
    };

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

    const dbg = host.querySelector('.dbg');
    expect(dbg?.classList.contains('dbg--pr-outdated')).toBe(true);
    expect(dbg?.classList.contains('dbg--pr-ready')).toBe(false);
    const pill = host.querySelector<HTMLButtonElement>('.dbg-pill')!;
    expect(pill.textContent).toContain('PR #12345 · 非最新');
    expect(pill.querySelector('[data-icon="clock"]')).not.toBeNull();

    pill.click();
    await flushPromises();
    expect(document.body.querySelector('.dbg-build')?.textContent).toContain('非最新 · 最新提交 e5f6a7b 构建中');
    expect(
      Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).some((el) =>
        el.textContent?.includes('更新至最新预览'),
      ),
    ).toBe(false);

    pill.click();
    await flushPromises();

    currentState = {
      ...currentState,
      update: { ...currentState.update, phase: 'ready' },
    };
    for (const cb of stateListeners) {
      cb(currentState);
    }
    await flushPromises();

    expect(dbg?.classList.contains('dbg--pr-outdated')).toBe(false);
    expect(dbg?.classList.contains('dbg--pr-ready')).toBe(true);
    expect(pill.textContent).toContain('PR #12345 · 可更新');
    expect(pill.querySelector('[data-icon="download"]')).not.toBeNull();

    pill.click();
    await flushPromises();
    expect(document.body.querySelector('.dbg-build')?.textContent).toContain('最新提交 e5f6a7b 预览包已就绪');
    const updateMenuItem = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('更新至最新预览（e5f6a7b）'),
    );
    expect(updateMenuItem).toBeDefined();

    updateMenuItem!.click();
    await flushPromises();
    expect(prPreview.modalOpen.value).toBe(false);
    expect(startPrPreview).toHaveBeenCalledExactlyOnceWith('12345');
  });

  it('opens a PR preview in an additional window from the dialog with confirmation and inline errors', async () => {
    const info = {
      pr: 6054,
      commitSha: 'abcdef0123456789abcdef0123456789abcdef01',
      shortSha: 'abcdef0',
      branch: 'feat/preview',
      builtAt: '2026-12-25T00:00:00.000Z',
      activatedAt: '2026-12-25T00:01:00.000Z',
      nativeIncluded: false,
      nativeFallback: false,
    };
    const openPrPreviewWindow = vi.fn(async (input: string) =>
      input === '6054'
        ? { status: 'opened' as const, info }
        : { status: 'error' as const, code: 'invalid-pr' as const, message: 'bad input' },
    );
    const startPrPreview = vi.fn(async () => ({ status: 'cancelled' as const }));
    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true })),
      getPrPreviewState: vi.fn(async () => ({
        available: true,
        hostVersion: '1.40.0-canary.2',
        active: null,
        lastRollback: null,
      })),
      startPrPreview,
      openPrPreviewWindow,
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview: vi.fn(async () => ({ status: 'relaunching' })),
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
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

    const findOpenBtn = (): HTMLButtonElement =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('form.prp .prp-actions button')).find(
        (el) => el.textContent?.trim() === '在额外窗口打开',
      )!;
    findOpenBtn().click();
    await flushPromises();

    expect(openPrPreviewWindow).toHaveBeenCalledExactlyOnceWith('6054');
    expect(startPrPreview).not.toHaveBeenCalled();
    expect(prPreview.modalOpen.value).toBe(true);
    expect(document.body.querySelector('.prp-success')?.textContent).toContain(`已在额外窗口打开 PR #${info.pr}（${info.shortSha}）`);
    expect(findOpenBtn().disabled).toBe(false);

    const input = document.body.querySelector<HTMLInputElement>('form.prp input')!;
    input.value = 'bad';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect(document.body.querySelector('.prp-success')).toBeNull();

    findOpenBtn().click();
    await flushPromises();
    expect(openPrPreviewWindow).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('.prp-error')?.textContent).toContain('请输入有效的 PR 号');
  });

  it('uses close-window and open-in-new-window actions in extra-window menu and dialog without update state', async () => {
    vi.stubGlobal('__KIMI_CLIENT_VERSION__', '1.8.0-canary.1');
    const activeInfo = {
      pr: 7165,
      commitSha: '4d70788af3889e8b71a54c973c263be149fe47c7',
      shortSha: '4d70788',
      branch: 'feat/pr-preview-extra-window',
      builtAt: '2026-12-25T00:00:00.000Z',
      activatedAt: '2026-12-25T00:01:00.000Z',
      nativeIncluded: false,
      nativeFallback: false,
    };
    const extraState = {
      available: true,
      hostVersion: '1.8.0',
      active: activeInfo,
      lastRollback: null,
      update: {
        latestCommitSha: 'e5f6a7b8e5f6a7b8e5f6a7b8e5f6a7b8e5f6a7b8',
        latestShortSha: 'e5f6a7b',
        phase: 'ready' as const,
      },
      extraWindow: true,
    };
    const checkPrPreviewUpdate = vi.fn(async () => extraState);
    const startPrPreview = vi.fn(async () => ({ status: 'cancelled' as const }));
    const openPrPreviewWindow = vi.fn(async () => ({ status: 'opened' as const, info: { ...activeInfo, pr: 7140 } }));
    const exitPrPreview = vi.fn(async () => ({ status: 'relaunching' as const }));

    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({ enabled: true, isCanaryBuild: true, isRealCanaryBuild: true })),
      getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
      checkForUpdates: vi.fn(async () => ({ outcome: 'latest' })),
      onUpdateStatus: vi.fn(() => () => {}),
      downloadUpdate: vi.fn(async () => {}),
      installUpdate: vi.fn(async () => {}),
      getPrPreviewState: vi.fn(async () => extraState),
      checkPrPreviewUpdate,
      startPrPreview,
      openPrPreviewWindow,
      cancelPrPreviewDownload: vi.fn(async () => {}),
      exitPrPreview,
      dismissPrPreviewRollback: vi.fn(async () => {}),
      onPrPreviewProgress: vi.fn(() => () => {}),
      onPrPreviewState: vi.fn(() => () => {}),
      getRuntimeEnvironmentState: vi.fn(async () => ({
        available: true,
        enabled: false,
        overrides: {},
        appliedEnabled: false,
        appliedOverrides: {},
      })),
      saveRuntimeEnvironment: vi.fn(),
    };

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
    expect(pill.textContent?.trim()).toBe(`PR #${activeInfo.pr}`);
    expect(pill.textContent).not.toContain('可更新');
    expect(pill.textContent).not.toContain('非最新');
    expect(pill.textContent).not.toContain('更新中');
    expect(host.querySelector('.dbg')?.classList.contains('dbg--pr-ready')).toBe(false);

    pill.click();
    await flushPromises();

    const buildText = document.body.querySelector('.dbg-build')?.textContent ?? '';
    expect(buildText).toContain(`PR #${activeInfo.pr} · 4d70788`);
    expect(buildText).toContain('feat/pr-preview-extra-window');
    expect(buildText).not.toContain('宿主');
    expect(document.body.querySelector('.dbg-build-time')?.textContent?.trim()).toBe('v1.8.0-canary.1');
    expect(Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((el) => el.textContent?.trim())).toEqual([
      'PR 预览',
      '关闭预览窗口',
    ]);
    expect(document.body.querySelectorAll('[role="menuitemradio"]').length).toBe(0);
    expect(document.body.querySelectorAll('.dbg-menu [role="separator"]').length).toBe(1);
    expect(checkPrPreviewUpdate).not.toHaveBeenCalled();

    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((el) => el.textContent?.trim() === 'PR 预览')!
      .click();
    await flushPromises();

    expect(document.body.querySelector('.prp-current-status')).toBeNull();
    const actionButtons = Array.from(document.body.querySelectorAll<HTMLButtonElement>('form.prp .prp-actions button'));
    expect(actionButtons.map((el) => el.textContent?.trim())).toEqual(['关闭预览窗口', '在额外窗口打开']);
    expect(actionButtons[1]?.classList.contains('ui-button--primary')).toBe(true);

    const input = document.body.querySelector<HTMLInputElement>('form.prp input')!;
    input.value = '7140';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    document.body.querySelector<HTMLFormElement>('form.prp')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(openPrPreviewWindow).toHaveBeenCalledExactlyOnceWith('7140');
    expect(startPrPreview).not.toHaveBeenCalled();
    expect(checkPrPreviewUpdate).not.toHaveBeenCalled();
    expect(document.body.querySelector('.prp-success')?.textContent).toContain('已在额外窗口打开');

    actionButtons[0]!.click();
    await flushPromises();
    expect(exitPrPreview).toHaveBeenCalledOnce();
  });

  it('lists all stage="canary" features in DebugMenu with Off-in-Stable status, toggles them via configStore, and locks env-forced entries', async () => {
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
      startPrPreview: vi.fn(async () => ({ status: 'cancelled' as const })),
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

    const setConfig = vi.fn().mockResolvedValue({ providers: {} });
    const getMeta = vi.fn().mockResolvedValue(null);

    const { IconResolverKey: DynamicIconResolverKey } = await import('../../src/renderer/ui');
    const { createFakeKimiWebApi } = await import('../../src/renderer/client/testing');
    const { initClientApi, resetClientApi } = await import('../../src/renderer/client/client');
    const { configStore } = await import('../../src/renderer/client/stores');
    const { default: DebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');

    initClientApi(createFakeKimiWebApi({ setConfig, getMeta } as never));
    configStore().experimentalBeta = {
      profile: 'desktop',
      enabled: false,
      source: 'default',
      env: 'KIMI_CODE_EXPERIMENTAL_FLAG',
    };
    configStore().experimentalFeatures = [
      {
        id: 'tower',
        title: 'Tower mode',
        description: 'Multi-agent mode',
        env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
        stage: 'experimental',
        effectTiming: 'restart',
        enabled: true,
        active: true,
        source: 'config',
      },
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
      {
        id: 'next_canary_capability',
        title: 'Next Canary capability',
        description: 'Future canary-gated feature',
        env: 'KIMI_CODE_EXPERIMENTAL_NEXT_CANARY',
        stage: 'canary',
        effectTiming: 'immediate',
        enabled: true,
        active: true,
        source: 'env',
      },
    ];
    configStore().experimentalFlags = {
      tower: true,
      ui_plugins: true,
      next_canary_capability: true,
    };

    try {
      const i18n = createKimiI18n({ locale: 'zh' });
      host = document.createElement('div');
      document.body.append(host);
      app = createApp({ render: () => h(DebugMenu) });
      app.use(i18n);
      app.provide(DynamicIconResolverKey, (name: string) =>
        defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
      );
      app.mount(host);
      await flushPromises();

      const pill = host.querySelector<HTMLButtonElement>('.dbg-pill')!;
      pill.click();
      await flushPromises();

      expect(document.body.querySelector('.dbg-section-label')?.textContent).toBe('Canary 先行功能');

      const checkboxItems = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'),
      );
      expect(checkboxItems).toHaveLength(2);

      const uiPluginsItem = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="debug-menu-canary-feature-ui_plugins"]',
      )!;
      expect(uiPluginsItem.getAttribute('aria-checked')).toBe('true');
      expect(uiPluginsItem.disabled).toBe(false);
      expect(uiPluginsItem.textContent).toContain('UI 扩展');
      expect(uiPluginsItem.textContent).toContain('Canary 默认开启 · 正式版未开放');

      const lockedItem = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="debug-menu-canary-feature-next_canary_capability"]',
      )!;
      expect(lockedItem.getAttribute('aria-checked')).toBe('true');
      expect(lockedItem.disabled).toBe(true);
      expect(lockedItem.textContent).toContain('Next Canary capability');
      expect(lockedItem.textContent).toContain('正式版未开放 · 由 KIMI_CODE_EXPERIMENTAL_NEXT_CANARY 控制');

      uiPluginsItem.click();
      await vi.waitFor(() => expect(uiPluginsItem.getAttribute('aria-checked')).toBe('false'));
      expect(setConfig).toHaveBeenCalledWith({
        experimental: { desktop: { ui_plugins: false } },
      });
      expect(uiPluginsItem.textContent).toContain('已临时关闭 · 正式版未开放');

      i18n.global.locale.value = 'en';
      await flushPromises();
      expect(document.body.querySelector('.dbg-section-label')?.textContent).toBe('Canary-only features');
      expect(uiPluginsItem.textContent).toContain('UI extensions');
      expect(uiPluginsItem.textContent).toContain('Temporarily off · Off in Stable');

      uiPluginsItem.click();
      await vi.waitFor(() => expect(uiPluginsItem.getAttribute('aria-checked')).toBe('true'));
      expect(setConfig).toHaveBeenLastCalledWith({
        experimental: { desktop: { ui_plugins: true } },
      });
      expect(refreshPluginsMock).toHaveBeenCalledTimes(2);
      expect(refreshPluginsMock).toHaveBeenCalledWith(true);
      expect(uiPluginsItem.textContent).toContain('On in Canary · Off in Stable');
    } finally {
      configStore().resetConfig();
      resetClientApi();
    }
  });

  it('exposes only stage="canary" toggles in packaged Preview builds when canary.enabled is false, and stays hidden in Stable', async () => {
    vi.stubGlobal('__KIMI_CLIENT_VERSION__', '1.9.0-preview.1');
    (globalThis as { kimiDesktop?: unknown }).kimiDesktop = {
      getCanaryInfo: vi.fn(async () => ({
        enabled: false,
        isCanaryBuild: false,
        isRealCanaryBuild: false,
      })),
      getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
      checkForUpdates: vi.fn(async () => ({ outcome: 'latest' })),
      onUpdateStatus: vi.fn(() => () => {}),
      downloadUpdate: vi.fn(async () => {}),
      installUpdate: vi.fn(async () => {}),
      getPrPreviewState: vi.fn(async () => ({
        available: false,
        hostVersion: '1.9.0-preview.1',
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
      saveRuntimeEnvironment: vi.fn(),
    };

    const setConfig = vi.fn().mockResolvedValue({ providers: {} });
    const getMeta = vi.fn().mockResolvedValue(null);

    const { IconResolverKey: DynamicIconResolverKey } = await import('../../src/renderer/ui');
    const { createFakeKimiWebApi } = await import('../../src/renderer/client/testing');
    const { initClientApi, resetClientApi } = await import('../../src/renderer/client/client');
    const { useCanaryChannel } = await import('../../src/renderer/client/composables');
    const { configStore } = await import('../../src/renderer/client/stores');
    const { default: DebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');

    const canaryState = useCanaryChannel();
    canaryState.enabled.value = false;
    canaryState.isCanaryBuild.value = false;
    canaryState.isRealCanaryBuild.value = false;

    initClientApi(createFakeKimiWebApi({ setConfig, getMeta } as never));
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
    configStore().experimentalFlags = { ui_plugins: true };

    try {
      const i18n = createKimiI18n({ locale: 'zh' });
      host = document.createElement('div');
      document.body.append(host);
      app = createApp({ render: () => h(DebugMenu) });
      app.use(i18n);
      app.provide(DynamicIconResolverKey, (name: string) =>
        defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
      );
      app.mount(host);
      await flushPromises();

      const pill = host.querySelector<HTMLButtonElement>('.dbg-pill');
      expect(pill).not.toBeNull();
      pill!.click();
      await flushPromises();

      expect(document.body.querySelector('.dbg-build')?.textContent).toContain('v1.9.0-preview.1');
      expect(document.body.querySelectorAll('[role="menuitemradio"]')).toHaveLength(0);
      expect(document.body.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
      expect(document.body.querySelectorAll('.dbg-menu [role="separator"]')).toHaveLength(1);

      const uiPluginsItem = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="debug-menu-canary-feature-ui_plugins"]',
      )!;
      expect(uiPluginsItem.getAttribute('aria-checked')).toBe('true');
      uiPluginsItem.click();
      await vi.waitFor(() => expect(uiPluginsItem.getAttribute('aria-checked')).toBe('false'));
      expect(setConfig).toHaveBeenCalledWith({
        experimental: { desktop: { ui_plugins: false } },
      });
      expect(refreshPluginsMock).toHaveBeenCalledWith(true);

      app.unmount();
      app = undefined;
      host.remove();
      host = undefined;

      vi.resetModules();
      vi.stubGlobal('__KIMI_CLIENT_VERSION__', '1.9.0');
      const { default: StableDebugMenu } = await import('../../src/renderer/components/DebugMenu.vue');
      host = document.createElement('div');
      document.body.append(host);
      app = createApp({ render: () => h(StableDebugMenu) });
      app.use(createKimiI18n({ locale: 'zh' }));
      app.provide(DynamicIconResolverKey, (name: string) =>
        defineComponent({ name: `StubIcon_${name}`, render: () => h('span', { 'data-icon': name }) }),
      );
      app.mount(host);
      await flushPromises();
      expect(host.querySelector('.dbg-pill')).toBeNull();
    } finally {
      configStore().resetConfig();
      resetClientApi();
      vi.unstubAllGlobals();
    }
  });
});
