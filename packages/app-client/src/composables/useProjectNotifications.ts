import { effectScope, watch } from 'vue';
import type {
  AppProjectNotificationSettings,
  AppProjectThread,
  AppProjectThreadStatus,
} from '@moonshot-ai/app-core/api';
import { t } from '../client/deps';
import { notificationsStore } from '../stores/notifications';
import { projectsStore } from '../stores/projects';
import { sessionsStore } from '../stores/sessions';
import { openProjectThread, showProjectThreads } from './useProjectPane';
import { useSessionSelection } from './useSessionSelection';

export type ThreadNotice = 'waiting' | 'failed' | 'interrupted' | 'finished';

export const THREAD_NOTICE_DELAY_MS = 1000;

const DEFAULT_SETTINGS: AppProjectNotificationSettings = {
  enabled: true,
  coordinator: true,
  threads: 'needs_you',
};

const NOTICE_OF: Partial<Record<AppProjectThreadStatus, ThreadNotice>> = {
  waiting_on_you: 'waiting',
  failed: 'failed',
  interrupted: 'interrupted',
  idle: 'finished',
  done: 'finished',
};

const ACTIVE: readonly AppProjectThreadStatus[] = ['working', 'queued'];

export function projectNotificationSettings(
  sessionId: string,
): AppProjectNotificationSettings | undefined {
  const projectId = sessionsStore().sessions.find((session) => session.id === sessionId)?.projectId;
  if (projectId === undefined) return undefined;
  const { projects, detailById } = projectsStore();
  const project = projects.find((item) => item.id === projectId) ?? detailById[projectId];
  return project?.notifications ?? DEFAULT_SETTINGS;
}

export function threadNoticeOf(
  previous: AppProjectThread | undefined,
  next: AppProjectThread,
): ThreadNotice | undefined {
  const notice = NOTICE_OF[next.status];
  if (notice === undefined || previous === undefined) return notice;
  if (previous.status !== next.status) {
    return notice === 'finished' && !ACTIVE.includes(previous.status) && !turnEnded(previous, next)
      ? undefined
      : notice;
  }
  return turnEnded(previous, next) ? notice : undefined;
}

function turnEnded(previous: AppProjectThread, next: AppProjectThread): boolean {
  return next.lastTurn !== undefined && next.lastTurn.at !== previous.lastTurn?.at;
}

function isWanted(notice: ThreadNotice, settings: AppProjectNotificationSettings): boolean {
  if (!settings.enabled || settings.threads === 'never') return false;
  return notice !== 'finished' || settings.threads === 'needs_you_or_finished';
}

function bodyOf(thread: AppProjectThread, notice: ThreadNotice): string {
  switch (notice) {
    case 'waiting':
      return thread.statusNote ?? thread.wrapUp?.ask ?? t('settings.notifyThreadWaiting');
    case 'failed':
      return thread.lastTurn?.reason ?? t('settings.notifyThreadFailed');
    case 'interrupted':
      return t('settings.notifyThreadInterrupted');
    case 'finished':
      return thread.wrapUp?.recap ?? thread.lastSummary ?? t('settings.notifyThreadFinished');
  }
}

export function createProjectNotifications(isUserWatching: (sessionId: string) => boolean) {
  const pending = new Map<string, Map<string, ThreadNotice>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function open(sessionId: string, threadId?: string): void {
    if (threadId === undefined) showProjectThreads(sessionId);
    else openProjectThread(sessionId, threadId);
    void useSessionSelection().selectSession(sessionId, { source: 'notification' });
  }

  function flush(sessionId: string): void {
    timers.delete(sessionId);
    const notices = pending.get(sessionId);
    pending.delete(sessionId);
    const settings = projectNotificationSettings(sessionId);
    if (notices === undefined || settings === undefined) return;
    const items = projectsStore()
      .threadsFor(sessionId)
      .flatMap((thread) => {
        const notice = notices.get(thread.id);
        return notice !== undefined && NOTICE_OF[thread.status] === notice && isWanted(notice, settings)
          ? [{ thread, notice }]
          : [];
      });
    const [first] = items;
    if (first === undefined) return;
    const single = items.length === 1;
    const finished = items.filter((item) => item.notice === 'finished').length;
    const needsYou = items.length - finished;
    const counts = [
      ...(needsYou > 0 ? [t('settings.notifyThreadsNeedYou', { count: needsYou })] : []),
      ...(finished > 0 ? [t('settings.notifyThreadsFinished', { count: finished })] : []),
    ];
    notificationsStore().notify({
      title: single
        ? first.thread.title
        : (sessionsStore().sessions.find((session) => session.id === sessionId)?.title ?? ''),
      body: single ? bodyOf(first.thread, first.notice) : counts.join(' · '),
      tag: `kimi-threads-${sessionId}-${Date.now()}`,
      isUserWatching: isUserWatching(sessionId),
      onClick: () => {
        open(sessionId, single ? first.thread.id : undefined);
      },
    });
  }

  function compare(
    sessionId: string,
    previous: readonly AppProjectThread[],
    next: readonly AppProjectThread[],
  ): void {
    const settings = projectNotificationSettings(sessionId);
    if (settings === undefined) return;
    const before = new Map(previous.map((thread) => [thread.id, thread]));
    const notices = pending.get(sessionId) ?? new Map<string, ThreadNotice>();
    for (const thread of next) {
      const notice = threadNoticeOf(before.get(thread.id), thread);
      if (notice !== undefined && isWanted(notice, settings)) notices.set(thread.id, notice);
    }
    if (notices.size === 0) return;
    pending.set(sessionId, notices);
    if (timers.has(sessionId)) return;
    timers.set(
      sessionId,
      setTimeout(() => {
        flush(sessionId);
      }, THREAD_NOTICE_DELAY_MS),
    );
  }

  const scope = effectScope(true);
  scope.run(() => {
    watch(
      () => projectsStore().threadsBySession,
      (next, previous) => {
        for (const [sessionId, threads] of Object.entries(next)) {
          const before = previous[sessionId];
          if (before !== undefined && before !== threads) compare(sessionId, before, threads);
        }
      },
      { flush: 'sync' },
    );
  });

  return {
    stop(): void {
      scope.stop();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      pending.clear();
    },
  };
}

let shared: ReturnType<typeof createProjectNotifications> | undefined;

export function useProjectNotifications(isUserWatching: (sessionId: string) => boolean) {
  shared ??= createProjectNotifications(isUserWatching);
  return shared;
}
