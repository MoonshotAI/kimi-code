import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { STORAGE_KEYS, loadUnread, saveUnread } from '@moonshot-ai/app-core/lib';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { clientPinia } from './pinia';

export function formatTime(t: Translator, iso: string): string {
  try {
    const d = new Date(iso);
    const now = Date.now();
    const diffMs = now - d.getTime();
    const diffH = diffMs / 3600000;
    if (diffMs < 60000) return t('sessions.justNow');
    if (diffH < 1) return `${Math.round(diffMs / 60000)}m`;
    if (diffH < 24) return `${Math.round(diffH)}h`;
    const diffD = diffMs / 86400000;
    if (diffD < 7) return `${Math.round(diffD)}d`;
    if (diffD < 30) return `${Math.round(diffD / 7)}w`;
    if (diffD < 365) return `${Math.round(diffD / 30)}mo`;
    return `${Math.round(diffD / 365)}y`;
  } catch {
    return iso;
  }
}

const SESSION_TIME_CLOCK_INTERVAL_MS = 30_000;
let sessionTimeClockTimer: ReturnType<typeof setInterval> | null = null;
let sessionTimeClockResumeTimer: ReturnType<typeof setTimeout> | null = null;
let sessionTimeClockVisibilityListener: (() => void) | null = null;
let sessionTimeClockLastTickAt = 0;

function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export const useSessionViewsStore = defineStore('kimi.sessionViews', () => {
  const unreadState = ref<Record<string, boolean>>(loadUnread());
  const manualUnreadState = ref<Record<string, boolean>>(loadUnread(STORAGE_KEYS.manualUnread));
  const flatSessionsFrontier = ref<number | null>(null);
  const sessionTimeClock = ref(0);
  const localApprovalCounts = ref<Record<string, number>>({});

  function tickSessionTimeClock(): void {
    sessionTimeClockLastTickAt = Date.now();
    sessionTimeClock.value = (sessionTimeClock.value + 1) % Number.MAX_SAFE_INTEGER;
  }

  function startSessionTimeClockTimer(): void {
    if (sessionTimeClockTimer !== null) return;
    sessionTimeClockTimer = setInterval(tickSessionTimeClock, SESSION_TIME_CLOCK_INTERVAL_MS);
    (sessionTimeClockTimer as { unref?: () => void }).unref?.();
  }

  function clearSessionTimeClockTimer(): void {
    if (sessionTimeClockResumeTimer !== null) {
      clearTimeout(sessionTimeClockResumeTimer);
      sessionTimeClockResumeTimer = null;
    }
    if (sessionTimeClockTimer === null) return;
    clearInterval(sessionTimeClockTimer);
    sessionTimeClockTimer = null;
  }

  function resumeSessionTimeClock(): void {
    if (sessionTimeClockTimer !== null || sessionTimeClockResumeTimer !== null) return;
    const remaining = SESSION_TIME_CLOCK_INTERVAL_MS - (Date.now() - sessionTimeClockLastTickAt);
    if (remaining <= 0) {
      tickSessionTimeClock();
      startSessionTimeClockTimer();
      return;
    }
    sessionTimeClockResumeTimer = setTimeout(() => {
      sessionTimeClockResumeTimer = null;
      tickSessionTimeClock();
      startSessionTimeClockTimer();
    }, remaining);
    (sessionTimeClockResumeTimer as { unref?: () => void }).unref?.();
  }

  function onSessionTimeClockVisibilityChange(): void {
    if (documentHidden()) {
      clearSessionTimeClockTimer();
      return;
    }
    resumeSessionTimeClock();
  }

  function ensureSessionTimeClock(): void {
    if (sessionTimeClockTimer !== null || sessionTimeClockVisibilityListener !== null) return;
    sessionTimeClockLastTickAt = Date.now();
    if (typeof document !== 'undefined') {
      sessionTimeClockVisibilityListener = onSessionTimeClockVisibilityChange;
      document.addEventListener('visibilitychange', sessionTimeClockVisibilityListener);
    }
    if (!documentHidden()) startSessionTimeClockTimer();
  }

  function stopSessionTimeClock(): void {
    clearSessionTimeClockTimer();
    if (sessionTimeClockVisibilityListener === null) return;
    document.removeEventListener('visibilitychange', sessionTimeClockVisibilityListener);
    sessionTimeClockVisibilityListener = null;
  }

  function markUnread(sessionId: string): void {
    unreadState.value[sessionId] = true;
    saveUnread({ [sessionId]: true });
  }

  function markManualUnread(sessionId: string): void {
    manualUnreadState.value[sessionId] = true;
    saveUnread({ [sessionId]: true }, STORAGE_KEYS.manualUnread);
  }

  function clearAutomaticUnread(sessionId: string): void {
    if (!unreadState.value[sessionId]) return;
    delete unreadState.value[sessionId];
    saveUnread({ [sessionId]: false });
  }

  function clearUnread(sessionId: string): void {
    clearAutomaticUnread(sessionId);
    if (!manualUnreadState.value[sessionId]) return;
    delete manualUnreadState.value[sessionId];
    saveUnread({ [sessionId]: false }, STORAGE_KEYS.manualUnread);
  }

  function reloadUnread(): void {
    unreadState.value = loadUnread();
    manualUnreadState.value = loadUnread(STORAGE_KEYS.manualUnread);
  }

  const unreadBySession = computed<Record<string, boolean>>(() => {
    const out: Record<string, boolean> = {};
    for (const [sid, unread] of Object.entries(unreadState.value)) {
      if (unread) out[sid] = true;
    }
    for (const [sid, unread] of Object.entries(manualUnreadState.value)) {
      if (unread) out[sid] = true;
    }
    return out;
  });

  function setFlatSessionsFrontier(value: number | null): void {
    flatSessionsFrontier.value = value;
  }

  return {
    unreadBySession,
    flatSessionsFrontier,
    sessionTimeClock,
    localApprovalCounts,
    markUnread,
    markManualUnread,
    clearAutomaticUnread,
    clearUnread,
    reloadUnread,
    setFlatSessionsFrontier,
    ensureSessionTimeClock,
    stopSessionTimeClock,
  };
});

export function sessionViewsStore() {
  return useSessionViewsStore(clientPinia);
}
