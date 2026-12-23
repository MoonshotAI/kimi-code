// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import Toast from '../../../src/renderer/ui/components/ui/Toast.vue';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { operationFailureNotice } from '../../../src/renderer/client/stores/warnings';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  resetKimiClientDeps();
  vi.unstubAllGlobals();
});

describe('Toast diagnostics session title', () => {
  it('renders and copies the session title right before Session ID in Chinese diagnostics', async () => {
    const i18n = createKimiI18n({ locale: 'zh' });
    setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const notice = operationFailureNotice(
      'refreshAllProviders',
      new Error('TimeoutError: signal timed out'),
      {
        sessionId: 'session_b61f2e2c-7cd4-4d40-b8c7-1df368e4db88',
        sessionTitle: '重构登录鉴权与 Token 刷新',
      },
      { connection: 'connected' },
    );

    app = createApp({
      render: () =>
        h(Toast, {
          variant: 'danger',
          title: notice.title,
          message: notice.message,
          details: notice.details,
          duration: 0,
        }),
    });
    app.use(i18n);
    app.mount(host);
    await nextTick();

    const links = Array.from(host.querySelectorAll<HTMLButtonElement>('button.ui-toast__link'));
    const showBtn = links.find((btn) => btn.textContent?.includes('查看详情'));
    const copyBtn = links.find((btn) => btn.textContent?.includes('复制诊断信息'));
    expect(showBtn).toBeDefined();
    expect(copyBtn).toBeDefined();

    showBtn!.click();
    await nextTick();

    const rows = Array.from(host.querySelectorAll('.ui-toast__detail-row')).map((row) => ({
      dt: row.querySelector('dt')?.textContent,
      dd: row.querySelector('dd')?.textContent,
    }));
    expect(rows.slice(0, 4)).toEqual([
      { dt: '操作', dd: 'refreshAllProviders' },
      { dt: '会话', dd: '重构登录鉴权与 Token 刷新' },
      { dt: 'Session ID', dd: 'session_b61f2e2c-7cd4-4d40-b8c7-1df368e4db88' },
      { dt: '连接状态', dd: 'connected' },
    ]);

    copyBtn!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const copiedText = writeText.mock.calls[0]?.[0] ?? '';
    expect(copiedText).toContain(
      [
        '诊断信息:',
        '操作: refreshAllProviders',
        '会话: 重构登录鉴权与 Token 刷新',
        'Session ID: session_b61f2e2c-7cd4-4d40-b8c7-1df368e4db88',
        '连接状态: connected',
      ].join('\n'),
    );
  });

  it('omits the session title row from both the panel and copied text when untitled', async () => {
    const i18n = createKimiI18n({ locale: 'en' });
    setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
    const writeText = vi.fn((_text: string) => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const notice = operationFailureNotice(
      'refreshAllProviders',
      new Error('boom'),
      {
        sessionId: 'session_untitled_1',
        sessionTitle: '   ',
      },
      { connection: 'connected' },
    );

    app = createApp({
      render: () =>
        h(Toast, {
          variant: 'danger',
          title: notice.title,
          message: notice.message,
          details: notice.details,
          duration: 0,
        }),
    });
    app.use(i18n);
    app.mount(host);
    await nextTick();

    const links = Array.from(host.querySelectorAll<HTMLButtonElement>('button.ui-toast__link'));
    links.find((btn) => btn.textContent?.includes('Show details'))!.click();
    await nextTick();

    const labels = Array.from(host.querySelectorAll('.ui-toast__detail-row dt')).map((el) => el.textContent);
    expect(labels).toContain('Session ID');
    expect(labels).not.toContain('Session');

    links.find((btn) => btn.textContent?.includes('Copy diagnostics'))!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const copiedText = writeText.mock.calls[0]?.[0] ?? '';
    expect(copiedText).toContain('Operation: refreshAllProviders\nSession ID: session_untitled_1');
    expect(copiedText).not.toContain('\nSession: ');
  });
});
