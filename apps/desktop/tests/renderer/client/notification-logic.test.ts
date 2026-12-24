import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { Translator } from '../../../src/renderer/core/contracts';
import { STORAGE_KEYS, safeGetString } from '../../../src/renderer/core/lib';
import {
  approvalNotificationCopy,
  completionNotificationCopy,
  questionNotificationCopy,
  shouldNotifyCompletion,
} from '../../../src/renderer/client/composables/useNotification';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';

const i18n = createKimiI18n({ locale: 'en' });
const t: Translator = (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys()).at(index) ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

function installStorage(storage: Storage): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
}

const store = notificationsStore();
const importedEnabledDefault = store.notifyEnabled;
const importedSoundDefault = store.notifySound;

describe('useNotification preferences', () => {
  beforeEach(() => {
    installStorage(createMemoryStorage());
  });

  afterEach(() => {
    installStorage(createMemoryStorage());
  });

  it('notifications default to on', () => {
    expect(importedEnabledDefault).toBe(true);
  });

  it('the notification sound defaults to on', () => {
    expect(importedSoundDefault).toBe(true);
  });

  it('disabling notifications persists "0" and updates the state', () => {
    void store.setNotifyEnabled(false);
    expect(store.notifyEnabled).toBe(false);
    expect(safeGetString(STORAGE_KEYS.notifyEnabled)).toBe('0');
  });

  it('disabling the notification sound persists "0" and updates the state', () => {
    store.setNotifySound(false);
    expect(store.notifySound).toBe(false);
    expect(safeGetString(STORAGE_KEYS.notifySound)).toBe('0');
  });
});

describe('notification copy', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en';
  });

  it('uses an event title and session-title body for completion notifications', () => {
    expect(completionNotificationCopy(t, 'Refactor auth flow')).toEqual({
      title: 'Kimi Code · Turn finished',
      body: 'Refactor auth flow',
    });
  });

  it('falls back to a result hint when there is no session title', () => {
    expect(completionNotificationCopy(t, '  ')).toEqual({
      title: 'Kimi Code · Turn finished',
      body: 'View result',
    });
  });

  it('prefers the question preview in question notifications', () => {
    expect(questionNotificationCopy(t, 'Storage migration', 'Which database?')).toEqual({
      title: 'Kimi Code · Needs answer',
      body: 'Which database?',
    });
  });

  it('falls back to the session title before the generic question line', () => {
    expect(questionNotificationCopy(t, 'Storage migration', ' ')).toEqual({
      title: 'Kimi Code · Needs answer',
      body: 'Storage migration',
    });
  });

  it('uses tool name in approval notifications', () => {
    expect(approvalNotificationCopy(t, 'Refactor auth flow', 'bash')).toEqual({
      title: 'Kimi Code · Approval required',
      body: 'bash',
    });
  });

  it('falls back to session title and then generic approval line', () => {
    expect(approvalNotificationCopy(t, 'Refactor auth flow', ' ')).toEqual({
      title: 'Kimi Code · Approval required',
      body: 'Refactor auth flow',
    });
    expect(approvalNotificationCopy(t, '  ', '  ')).toEqual({
      title: 'Kimi Code · Approval required',
      body: 'A tool needs your approval',
    });
  });

  it('localizes approval notification copy', () => {
    i18n.global.locale.value = 'zh';
    expect(approvalNotificationCopy(t, '', '')).toEqual({
      title: 'Kimi Code · 等待审批',
      body: '有工具等待你审批',
    });
  });

  it('localizes the notification copy', () => {
    i18n.global.locale.value = 'zh';

    expect(completionNotificationCopy(t, '')).toEqual({
      title: 'Kimi Code · 回合完成',
      body: '点击查看结果',
    });
    expect(questionNotificationCopy(t, '', '')).toEqual({
      title: 'Kimi Code · 待回答',
      body: '有提问等待你回答',
    });
  });
});

describe('shouldNotifyCompletion', () => {
  it('returns true only for idle + no pending approval + no pending question', () => {
    expect(shouldNotifyCompletion('idle', false, false)).toBe(true);
  });

  it('returns false for aborted', () => {
    expect(shouldNotifyCompletion('aborted', false, false)).toBe(false);
  });

  it('returns false when pending approval exists', () => {
    expect(shouldNotifyCompletion('idle', true, false)).toBe(false);
  });

  it('returns false when pending question exists', () => {
    expect(shouldNotifyCompletion('idle', false, true)).toBe(false);
  });

  it.each(['none', 'background'] as const)('returns true when continuation is %s', (continuation) => {
    expect(shouldNotifyCompletion('idle', false, false, continuation)).toBe(true);
  });

  it('returns false while another turn follows', () => {
    expect(shouldNotifyCompletion('idle', false, false, 'turn')).toBe(false);
  });

  it.each(['none', 'background'] as const)('still blocks aborted turns and pending interactions when continuation is %s', (continuation) => {
    expect(shouldNotifyCompletion('aborted', false, false, continuation)).toBe(false);
    expect(shouldNotifyCompletion('idle', true, false, continuation)).toBe(false);
    expect(shouldNotifyCompletion('idle', false, true, continuation)).toBe(false);
  });
});

describe('notification tags', () => {
  class FakeNotification {
    static permission = 'granted';
    static fired: Array<{ title: string; tag?: string; silent?: boolean }> = [];
    onclick: (() => void) | null = null;
    constructor(title: string, options?: { body?: string; tag?: string; icon?: string; silent?: boolean }) {
      FakeNotification.fired.push({ title, tag: options?.tag, silent: options?.silent });
    }
    close(): void {}
  }

  const { maybeNotifyCompletion, maybeNotifyQuestion, maybeNotifyApproval } = store;
  const base = { isUserWatching: false, sessionTitle: 'T', onClick: () => {} };

  beforeEach(() => {
    FakeNotification.fired = [];
    (globalThis as Record<string, unknown>).Notification = FakeNotification;
    initClientApi(createFakeKimiWebApi());
    setKimiClientDeps({ t });
    store.notifyEnabled = true;
    store.notifySound = true;
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).Notification;
    resetClientApi();
    resetKimiClientDeps();
    store.notifyEnabled = true;
    store.notifySound = true;
  });

  it('completion tags carry the prompt id so each turn in a session alerts', () => {
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    maybeNotifyCompletion('s1', { ...base, promptId: 'p2' });
    expect(FakeNotification.fired.map((f) => f.tag)).toEqual([
      'kimi-complete-s1-p1',
      'kimi-complete-s1-p2',
    ]);
  });

  it('a replayed idle event for the same turn keeps the same tag', () => {
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    expect(FakeNotification.fired).toHaveLength(2);
    expect(FakeNotification.fired[0]?.tag).toBe(FakeNotification.fired[1]?.tag);
  });

  it('question and approval tags are per-request', () => {
    maybeNotifyQuestion({ ...base, questionPreview: 'q', questionId: 'q1' });
    maybeNotifyApproval({ ...base, toolName: 'bash', approvalId: 'a1' });
    expect(FakeNotification.fired.map((f) => f.tag)).toEqual([
      'kimi-question-q1',
      'kimi-approval-a1',
    ]);
  });

  it('suppresses the notification while the user is watching the session', () => {
    maybeNotifyCompletion('s1', { ...base, isUserWatching: true, promptId: 'p1' });
    expect(FakeNotification.fired).toHaveLength(0);
  });

  it('fires nothing while the master toggle is off', () => {
    store.notifyEnabled = false;
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    maybeNotifyQuestion({ ...base, questionPreview: 'q', questionId: 'q1' });
    maybeNotifyApproval({ ...base, toolName: 'bash', approvalId: 'a1' });
    expect(FakeNotification.fired).toHaveLength(0);
  });

  it('fires silent notifications while the sound toggle is off', () => {
    store.notifySound = false;
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    expect(FakeNotification.fired[0]?.silent).toBe(true);
  });

  it('lets the system play the sound while the sound toggle is on', () => {
    maybeNotifyCompletion('s1', { ...base, promptId: 'p1' });
    expect(FakeNotification.fired[0]?.silent).toBe(false);
  });
});

describe('system notifications', () => {
  class SystemNotification {
    static permission: NotificationPermission = 'granted';
    static requestPermission = vi.fn<() => Promise<NotificationPermission>>();
    static shown: SystemNotification[] = [];
    onclick: (() => void) | null = null;
    close = vi.fn();
    constructor(readonly title: string, readonly options: NotificationOptions) {
      SystemNotification.shown.push(this);
    }
  }
  const texts = () => SystemNotification.shown.map(({ title, options }) => [title, options.body, options.silent]);
  const showWindow = vi.fn();
  const focus = vi.fn();

  beforeEach(() => {
    i18n.global.locale.value = 'en';
    setKimiClientDeps({ t });
    installStorage(createMemoryStorage());
    SystemNotification.permission = 'granted';
    SystemNotification.requestPermission.mockReset().mockImplementation(async () => {
      SystemNotification.permission = 'granted';
      return 'granted';
    });
    SystemNotification.shown = [];
    showWindow.mockReset();
    focus.mockReset();
    vi.stubGlobal('Notification', SystemNotification);
    vi.stubGlobal('window', { kimiDesktop: { showWindow }, focus });
    store.notifyEnabled = true;
    store.notifySound = true;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetKimiClientDeps();
  });

  it('asks the system first and stays off when the user says no there', async () => {
    await store.setNotifyEnabled(false);
    SystemNotification.permission = 'default';
    SystemNotification.requestPermission.mockResolvedValueOnce('denied');
    await store.setNotifyEnabled(true);
    expect(store.notifyEnabled).toBe(false);
    expect(store.notifyPermission).toBe('denied');
    expect(safeGetString(STORAGE_KEYS.notifyEnabled)).toBe('0');

    SystemNotification.requestPermission.mockRejectedValueOnce(new Error('no user gesture'));
    await store.setNotifyEnabled(true);
    expect(store.notifyEnabled).toBe(false);
    expect(store.notifyPermission).toBe('default');

    await store.setNotifyEnabled(true);
    expect(store.notifyEnabled).toBe(true);
    expect(store.notifyPermission).toBe('granted');
    expect(safeGetString(STORAGE_KEYS.notifyEnabled)).toBe('1');
    await store.setNotifyEnabled(true);
    expect(SystemNotification.requestPermission).toHaveBeenCalledTimes(3);

    vi.stubGlobal('Notification', undefined);
    await store.setNotifyEnabled(false);
    await store.setNotifyEnabled(true);
    expect(store.notifyEnabled).toBe(false);
  });

  it('brings the window forward and opens the session when a notification is clicked', () => {
    const open = vi.fn();
    store.maybeNotifyCompletion('s1', { isUserWatching: false, sessionTitle: 'Release', onClick: open, promptId: 'p1' });
    store.maybeNotifyCompletion('s2', { isUserWatching: true, sessionTitle: 'On screen', onClick: open, promptId: 'p2' });
    store.setNotifySound(false);
    store.maybeNotifyApproval({ isUserWatching: false, sessionTitle: 'Release', toolName: 'Bash', approvalId: 'a1', onClick: open });
    expect(texts()).toEqual([
      ['Kimi Code · Turn finished', 'Release', false],
      ['Kimi Code · Approval required', 'Bash', true],
    ]);

    const [finished] = SystemNotification.shown;
    expect(open).not.toHaveBeenCalled();
    finished!.onclick!();
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(finished!.close).toHaveBeenCalledTimes(1);

    focus.mockImplementation(() => { throw new Error('blocked'); });
    SystemNotification.shown[1]!.onclick!();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('shows the first notification only after the system allows it', async () => {
    const ask = { isUserWatching: false, sessionTitle: 'Release', onClick: () => {} };
    SystemNotification.permission = 'default';
    SystemNotification.requestPermission.mockResolvedValueOnce('denied');
    store.maybeNotifyQuestion({ ...ask, questionPreview: 'Which one?', questionId: 'q1' });
    await vi.waitFor(() => expect(store.notifyPermission).toBe('denied'));
    expect(texts()).toEqual([]);

    store.maybeNotifyQuestion({ ...ask, questionPreview: 'Which one?', questionId: 'q1' });
    await vi.waitFor(() => expect(texts()).toEqual([['Kimi Code · Needs answer', 'Which one?', false]]));

    SystemNotification.permission = 'denied';
    store.maybeNotifyQuestion({ ...ask, questionPreview: 'And now?', questionId: 'q2' });
    SystemNotification.permission = 'granted';
    store.notifyEnabled = false;
    store.maybeNotifyQuestion({ ...ask, questionPreview: 'Off', questionId: 'q3' });
    expect(texts()).toHaveLength(1);
    expect(SystemNotification.requestPermission).toHaveBeenCalledTimes(2);
  });
});
