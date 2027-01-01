// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import ConfirmDialog from '../../../src/renderer/features/dialogs/ConfirmDialog.vue';
import SessionAccessBanner from '../../../src/renderer/features/composer/SessionAccessBanner.vue';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let app: App | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
  host.remove();
  vi.restoreAllMocks();
});

function mountWithProviders(root: () => ReturnType<typeof h>): void {
  app = createApp({ render: root });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(
    IconResolverKey,
    (name: string) =>
      defineComponent({
        setup: () => () => h('svg', { 'data-icon': name }),
      }),
  );
  app.mount(host);
}

describe('SessionAccessBanner', () => {
  it('renders text and both action buttons and emits reload / takeOver callbacks', async () => {
    const onReload = vi.fn();
    const onTakeOver = vi.fn();
    mountWithProviders(() =>
      h(SessionAccessBanner, {
        text: '已被 Kimi Code CLI 接管 · 当前窗口只读',
        reloadLabel: '重新加载',
        takeOverLabel: '强行接管',
        onReload,
        onTakeOver,
      }),
    );
    await nextTick();
    expect(host.textContent).toContain('已被 Kimi Code CLI 接管');
    expect(host.textContent).toContain('重新加载');
    expect(host.textContent).toContain('强行接管');
    expect(host.querySelector('.session-access-banner__takeover')?.classList).toContain('ui-button--secondary');
    expect(host.querySelector('.session-access-banner__dot')).not.toBeNull();
    expect(host.querySelector('.session-access-banner__draft')).toBeNull();

    const buttons = [...host.querySelectorAll('button')];
    buttons[0]?.click();
    buttons[1]?.click();
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onTakeOver).toHaveBeenCalledTimes(1);
  });

  it('shows a single-line draft preview and pending-send tooltip when a draft is kept', async () => {
    mountWithProviders(() =>
      h(SessionAccessBanner, {
        text: 'In use by Kimi Code CLI (PID 77)',
        draftText: '  first line\nsecond   line ',
        reloadLabel: 'Reload',
        takeOverLabel: 'Force take over',
        takeOverTitle: 'Your draft will be sent after takeover',
      }),
    );
    await nextTick();
    expect(host.querySelector('.session-access-banner__draft')?.textContent).toBe('first line second line');
    expect(host.querySelector('.session-access-banner__draft')?.getAttribute('title')).toBe('first line second line');
    expect(host.querySelector('.session-access-banner__text')?.getAttribute('title')).toBe('In use by Kimi Code CLI (PID 77)');
    expect(host.querySelector<HTMLButtonElement>('.session-access-banner__takeover')?.title).toBe(
      'Your draft will be sent after takeover',
    );
  });

  it('disables actions while busy', async () => {
    const onReload = vi.fn();
    const onTakeOver = vi.fn();
    mountWithProviders(() =>
      h(SessionAccessBanner, {
        text: '只读',
        reloadLabel: '重新加载',
        takeOverLabel: '强行接管',
        busy: true,
        onReload,
        onTakeOver,
      }),
    );
    await nextTick();
    for (const button of host.querySelectorAll('button')) button.click();
    expect(onReload).not.toHaveBeenCalled();
    expect(onTakeOver).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog loading close button', () => {
  it('hides the X close button while loading and shows it when idle', async () => {
    mountWithProviders(() =>
      h(ConfirmDialog, {
        open: true,
        title: '会话仍被占用',
        message: '正在协商',
        variant: 'danger',
        loading: true,
        confirmLabel: '接管',
        cancelLabel: '取消',
      }),
    );
    await nextTick();
    expect(document.querySelector('.ui-dialog__close')).toBeNull();

    app?.unmount();
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
    mountWithProviders(() =>
      h(ConfirmDialog, {
        open: true,
        title: '会话仍被占用',
        message: '确认接管？',
        variant: 'danger',
        loading: false,
        confirmLabel: '接管',
        cancelLabel: '取消',
      }),
    );
    await nextTick();
    expect(document.querySelector('.ui-dialog__close')).not.toBeNull();
  });
});
