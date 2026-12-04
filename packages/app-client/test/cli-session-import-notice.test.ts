// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, ref, type App, type Ref } from 'vue';

import {
  loadCliSessionImportNoticeDismissed,
  saveCliSessionImportNoticeDismissed,
  uiPreferences,
} from '@moonshot-ai/app-core/lib';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

import { initClientApi, resetClientApi } from '../src/client/api';
import {
  useCliSessionImportNotice,
  useConfirmDialog,
  type CliSessionImportNoticeEvent,
} from '../src/composables';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

const memStorage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memStorage.get(key) ?? null,
  setItem: (key: string, value: string) => void memStorage.set(key, value),
  removeItem: (key: string) => void memStorage.delete(key),
  clear: () => memStorage.clear(),
});

const NOTICE_TITLE = 'Kimi Code CLI 新建的会话默认不在桌面端显示';

describe('useCliSessionImportNotice', () => {
  let app: App | undefined;
  let host: HTMLElement | undefined;
  const confirmDialog = useConfirmDialog();

  beforeEach(() => {
    memStorage.clear();
    uiPreferences.bind('http://127.0.0.1:58627');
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
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => memStorage.get(key) ?? null,
      setItem: (key: string, value: string) => void memStorage.set(key, value),
      removeItem: (key: string) => void memStorage.delete(key),
      clear: () => memStorage.clear(),
    });
  });

  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  }

  function mountNotice(options: {
    enabled?: Ref<boolean>;
    hasHiddenCliSessions?: boolean;
    fail?: boolean;
    events?: CliSessionImportNoticeEvent[];
  }) {
    const getHiddenCliSessionsStatus = options.fail
      ? vi.fn(async () => {
          throw new Error('server restarting');
        })
      : vi.fn(async () => ({
          hasHiddenCliSessions: options.hasHiddenCliSessions ?? true,
        }));
    initClientApi(createFakeKimiWebApi({ getHiddenCliSessionsStatus }));
    const enabled = options.enabled ?? ref(true);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      setup() {
        useCliSessionImportNotice({
          enabled,
          onEvent: (event) => options.events?.push(event),
        });
        return () => null;
      },
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    return { getHiddenCliSessionsStatus, enabled };
  }

  it('does not probe outside the desktop app', async () => {
    vi.stubGlobal('kimiDesktop', undefined);
    const { getHiddenCliSessionsStatus } = mountNotice({});
    await flushMicrotasks();
    expect(getHiddenCliSessionsStatus).not.toHaveBeenCalled();
  });

  it('waits until enabled and skips probing when already dismissed', async () => {
    saveCliSessionImportNoticeDismissed(true);
    const dismissedProbe = mountNotice({});
    await flushMicrotasks();
    expect(dismissedProbe.getHiddenCliSessionsStatus).not.toHaveBeenCalled();
    app?.unmount();

    saveCliSessionImportNoticeDismissed(false);
    memStorage.clear();
    uiPreferences.bind('http://127.0.0.1:58628');
    const enabled = ref(false);
    const pending = mountNotice({ enabled });
    await flushMicrotasks();
    expect(pending.getHiddenCliSessionsStatus).not.toHaveBeenCalled();

    enabled.value = true;
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(pending.getHiddenCliSessionsStatus).toHaveBeenCalledTimes(1);
  });

  it('does not open the dialog or mark dismissed when there are no hidden CLI sessions', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { getHiddenCliSessionsStatus } = mountNotice({ hasHiddenCliSessions: false, events });
    await vi.waitFor(() => expect(getHiddenCliSessionsStatus).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    expect(confirmDialog.current.value).toBeNull();
    expect(loadCliSessionImportNoticeDismissed()).toBe(false);
    expect(events).toEqual([]);
  });

  it('shows a single-button primary notice and latches dismissal on confirm', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    mountNotice({ events });
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));

    expect(confirmDialog.current.value).toMatchObject({
      variant: 'primary',
      hideCancel: true,
      confirmLabel: '我知道了',
    });
    expect(events).toEqual(['shown']);

    confirmDialog.settle(true);
    await vi.waitFor(() => expect(loadCliSessionImportNoticeDismissed()).toBe(true));
    expect(confirmDialog.current.value).toBeNull();
    expect(events).toEqual(['shown', 'acknowledge']);
  });

  it('latches dismissal when closed via the close button or Escape', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    mountNotice({ events });
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));

    confirmDialog.settle(false);
    await vi.waitFor(() => expect(loadCliSessionImportNoticeDismissed()).toBe(true));
    expect(events).toEqual(['shown', 'dismiss']);
  });

  it('does not mark dismissed when superseded by another confirm dialog', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    mountNotice({ events });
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
    const { getHiddenCliSessionsStatus } = mountNotice({ events });

    await vi.waitFor(() => expect(getHiddenCliSessionsStatus).toHaveBeenCalledTimes(1));
    await flushMicrotasks();
    expect(confirmDialog.current.value?.title).toBe('Quit Kimi Code?');
    expect(events).toEqual([]);

    confirmDialog.settle(true);
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(events).toEqual(['shown']);
  });

  it('leaves dismissal untouched when the status request fails', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { getHiddenCliSessionsStatus } = mountNotice({ fail: true, events });

    await vi.waitFor(() => expect(getHiddenCliSessionsStatus).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    expect(confirmDialog.current.value).toBeNull();
    expect(loadCliSessionImportNoticeDismissed()).toBe(false);
    expect(events).toEqual([]);
  });
});
