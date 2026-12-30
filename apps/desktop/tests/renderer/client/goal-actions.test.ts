import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { createGoalActions, goalErrorMessage, type GoalPromptPipeline } from '../../../src/renderer/client/composables/useGoalActions';
import { useWorkspaceViews } from '../../../src/renderer/client/composables/useWorkspaceViews';
import { goalStore } from '../../../src/renderer/client/stores/goal';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

function makePromptPipeline(overrides: Partial<GoalPromptPipeline> = {}): GoalPromptPipeline {
  return {
    createDraftSession: vi.fn(async () => 'created'),
    sendPrompt: vi.fn(async () => 'ok'),
    steerPrompt: vi.fn(async () => 'ok'),
    submitPromptInternal: vi.fn(async () => 'ok'),
    flushQueueHead: vi.fn(),
    ...overrides,
  };
}

const apiMock = {
  updateSession: vi.fn(async () => ({})),
};

const pushFailureSpy = vi.spyOn(warningsStore(), 'pushOperationFailure');
const echoKeys = (key: string) => key;

beforeEach(() => {
  goalStore().resetGoals();
  modeStore().resetMode();
  sessionsStore().setActiveSessionId(undefined);
  apiMock.updateSession.mockReset();
  apiMock.updateSession.mockResolvedValue({});
  pushFailureSpy.mockReset();
  initClientApi(createFakeKimiWebApi(apiMock as never));
});

afterEach(() => {
  if (useConfirmDialog().current.value) useConfirmDialog().settle(false);
  resetClientApi();
});

describe('createGoalActions createGoalObjective', () => {
  it('writes the objective and clears the plan and staged goal modes', async () => {
    modeStore().planModeBySession = { s1: true };
    modeStore().goalModeBySession = { s1: true };

    const created = await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).createGoalObjective('s1', 'improve coverage');

    expect(created).toBe(true);
    expect(apiMock.updateSession).toHaveBeenCalledExactlyOnceWith('s1', {
      goalObjective: 'improve coverage',
      planMode: false,
      towerMode: false,
    });
    expect(modeStore().planModeBySession.s1).toBe(false);
    expect(modeStore().goalModeBySession.s1).toBe(false);
  });

  it('keeps plan mode when goal mode is not staged', async () => {
    modeStore().planModeBySession = { s1: true };

    const created = await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).createGoalObjective('s1', 'improve coverage');

    expect(created).toBe(true);
    expect(modeStore().planModeBySession.s1).toBe(false);
  });

  it('atomically disables tower in the same write when creating a goal on a tower session', async () => {
    modeStore().towerModeBySession = { s1: true };

    const created = await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).createGoalObjective('s1', 'improve coverage');

    expect(created).toBe(true);
    expect(apiMock.updateSession).toHaveBeenCalledExactlyOnceWith('s1', {
      goalObjective: 'improve coverage',
      planMode: false,
      towerMode: false,
    });
    expect(modeStore().towerModeBySession.s1).toBe(false);
  });

  it('reports an existing goal without creating a duplicate', async () => {
    apiMock.updateSession.mockRejectedValue(
      new DaemonApiError({ code: 40913, msg: 'goal already exists', requestId: 'r' }),
    );

    const created = await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).createGoalObjective('s1', 'improve coverage');

    expect(created).toBe(false);
    expect(pushFailureSpy).toHaveBeenCalledWith(
      'createGoal',
      expect.anything(),
      expect.objectContaining({ sessionId: 's1', message: 'warnings.goal.alreadyExists' }),
      expect.anything(),
    );
  });

  it('reports an ambiguous failure without a structured message', async () => {
    apiMock.updateSession.mockRejectedValue(new TypeError('fetch failed'));

    const created = await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).createGoalObjective('s1', 'improve coverage');

    expect(created).toBe(false);
    expect(pushFailureSpy).toHaveBeenCalledWith(
      'createGoal',
      expect.anything(),
      expect.objectContaining({ sessionId: 's1', message: undefined }),
      expect.anything(),
    );
  });
});

describe('createGoalActions controlGoal', () => {
  it('sends the control write for the active session', async () => {
    sessionsStore().setActiveSessionId('s1');

    createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).controlGoal('pause');
    await vi.waitFor(() =>
      expect(apiMock.updateSession).toHaveBeenCalledWith('s1', { goalControl: 'pause' }),
    );
  });

  it('is a no-op without an active session', () => {
    createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).controlGoal('cancel');
    expect(apiMock.updateSession).not.toHaveBeenCalled();
  });

  it('clears tower mode locally when resuming a goal on a tower session', async () => {
    sessionsStore().setActiveSessionId('s1');
    modeStore().towerModeBySession = { s1: true };

    createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).controlGoal('resume');

    await vi.waitFor(() =>
      expect(apiMock.updateSession).toHaveBeenCalledExactlyOnceWith('s1', {
        goalControl: 'resume',
        towerMode: false,
      }),
    );
    expect(modeStore().towerModeBySession.s1).toBe(false);
  });

  it('reports a control failure', async () => {
    sessionsStore().setActiveSessionId('s1');
    apiMock.updateSession.mockRejectedValue(
      new DaemonApiError({ code: 40915, msg: 'status invalid', requestId: 'r' }),
    );

    createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).controlGoal('resume');
    await vi.waitFor(() =>
      expect(pushFailureSpy).toHaveBeenCalledWith(
        'controlGoal',
        expect.anything(),
        expect.objectContaining({ sessionId: 's1', message: 'warnings.goal.statusInvalid' }),
        expect.anything(),
      ),
    );
  });
});

describe('createGoalActions editGoalObjective', () => {
  it('sends the trimmed objective through the session profile', async () => {
    sessionsStore().setActiveSessionId('s1');

    expect(await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).editGoalObjective('  new  ')).toBe(true);
    expect(apiMock.updateSession).toHaveBeenCalledExactlyOnceWith('s1', {
      goalControl: 'edit',
      goalObjective: 'new',
    });
  });

  it('blocks empty and too-long objectives before writing', async () => {
    sessionsStore().setActiveSessionId('s1');
    const { editGoalObjective } = createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() });
    expect(await editGoalObjective('   ')).toBe(false);
    expect(await editGoalObjective('x'.repeat(4001))).toBe(false);
    expect(apiMock.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    [40914, 'warnings.goal.notFound'],
    [40915, 'warnings.goal.editComplete'],
    [40917, 'warnings.goal.objectiveEmpty'],
    [40918, 'warnings.goal.objectiveTooLong'],
  ])('reports server error %i with a localized message', async (code, message) => {
    sessionsStore().setActiveSessionId('s1');
    goalStore().applyGoalFrame('s1', { objective: 'obj', status: 'active', turnsUsed: 1, wallClockMs: 100 });
    apiMock.updateSession.mockRejectedValue(
      new DaemonApiError({ code, msg: 'x', requestId: 'r' }),
    );

    expect(await createGoalActions({ t: echoKeys, promptPipeline: makePromptPipeline() }).editGoalObjective('new')).toBe(false);
    expect(pushFailureSpy).toHaveBeenCalledWith(
      'editGoal',
      expect.anything(),
      expect.objectContaining({ sessionId: 's1', message }),
      expect.anything(),
    );
    expect(goalStore().goalBySession.s1?.objective).toBe('obj');
  });
});

describe('goalErrorMessage', () => {
  it('maps known daemon error codes', () => {
    expect(goalErrorMessage(echoKeys, new DaemonApiError({ code: 40918, msg: 'x', requestId: 'r' }))).toBe(
      'warnings.goal.objectiveTooLong',
    );
  });

  it('returns undefined for unknown codes and non-daemon errors', () => {
    expect(goalErrorMessage(echoKeys, new DaemonApiError({ code: 99999, msg: 'x', requestId: 'r' }))).toBeUndefined();
    expect(goalErrorMessage(echoKeys, new TypeError('fetch failed'))).toBeUndefined();
  });
});

describe('createGoalActions createGoal prompt outcome', () => {
  beforeEach(() => {
    permissionsStore().$reset();
    sessionsStore().setSessions([
      { id: 's1', title: 'S1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', cwd: '/workspace' } as AppSession,
    ]);
    sessionsStore().setActiveSessionId('s1');
    permissionsStore().pickInSession('s1', 'auto');
  });

  it.each([
    ['rejected', true],
    ['ok', false],
    ['queued', false],
  ] as const)('maps send outcome %s to promptRejected=%s', async (outcome, expected) => {
    const promptPipeline = makePromptPipeline({ sendPrompt: vi.fn(async () => outcome) });
    const result = await createGoalActions({ t: echoKeys, promptPipeline }).createGoal('improve coverage');
    expect(result.promptRejected).toBe(expected);
  });
});

describe('goal confirmation dialog', () => {
  const { activeWorkspaceId } = useWorkspaceViews();

  beforeEach(() => {
    permissionsStore().$reset();
    sessionsStore().setSessions([]);
    workspacesStore().workspaceRecencyFloor = {};
    workspacesStore().hiddenWorkspaceRoots = [];
    workspacesStore().workspaces = [
      { id: 'a', root: '/a', name: 'A', sessionCount: 0, lastOpenedAt: '2026-10-20T02:00:00Z' },
      { id: 'b', root: '/b', name: 'B', sessionCount: 0, lastOpenedAt: '2026-10-20T01:00:00Z' },
    ];
    workspacesStore().workspaceSortMode = 'recent';
    workspacesStore().storedActiveWorkspaceId = 'default-workspace';
  });

  afterEach(() => {
    workspacesStore().workspaces = [];
    workspacesStore().storedActiveWorkspaceId = null;
    workspacesStore().workspaceSortMode = 'manual';
  });

  it('creates the goal in the confirmed workspace', async () => {
    const promptPipeline = makePromptPipeline();
    const { createGoal } = createGoalActions({ t: echoKeys, promptPipeline });
    expect(activeWorkspaceId.value).toBe('a');

    const pending = createGoal('improve coverage');
    expect(useConfirmDialog().current.value).toMatchObject({
      title: 'workspace.goalStartTitle',
      message: 'workspace.goalStartConfirm',
      variant: 'primary',
    });
    useConfirmDialog().settle(true);
    const result = await pending;

    expect(promptPipeline.createDraftSession).toHaveBeenCalledExactlyOnceWith('a');
    expect(promptPipeline.submitPromptInternal).toHaveBeenCalledOnce();
    expect(result.sessionId).toBe('created');
  });

  it('aborts goal creation when the active workspace changes while confirming', async () => {
    const promptPipeline = makePromptPipeline();
    const { createGoal } = createGoalActions({ t: echoKeys, promptPipeline });
    expect(activeWorkspaceId.value).toBe('a');

    const pending = createGoal('improve coverage');
    expect(useConfirmDialog().current.value).not.toBeNull();
    workspacesStore().upsertWorkspacePreserveOrder({
      id: 'b', root: '/b', name: 'B', sessionCount: 0, lastOpenedAt: '2026-10-20T03:00:00Z',
    });
    expect(activeWorkspaceId.value).toBe('b');
    useConfirmDialog().settle(true);
    const result = await pending;

    expect(promptPipeline.createDraftSession).not.toHaveBeenCalled();
    expect(apiMock.updateSession).not.toHaveBeenCalled();
    expect(promptPipeline.submitPromptInternal).not.toHaveBeenCalled();
    expect(result.sessionId).toBeNull();
  });

  it('aborts without creating a session when the user cancels confirmation', async () => {
    const promptPipeline = makePromptPipeline();
    const { createGoal } = createGoalActions({ t: echoKeys, promptPipeline });

    const pending = createGoal('improve coverage');
    expect(useConfirmDialog().current.value).not.toBeNull();
    useConfirmDialog().settle(false);

    await expect(pending).resolves.toEqual({ sessionId: null, promptRejected: false });
    expect(promptPipeline.createDraftSession).not.toHaveBeenCalled();
    expect(apiMock.updateSession).not.toHaveBeenCalled();
  });
});
