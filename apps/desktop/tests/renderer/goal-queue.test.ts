// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

import { resetKimiClientDeps, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import {
  goalQueueStore,
  goalStore,
  promptStore,
  sessionsStore,
  setGoalHooks,
} from '@moonshot-ai/app-client/stores';
import type { AppGoal, AppSession, AppUpcomingGoal } from '@moonshot-ai/app-core/api';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import GoalQueueManagerDialog from '../../src/renderer/components/chat/GoalQueueManagerDialog.vue';

const SESSION_ID = 'sess-1';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function queuedGoal(id: string, objective: string): AppUpcomingGoal {
  return {
    id,
    objective,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function runningGoal(status: AppGoal['status']): AppGoal {
  return {
    goalId: 'current',
    objective: 'current objective',
    status,
    turnsUsed: 1,
    tokensUsed: 1,
    wallClockMs: 1,
    budget: {
      tokenBudget: null,
      remainingTokens: null,
      turnBudget: null,
      remainingTurns: null,
      wallClockBudgetMs: null,
      remainingWallClockMs: null,
      overBudget: false,
    },
  };
}

function sessionRow(): AppSession {
  return {
    id: SESSION_ID,
    workspaceId: 'ws1',
    cwd: '/repo',
    title: 'session',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    busy: false,
    archived: false,
    model: 'kimi',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
  };
}

interface Recorder {
  appended: Array<[string, string]>;
  updated: Array<[string, string, string]>;
  removed: Array<[string, string]>;
  moved: Array<[string, string, string]>;
  restored: Array<[string, AppUpcomingGoal]>;
  sessionUpdates: Array<[string, Record<string, unknown>]>;
  promptsSent: number;
}

function makeApi(recorder: Recorder, state: { goals: AppUpcomingGoal[] }): Record<string, unknown> {
  return {
    getSessionGoalQueue: () => Promise.resolve([...state.goals]),
    appendSessionGoalQueueItem: (sid: string, objective: string) => {
      recorder.appended.push([sid, objective]);
      state.goals = [...state.goals, queuedGoal(`g${state.goals.length + 1}`, objective)];
      return Promise.resolve([...state.goals]);
    },
    updateSessionGoalQueueItem: (sid: string, goalId: string, objective: string) => {
      recorder.updated.push([sid, goalId, objective]);
      state.goals = state.goals.map((item) =>
        item.id === goalId ? { ...item, objective } : item,
      );
      return Promise.resolve([...state.goals]);
    },
    removeSessionGoalQueueItem: (sid: string, goalId: string) => {
      recorder.removed.push([sid, goalId]);
      state.goals = state.goals.filter((item) => item.id !== goalId);
      return Promise.resolve([...state.goals]);
    },
    moveSessionGoalQueueItem: (sid: string, goalId: string, direction: string) => {
      recorder.moved.push([sid, goalId, direction]);
      const index = state.goals.findIndex((item) => item.id === goalId);
      const target = direction === 'up' ? index - 1 : index + 1;
      const next = [...state.goals];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved ?? queuedGoal(goalId, 'missing'));
      state.goals = next;
      return Promise.resolve([...state.goals]);
    },
    restoreSessionGoalQueueItem: (sid: string, goal: AppUpcomingGoal) => {
      recorder.restored.push([sid, goal]);
      state.goals = state.goals.some((item) => item.id === goal.id)
        ? [...state.goals]
        : [goal, ...state.goals];
      return Promise.resolve([...state.goals]);
    },
    updateSession: (sid: string, input: Record<string, unknown>) => {
      recorder.sessionUpdates.push([sid, input]);
      return Promise.resolve({ id: sid });
    },
    connectEvents: () => ({
      subscribeConversation: () => undefined,
      unsubscribeConversation: () => undefined,
      watchTaskOutput: () => undefined,
      unwatchTaskOutput: () => undefined,
      stopTask: () => Promise.resolve({}),
      backgroundTask: () => Promise.resolve({}),
      health: () => ({ connected: false, open: false, stale: false }),
      reconnect: () => undefined,
      close: () => undefined,
    }),
    listWorkspaces: () => Promise.resolve([]),
    getWorkspaceTrust: () => Promise.resolve({ trusted: true }),
  };
}

function emptyRecorder(): Recorder {
  return {
    appended: [],
    updated: [],
    removed: [],
    moved: [],
    restored: [],
    sessionUpdates: [],
    promptsSent: 0,
  };
}

let recorder: Recorder;
let queueState: { goals: AppUpcomingGoal[] };
let api: Record<string, unknown>;

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= ResizeObserverStub;
  recorder = emptyRecorder();
  queueState = { goals: [] };
  api = makeApi(recorder, queueState);
  setKimiClientDeps({ api: () => api as never, t: (key) => key });
  setGoalHooks({
    pushOperationFailure: () => undefined,
    confirmGoalStart: () => Promise.resolve(true),
    createDraftSession: () => Promise.resolve(SESSION_ID),
    sendPrompt: () => {
      recorder.promptsSent += 1;
      return Promise.resolve('ok' as const);
    },
    submitPromptInternal: () => Promise.resolve('ok' as const),
    flushQueueHead: () => undefined,
  });
  goalQueueStore().reset();
  goalStore().resetGoals();
  sessionsStore().setSessions([sessionRow()]);
  sessionsStore().setActiveSessionId(SESSION_ID);
});

afterEach(() => {
  setGoalHooks(null);
  resetKimiClientDeps();
});

function queuedIdAt(index: number): string {
  const found = goalQueueStore().queueBySession[SESSION_ID]?.[index]?.id;
  if (found === undefined) throw new Error(`the queue has no goal at index ${index}`);
  return found;
}

function bodyText(): string {
  return document.body.textContent ?? '';
}

async function settle(): Promise<void> {
  for (let index = 0; index < 25; index += 1) await nextTick();
}

function queueObjectives(): string[] {
  return (goalQueueStore().queueBySession[SESSION_ID] ?? []).map((item) => item.objective);
}

describe('goal queue store', () => {
  it('appends, reorders, edits and removes through the daemon client', async () => {
    const store = goalQueueStore();
    expect(await store.append(SESSION_ID, 'first')).toBe(true);
    await store.append(SESSION_ID, 'second');
    expect(queueObjectives()).toEqual(['first', 'second']);

    const firstId = queuedIdAt(0);
    await store.move(SESSION_ID, firstId, 'down');
    expect(queueObjectives()).toEqual(['second', 'first']);

    await store.update(SESSION_ID, firstId, 'first edited');
    expect(queueObjectives()).toEqual(['second', 'first edited']);

    await store.remove(SESSION_ID, firstId);
    expect(queueObjectives()).toEqual(['second']);
  });

  it('promotes the head when no goal is running and the session is idle', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');
    await store.promote(SESSION_ID);

    expect(recorder.sessionUpdates).toContainEqual([
      SESSION_ID,
      { goalObjective: 'queued objective', planMode: false },
    ]);
    expect(recorder.removed).toContainEqual([SESSION_ID, 'g1']);
    expect(recorder.promptsSent).toBe(1);
    expect(queueObjectives()).toEqual([]);
  });

  it('does not promote while a goal is still running', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');
    goalStore().applyGoalFrame(SESSION_ID, runningGoal('active'));
    await store.promote(SESSION_ID);

    expect(recorder.sessionUpdates).toEqual([]);
    expect(queueObjectives()).toEqual(['queued objective']);
  });

  it('promotes only after a completed goal clears, never after a plain cancel', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');

    store.noteGoalFrame(SESSION_ID, null);
    await settle();
    expect(recorder.sessionUpdates).toEqual([]);

    store.noteGoalFrame(SESSION_ID, runningGoal('complete'));
    store.noteGoalFrame(SESSION_ID, null);
    await settle();
    expect(recorder.sessionUpdates).toHaveLength(1);
    expect(queueObjectives()).toEqual([]);
  });

  it('does not promote a queued goal when the session merely goes idle after a cancel', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');
    store.noteGoalFrame(SESSION_ID, null);
    await store.promoteIfRequested(SESSION_ID);
    await settle();

    expect(recorder.sessionUpdates).toEqual([]);
    expect(queueObjectives()).toEqual(['queued objective']);
  });

  it('promotes a queued goal on the next idle moment once /goal next asked for it', async () => {
    const store = goalQueueStore();
    promptStore().setInFlight(SESSION_ID, true);
    await store.queueNext(SESSION_ID, 'queued objective');
    await settle();
    expect(recorder.sessionUpdates).toEqual([]);

    promptStore().setInFlight(SESSION_ID, false);
    await store.promoteIfRequested(SESSION_ID);
    await settle();
    expect(recorder.sessionUpdates).toHaveLength(1);
    expect(queueObjectives()).toEqual([]);
  });

  it('restores the dequeued goal at the head and cancels the started one when the session turns busy', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');
    await store.append(SESSION_ID, 'later objective');
    api['removeSessionGoalQueueItem'] = (sid: string, goalId: string) => {
      recorder.removed.push([sid, goalId]);
      promptStore().setInFlight(SESSION_ID, true);
      return Promise.resolve([]);
    };

    await store.promote(SESSION_ID);

    expect(recorder.restored).toContainEqual([
      SESSION_ID,
      queuedGoal('g1', 'queued objective'),
    ]);
    expect(recorder.sessionUpdates).toContainEqual([SESSION_ID, { goalControl: 'cancel' }]);
    expect(recorder.promptsSent).toBe(0);
    expect(queueObjectives()).toEqual(['queued objective', 'later objective']);
    promptStore().setInFlight(SESSION_ID, false);
  });

  it('keeps the queued goal when the goal could not be created', async () => {
    const store = goalQueueStore();
    await store.append(SESSION_ID, 'queued objective');
    api['updateSession'] = () => Promise.reject(new Error('refused'));

    await store.promote(SESSION_ID);

    expect(recorder.removed).toEqual([]);
    expect(queueObjectives()).toEqual(['queued objective']);
  });
});

function dialogButton(label: string): HTMLButtonElement {
  const found = Array.from(document.body.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === label,
  );
  if (found === undefined) throw new Error(`the dialog has no ${label} button`);
  return found;
}

function dialogButtons(label: string): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll('button')).filter(
    (button) => button.textContent?.trim() === label,
  );
}

function dialogTextarea(): HTMLTextAreaElement {
  const found = document.body.querySelector('textarea');
  if (found === null) throw new Error('the dialog has no textarea');
  return found;
}

describe('GoalQueueManagerDialog', () => {
  let app: App | undefined;
  let host: HTMLElement | undefined;
  const events: unknown[][] = [];

  async function mount(goals: AppUpcomingGoal[]): Promise<void> {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () =>
        h(GoalQueueManagerDialog, {
          open: true,
          goals,
          busy: false,
          onMove: (id: string, direction: string) => events.push(['move', id, direction]),
          onRemove: (id: string) => events.push(['remove', id]),
          onEdit: (id: string, objective: string) => events.push(['edit', id, objective]),
          'onUpdate:open': () => undefined,
        }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
  }

  beforeEach(() => {
    events.length = 0;
  });

  afterEach(() => {
    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;
  });

  it('renders every queued objective and disables the boundary moves', async () => {
    await mount([queuedGoal('g1', 'first'), queuedGoal('g2', 'second')]);
    const text = bodyText();
    expect(text).toContain('first');
    expect(text).toContain('second');

    const moveUp = dialogButtons('Move up');
    const moveDown = dialogButtons('Move down');
    expect(moveUp).toHaveLength(2);
    expect(moveDown).toHaveLength(2);
    expect(moveUp[0]?.disabled).toBe(true);
    expect(moveUp[1]?.disabled).toBe(false);
    expect(moveDown[0]?.disabled).toBe(false);
    expect(moveDown[1]?.disabled).toBe(true);
  });

  it('emits remove and move for the queued goal', async () => {
    await mount([queuedGoal('g1', 'first'), queuedGoal('g2', 'second')]);
    dialogButton('Remove').click();
    await nextTick();
    expect(events).toContainEqual(['remove', 'g1']);

    dialogButtons('Move down')[0]?.click();
    await nextTick();
    expect(events).toContainEqual(['move', 'g1', 'down']);
  });

  it('edits an objective through the inline editor', async () => {
    await mount([queuedGoal('g1', 'first')]);
    dialogButton('Edit').click();
    await nextTick();

    const textarea = dialogTextarea();
    textarea.value = 'first edited';
    textarea.dispatchEvent(new Event('input'));
    await nextTick();

    dialogButton('Save').click();
    await nextTick();
    expect(events).toContainEqual(['edit', 'g1', 'first edited']);
  });

  it('says so when the session has nothing queued', async () => {
    await mount([]);
    expect(bodyText()).toContain('No goals are queued for this session.');
  });
});
