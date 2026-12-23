// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';

import type { ListImportableSessionsOptions } from '../../../src/renderer/core/api';
import {
  loadCliSessionImportNoticeDismissed,
  saveCliSessionImportNoticeDismissed,
  UI_PREFERENCE_KEYS,
  uiPreferences,
} from '../../../src/renderer/core/lib';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import {
  useCliSessionImportNotice,
  useConfirmDialog,
  type CliSessionImportNotice,
  type CliSessionImportNoticeEvent,
} from '../../../src/renderer/client/composables';
import { uiPreferencesStore } from '../../../src/renderer/client/stores/uiPreferences';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

const memStorage = new Map<string, string>();

const NOTICE_TITLE = 'Kimi Code CLI 新建的会话默认不在桌面端显示';

describe('useCliSessionImportNotice', () => {
  let app: App | undefined;
  let host: HTMLElement | undefined;
  const confirmDialog = useConfirmDialog();

  beforeEach(() => {
    memStorage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memStorage.get(key) ?? null,
      setItem: (key: string, value: string) => void memStorage.set(key, value),
      removeItem: (key: string) => void memStorage.delete(key),
      clear: () => memStorage.clear(),
    });
    uiPreferences.bind('http://127.0.0.1:58627');
    uiPreferencesStore().synced = true;
    confirmDialog.settle(false);
    vi.stubGlobal('kimiDesktop', {});
  });

  afterEach(() => {
    confirmDialog.settle(false);
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
    resetClientApi();
  });

  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  }

  function mountNotice(options: {
    total?: number;
    fail?: boolean;
    events?: CliSessionImportNoticeEvent[];
    overrides?: Parameters<typeof createFakeKimiWebApi>[0];
  }) {
    const listImportableSessions = options.fail
      ? vi.fn(async () => {
          throw new Error('server restarting');
        })
      : vi.fn(async (_options: ListImportableSessionsOptions) => ({
          total: options.total ?? 3,
          groups: [],
        }));
    initClientApi(createFakeKimiWebApi({ listImportableSessions, ...options.overrides }));
    host = document.createElement('div');
    document.body.append(host);
    let notice: CliSessionImportNotice | undefined;
    app = createApp({
      setup() {
        notice = useCliSessionImportNotice({ onEvent: (event) => options.events?.push(event) });
        return () => null;
      },
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    return { listImportableSessions, notice: notice! };
  }

  it('is never a candidate outside the desktop app', async () => {
    vi.stubGlobal('kimiDesktop', undefined);
    const { listImportableSessions, notice } = mountNotice({});
    await expect(notice.evaluate()).resolves.toBe(false);
    expect(listImportableSessions).not.toHaveBeenCalled();
  });

  it('is not a candidate once dismissed', async () => {
    saveCliSessionImportNoticeDismissed(true);
    const { listImportableSessions, notice } = mountNotice({});
    await expect(notice.evaluate()).resolves.toBe(false);
    expect(listImportableSessions).not.toHaveBeenCalled();
  });

  it('is a candidate when the desktop has CLI sessions to import, and only shows when asked', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { listImportableSessions, notice } = mountNotice({ events });

    await expect(notice.evaluate()).resolves.toBe(true);
    expect(listImportableSessions).toHaveBeenCalledWith({ target: 'desktop', clientKinds: ['cli'], limit: 1 });
    expect(confirmDialog.current.value).toBeNull();

    notice.show();
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(events).toEqual(['shown']);
  });

  it('is not a candidate when there are no CLI sessions or the request fails', async () => {
    const empty = mountNotice({ total: 0 });
    await expect(empty.notice.evaluate()).resolves.toBe(false);
    app?.unmount();

    const failed = mountNotice({ fail: true });
    await expect(failed.notice.evaluate()).resolves.toBe(false);
    expect(loadCliSessionImportNoticeDismissed()).toBe(false);
  });

  it('shows a single-button primary notice and latches dismissal on confirm', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { notice } = mountNotice({ events });
    notice.show();
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));

    expect(confirmDialog.current.value).toMatchObject({
      variant: 'primary',
      hideCancel: true,
      confirmLabel: '我知道了',
    });

    confirmDialog.settle(true);
    await vi.waitFor(() => expect(loadCliSessionImportNoticeDismissed()).toBe(true));
    expect(confirmDialog.current.value).toBeNull();
    expect(events).toEqual(['shown', 'acknowledge']);
  });

  it('latches dismissal when closed via the close button or Escape', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { notice } = mountNotice({ events });
    notice.show();
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));

    confirmDialog.settle(false);
    await vi.waitFor(() => expect(loadCliSessionImportNoticeDismissed()).toBe(true));
    expect(events).toEqual(['shown', 'dismiss']);
  });

  it('keeps the notice undismissed when superseded by another confirm dialog', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { notice } = mountNotice({ events });
    notice.show();
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));

    void confirmDialog.confirm({ title: 'Delete session?' });
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe('Delete session?'));
    await flushMicrotasks();

    expect(loadCliSessionImportNoticeDismissed()).toBe(false);
    expect(events).toEqual(['shown']);
  });

  it('waits for an already-open confirm dialog to settle before showing the notice', async () => {
    void confirmDialog.confirm({ title: 'Quit Kimi Code?' });
    const events: CliSessionImportNoticeEvent[] = [];
    const { notice } = mountNotice({ events });

    notice.show();
    await flushMicrotasks();
    expect(confirmDialog.current.value?.title).toBe('Quit Kimi Code?');

    confirmDialog.settle(true);
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(events).toEqual(['shown']);
  });

  it('waits for server preference sync and honors a dismissal stored on the server', async () => {
    uiPreferences.bind('http://127.0.0.1:58629');
    uiPreferencesStore().synced = false;
    const snapshot = deferred<{ revision: number; values: Record<string, unknown> }>();
    const getUiPreferences = vi.fn(() => snapshot.promise);
    const { listImportableSessions, notice } = mountNotice({ overrides: { getUiPreferences } });

    const result = notice.evaluate();
    await flushMicrotasks();
    expect(listImportableSessions).not.toHaveBeenCalled();

    snapshot.resolve({
      revision: 1,
      values: { [UI_PREFERENCE_KEYS.cliSessionImportNoticeDismissed]: true },
    });
    await uiPreferencesStore().refresh();
    await nextTick();

    await expect(result).resolves.toBe(false);
    expect(listImportableSessions).not.toHaveBeenCalled();
  });

  it('becomes a candidate after server preference sync confirms the notice was not dismissed', async () => {
    uiPreferences.bind('http://127.0.0.1:58630');
    uiPreferencesStore().synced = false;
    const snapshot = deferred<{ revision: number; values: Record<string, unknown> }>();
    const getUiPreferences = vi.fn(() => snapshot.promise);
    const { listImportableSessions, notice } = mountNotice({ overrides: { getUiPreferences } });

    const result = notice.evaluate();
    snapshot.resolve({ revision: 1, values: {} });
    await uiPreferencesStore().refresh();
    await nextTick();

    await expect(result).resolves.toBe(true);
    expect(listImportableSessions).toHaveBeenCalledTimes(1);
  });
});
