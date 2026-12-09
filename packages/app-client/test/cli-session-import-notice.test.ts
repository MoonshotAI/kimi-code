// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App, type Ref } from 'vue';

import type { ListImportableSessionsOptions } from '@moonshot-ai/app-core/api';
import {
  loadCliSessionImportNoticeDismissed,
  saveCliSessionImportNoticeDismissed,
  UI_PREFERENCE_KEYS,
  uiPreferences,
} from '@moonshot-ai/app-core/lib';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';

import { initClientApi, resetClientApi } from '../src/client/api';
import {
  useCliSessionImportNotice,
  useConfirmDialog,
  type CliSessionImportNoticeEvent,
} from '../src/composables';
import { uiPreferencesStore } from '../src/stores/uiPreferences';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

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
    enabled?: Ref<boolean>;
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
    return { listImportableSessions, enabled };
  }

  it('does not probe outside the desktop app', async () => {
    vi.stubGlobal('kimiDesktop', undefined);
    const { listImportableSessions } = mountNotice({});
    await flushMicrotasks();
    expect(listImportableSessions).not.toHaveBeenCalled();
  });

  it('waits until enabled and skips probing when already dismissed', async () => {
    saveCliSessionImportNoticeDismissed(true);
    const dismissedProbe = mountNotice({});
    await flushMicrotasks();
    expect(dismissedProbe.listImportableSessions).not.toHaveBeenCalled();
    app?.unmount();

    saveCliSessionImportNoticeDismissed(false);
    memStorage.clear();
    uiPreferences.bind('http://127.0.0.1:58628');
    const enabled = ref(false);
    const pending = mountNotice({ enabled });
    await flushMicrotasks();
    expect(pending.listImportableSessions).not.toHaveBeenCalled();

    enabled.value = true;
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(pending.listImportableSessions).toHaveBeenCalledTimes(1);
    expect(pending.listImportableSessions).toHaveBeenCalledWith({
      target: 'desktop',
      clientKinds: ['cli'],
      limit: 1,
    });
  });

  it('does not open the dialog or mark dismissed when there are no CLI sessions to import', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { listImportableSessions } = mountNotice({ total: 0, events });
    await vi.waitFor(() => expect(listImportableSessions).toHaveBeenCalledTimes(1));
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
    const { listImportableSessions } = mountNotice({ events });

    await vi.waitFor(() => expect(listImportableSessions).toHaveBeenCalledTimes(1));
    await flushMicrotasks();
    expect(confirmDialog.current.value?.title).toBe('Quit Kimi Code?');
    expect(events).toEqual([]);

    confirmDialog.settle(true);
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(events).toEqual(['shown']);
  });

  it('leaves dismissal untouched when the status request fails', async () => {
    const events: CliSessionImportNoticeEvent[] = [];
    const { listImportableSessions } = mountNotice({ fail: true, events });

    await vi.waitFor(() => expect(listImportableSessions).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    expect(confirmDialog.current.value).toBeNull();
    expect(loadCliSessionImportNoticeDismissed()).toBe(false);
    expect(events).toEqual([]);
  });

  it('waits for server preference sync before probing and stays closed when already dismissed on the server', async () => {
    uiPreferences.bind('http://127.0.0.1:58629');
    uiPreferencesStore().synced = false;
    const snapshot = deferred<{ revision: number; values: Record<string, unknown> }>();
    const getUiPreferences = vi.fn(() => snapshot.promise);
    const events: CliSessionImportNoticeEvent[] = [];
    const { listImportableSessions } = mountNotice({ events, overrides: { getUiPreferences } });

    await flushMicrotasks();
    expect(listImportableSessions).not.toHaveBeenCalled();

    snapshot.resolve({
      revision: 1,
      values: { [UI_PREFERENCE_KEYS.cliSessionImportNoticeDismissed]: true },
    });
    await uiPreferencesStore().refresh();
    await nextTick();
    await flushMicrotasks();

    expect(listImportableSessions).not.toHaveBeenCalled();
    expect(confirmDialog.current.value).toBeNull();
    expect(events).toEqual([]);
  });

  it('probes after server preference sync confirms the notice has not been dismissed', async () => {
    uiPreferences.bind('http://127.0.0.1:58630');
    uiPreferencesStore().synced = false;
    const snapshot = deferred<{ revision: number; values: Record<string, unknown> }>();
    const getUiPreferences = vi.fn(() => snapshot.promise);
    const events: CliSessionImportNoticeEvent[] = [];
    const { listImportableSessions } = mountNotice({ events, overrides: { getUiPreferences } });

    await flushMicrotasks();
    expect(listImportableSessions).not.toHaveBeenCalled();

    snapshot.resolve({ revision: 1, values: {} });
    await uiPreferencesStore().refresh();
    await nextTick();
    await vi.waitFor(() => expect(confirmDialog.current.value?.title).toBe(NOTICE_TITLE));
    expect(listImportableSessions).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['shown']);
  });
});
