import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import type {
  AppApprovalRequest,
  AppProjectNotificationSettings,
  AppProjectThread,
  AppProjectThreadStatus,
  AppQuestionRequest,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useInteractionNotifications } from '../../../src/renderer/client/composables/useInteractionNotifications';
import { createProjectNotifications, THREAD_NOTICE_DELAY_MS } from '../../../src/renderer/client/composables/useProjectNotifications';
import { resetProjectPanes, useProjectPane } from '../../../src/renderer/client/composables/useProjectPane';
import { useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { notificationsStore } from '../../../src/renderer/client/stores/notifications';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import {
  appSession,
  createFakeKimiWebApi,
  createFakeProjects,
  memoryStorage,
  PROJECT_FIXTURE_ID,
  PROJECT_FIXTURE_SESSION_ID as SID,
  projectThreadFixture,
} from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

type Notice = Parameters<ReturnType<typeof notificationsStore>['notify']>[0];

let shown: Notice[];
let watching = false;
let notifications: ReturnType<typeof createProjectNotifications>;

async function start(settings?: Partial<AppProjectNotificationSettings>): Promise<void> {
  const backend = createFakeProjects();
  const project = backend.projects.get(PROJECT_FIXTURE_ID)!;
  project.detail.notifications =
    settings === undefined
      ? undefined
      : { enabled: true, coordinator: true, threads: 'needs_you', ...settings };
  initClientApi(createFakeKimiWebApi({}, { projects: backend }));
  await projectActions().loadProjects();
}

const thread = (id: string, status: AppProjectThreadStatus, patch: Partial<AppProjectThread> = {}) =>
  projectThreadFixture({ id, title: `Thread ${id}`, status, ...patch });

function snapshots(...list: AppProjectThread[][]): void {
  for (const threads of list) projectActions().setSessionThreads(SID, threads);
}

function pending(approvals: AppApprovalRequest[] = [], questions: AppQuestionRequest[] = []): void {
  approvalsStore().approvalsBySession = { [SID]: approvals };
  approvalsStore().questionsBySession = { [SID]: questions };
}

function settle(): Notice[] {
  vi.advanceTimersByTime(THREAD_NOTICE_DELAY_MS);
  return shown;
}

beforeEach(() => {
  vi.useFakeTimers();
  setKimiClientDeps({
    t: (key, params) => `${key.replace('settings.notify', '')}${params === undefined ? '' : `=${String(params['count'])}`}`,
    locale: () => 'en',
  });
  vi.stubGlobal('localStorage', memoryStorage());
  shown = [];
  watching = false;
  pending();
  resetProjectPanes();
  projectActions().resetProjects();
  sessionsStore().sessions = [
    appSession({ id: SID, title: 'Atlas Reader', projectId: PROJECT_FIXTURE_ID }),
    appSession({ id: 'plain', title: 'Plain' }),
  ];
  vi.spyOn(notificationsStore(), 'notify').mockImplementation((notice) => {
    if (!notice.isUserWatching) shown.push(notice);
  });
  notifications = createProjectNotifications(() => watching);
});

afterEach(() => {
  notifications.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionsStore().sessions = [];
  resetClientApi();
  resetKimiClientDeps();
});

describe('thread notices follow the project setting', () => {
  const needsYou: AppProjectThreadStatus[] = ['waiting_on_you', 'failed', 'interrupted'];
  const finished: AppProjectThreadStatus[] = ['idle', 'done'];
  const silent: AppProjectThreadStatus[] = ['working', 'queued', 'stopped'];
  const table: [string, Partial<AppProjectNotificationSettings> | undefined, AppProjectThreadStatus[]][] = [
    ['nothing saved', undefined, needsYou],
    ['when they need you', { threads: 'needs_you' }, needsYou],
    ['when they need you or finish', { threads: 'needs_you_or_finished' }, [...needsYou, ...finished]],
    ['never', { threads: 'never' }, []],
    ['project off', { enabled: false, threads: 'needs_you_or_finished' }, []],
    ['coordinator off', { coordinator: false }, needsYou],
  ];
  it.each(table)('%s', async (_name, settings, expected) => {
    await start(settings);
    const told: AppProjectThreadStatus[] = [];
    for (const status of [...needsYou, ...finished, ...silent]) {
      shown = [];
      snapshots([thread('t1', 'working')], [thread('t1', status)]);
      if (settle().length > 0) told.push(status);
    }
    expect(told).toEqual(expected);
  });
});

describe('one notice for one cause', () => {
  it('says how many when many threads change at once', async () => {
    await start({ threads: 'needs_you_or_finished' });
    const ids = Array.from({ length: 12 }, (_, index) => `t${index}`);
    snapshots(ids.map((id) => thread(id, 'working')));
    for (const count of [1, 5, 12]) {
      snapshots(
        ids.map((id, index) => thread(id, index >= count ? 'working' : index < 2 ? 'waiting_on_you' : 'idle')),
      );
    }
    const [notice, ...more] = settle();
    expect(more).toEqual([]);
    expect(notice?.title).toBe('Atlas Reader');
    expect(notice?.body).toBe('ThreadsNeedYou=2 · ThreadsFinished=10');
  });

  it('does not repeat itself when nothing changed', async () => {
    await start();
    snapshots([thread('t1', 'working')], [thread('t1', 'waiting_on_you')]);
    expect(settle()).toHaveLength(1);
    snapshots([thread('t1', 'waiting_on_you', { title: 'Renamed' })]);
    expect(settle()).toHaveLength(1);
  });

  it('says nothing about a thread that moved on in the meantime', async () => {
    await start();
    snapshots([thread('t1', 'working')], [thread('t1', 'waiting_on_you')], [thread('t1', 'working')]);
    expect(settle()).toEqual([]);
  });

  it('says nothing about the state a project is opened in, or about old results', async () => {
    await start({ threads: 'needs_you_or_finished' });
    snapshots([thread('t1', 'waiting_on_you'), thread('t2', 'idle')]);
    snapshots([thread('t1', 'waiting_on_you'), thread('t2', 'done')]);
    expect(settle()).toEqual([]);
  });

  it('notices a turn that started and ended between two snapshots', async () => {
    await start();
    const failed = (at: string) => thread('t1', 'failed', { lastTurn: { outcome: 'failed', reason: 'Offline', at } });
    snapshots([failed('2026-12-24T10:00:00.000Z')], [failed('2026-12-24T10:05:00.000Z')]);
    expect(settle().map((notice) => notice.body)).toEqual(['Offline']);
  });

  it('keeps projects apart', async () => {
    await start();
    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'p2', title: 'Website', projectId: 'web' })];
    for (const status of ['working', 'waiting_on_you'] as const) {
      projectActions().setSessionThreads(SID, [thread('t1', status)]);
      projectActions().setSessionThreads('p2', [thread('t1', status)]);
    }
    expect(settle()).toHaveLength(2);
  });
});

describe('a click', () => {
  it.each([
    ['one thread', ['t1'], 't1'],
    ['several threads', ['t1', 't2'], undefined],
  ])('opens the project and %s', async (_name, ids, expected) => {
    await start();
    const select = vi.spyOn(useSessionSelection(), 'selectSession').mockResolvedValue(undefined as never);
    snapshots(ids.map((id) => thread(id, 'working')), ids.map((id) => thread(id, 'waiting_on_you')));
    settle()[0]?.onClick();
    expect(select).toHaveBeenCalledWith(SID, { source: 'notification' });
    expect(useProjectPane(ref(SID)).state.value).toMatchObject({ view: 'threads' });
    expect(useProjectPane(ref(SID)).state.value.threadId).toBe(expected);
  });
});

describe('session notices in a project', () => {
  function requests(agentId?: string, threadId?: string): string[] {
    const calls: string[] = [];
    vi.spyOn(notificationsStore(), 'maybeNotifyQuestion').mockImplementation(() => void calls.push('question'));
    vi.spyOn(notificationsStore(), 'maybeNotifyApproval').mockImplementation(() => void calls.push('approval'));
    vi.spyOn(notificationsStore(), 'maybeNotifyCompletion').mockImplementation(() => void calls.push('turn'));
    const { onQuestionRequested, onApprovalRequested, onMainTurnEnd } = useInteractionNotifications();
    const question = { questionId: 'q', questions: [], agentId, threadId } as unknown as AppQuestionRequest;
    const approval = { approvalId: 'a', toolName: 'Bash', agentId, threadId } as unknown as AppApprovalRequest;
    const { approvalsBySession, questionsBySession } = approvalsStore();
    const before = { approvals: approvalsBySession[SID] ?? [], questions: questionsBySession[SID] ?? [] };
    pending(before.approvals, [...before.questions, question]);
    onQuestionRequested(SID, question);
    pending([...before.approvals, approval], before.questions);
    onApprovalRequested(SID, approval);
    pending(before.approvals, before.questions);
    if (agentId === undefined) onMainTurnEnd(SID, 'idle', { firstTurn: false });
    return calls;
  }

  it('cover the coordinator', async () => {
    await start();
    expect(requests()).toEqual(['question', 'approval', 'turn']);
  });

  it('cover the coordinator also while a thread waits for an answer', async () => {
    await start({ threads: 'never' });
    snapshots([thread('t1', 'waiting_on_you')]);
    pending([{ approvalId: 'a1', sessionId: SID, toolName: 'Bash', agentId: 't1' } as unknown as AppApprovalRequest]);
    sessionsStore().sessions = sessionsStore().sessions.map((session) => ({ ...session, pendingInteraction: 'approval' as const }));
    expect(requests()).toEqual(['question', 'approval', 'turn']);
  });

  it('are silent when the coordinator or the project is off', async () => {
    await start({ coordinator: false });
    expect(requests()).toEqual([]);
    await projectActions().updateProject(PROJECT_FIXTURE_ID, {
      notifications: { enabled: false, coordinator: true, threads: 'needs_you' },
    });
    expect(requests()).toEqual([]);
  });

  it('leave the questions of a thread to the thread notice', async () => {
    await start();
    snapshots([thread('t1', 'working')]);
    expect(requests('t1')).toEqual([]);
    expect(requests('helper-1', 't1')).toEqual([]);
    snapshots([thread('t1', 'waiting_on_you')]);
    expect(settle()).toHaveLength(1);
  });
});
