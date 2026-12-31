import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, SESSION_OCCUPIED_CODE, type AppQueuedInput, type AppSession, type PromptSubmission } from '../../../src/renderer/core/api';
import type { ActivityState } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { hasPendingSessionResume, resetSessionOccupancyState } from '../../../src/renderer/client/client/sessionOccupancy';
import { sideChatDrafts } from '../../../src/renderer/client/client/sideChatDrafts';
import { sessionAccessStore } from '../../../src/renderer/client/stores/sessionAccess';
import type { PromptEnvelopeContent } from '../../../src/renderer/client/client/types';
import { createPromptPipeline, type PromptPipelineDeps } from '../../../src/renderer/client/client/usePromptPipeline';
import { useConfirmDialog } from '../../../src/renderer/client/composables/useConfirmDialog';
import { useNewSessionEnvironment } from '../../../src/renderer/client/composables/useNewSessionEnvironment';
import { setProductTracker } from '../../../src/renderer/client/contracts';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { queuedPromptViews } from '../../../src/renderer/client/client/queuedPromptViews';
import { useOptimisticPrompts } from '../../../src/renderer/client/composables/useOptimisticPrompts';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionViewsStore } from '../../../src/renderer/client/stores/sessionViews';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { beginFirstPrompt, settleFirstPrompt } from '../../../src/renderer/client/lib/firstPromptDrafts';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { networkError } from './daemonErrors';
import { appSession, heldPromptFixture, sessionWorktree, workspaceGitBranches } from '../../../src/renderer/client/testing/worktreeFixtures';

const SID = 's1';
const OTHER = 's0';
const AT = '2026-11-18T00:00:00.000Z';
const NOT_FOUND = 40402;

const apiError = (code: number): DaemonApiError => new DaemonApiError({ code, msg: `code ${code}`, requestId: 'r1' });
const queued = (promptId: string, extra: Partial<AppQueuedInput> = {}): AppQueuedInput => ({
  promptId, content: [{ type: 'text', text: promptId }], createdAt: AT, ...extra,
});

const pushFailure = vi.spyOn(warningsStore(), 'pushOperationFailure');
const reported = (): string[] => pushFailure.mock.calls.map(([operation]) => operation);

function acceptAs(kind: 'turn' | 'queue' | 'steer') {
  return async (_sid: string, input: PromptSubmission) => ({ promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: kind });
}

function rig(options: { sessions?: AppSession[]; api?: Record<string, unknown> } = {}) {
  const activity = ref<ActivityState>('idle');
  const state = {
    running: false,
    compacting: false,
    unechoed: false,
    held: false,
    waiting: false,
    transcript: new Set<string>(),
    abortable: undefined as string | undefined,
    lastTurn: undefined as string | undefined,
  };
  const api = {
    submitPrompt: vi.fn(acceptAs('turn')),
    steerPrompts: vi.fn(async (_sid: string, promptIds: string[]) => ({ steered: true, promptIds })),
    abortPrompt: vi.fn(async () => ({ aborted: true })),
    abortQueuedPrompt: vi.fn(async () => ({ aborted: true })),
    moveQueuedPrompt: vi.fn(async () => undefined),
    cancelSession: vi.fn(async () => ({ cancelled: true })),
    continueSession: vi.fn(async () => ({})),
    uploadFile: vi.fn(async () => ({ id: 'f1', name: 'shot.png', mediaType: 'image/png', size: 1 })),
    createSession: vi.fn(async () => appSession({ id: 'new' })),
    getWorkspaceGitBranches: vi.fn(async () => workspaceGitBranches()),
    sessionWorktreeAction: vi.fn(),
    ...options.api,
  };
  initClientApi(createFakeKimiWebApi(api as never));
  sessionsStore().setSessions(options.sessions ?? [
    appSession({ id: OTHER, worktree: sessionWorktree('running'), model: 'gone' }),
    appSession({ id: SID }),
  ]);
  sessionsStore().setActiveSessionId(SID);
  let sequence = 0;
  const deps = {
    sideChat: { openSideChatOn: vi.fn(async () => ({ target: { agentId: 'btw', seq: 1 }, sent: true })) },
    modelProvider: {
      activateSkill: vi.fn(async () => true),
      setSessionModel: vi.fn(async () => true),
      normalizeDraftSessionModel: vi.fn(async () => true),
    },
    activity: computed(() => activity.value),
    nextOptimisticMsgId: () => `bubble-${(sequence += 1)}`,
    persistSessionProfile: vi.fn(async () => true),
    whenSessionProfileSettled: vi.fn(async () => true),
    isMainTurnRunning: () => state.running,
    hasUnechoedPrompt: () => state.unechoed,
    transcriptHasPrompt: (_sid: string, promptId: string) => state.transcript.has(promptId),
    isCompacting: () => state.compacting,
    isQueueHeld: (sid: string) => sid === SID && state.held,
    isMainWaitForWaiting: () => state.waiting,
    promptIdToAbort: () => state.abortable,
    lastAgentTurnId: () => state.lastTurn,
    selectSession: vi.fn(async (sid: string) => sessionsStore().setActiveSessionId(sid)),
    upsertSessionSorted: vi.fn((next: AppSession) => sessionsStore().upsertSessionSorted(next)),
    watchDraftEntry: () => () => true,
  };
  const pipeline = createPromptPipeline(deps as unknown as PromptPipelineDeps);
  const prompt = (text: string, extra: Partial<PromptEnvelopeContent> = {}) => pipeline.createPromptEnvelope({ text, ...extra });
  const enqueue = (...texts: string[]): string[] => {
    for (const text of texts) promptStore().enqueueForSession(SID, prompt(text));
    return lined().map((entry) => entry.id!);
  };
  return { activity, api, deps, pipeline, prompt, enqueue, state };
}

const lined = () => promptStore().queuedBySession[SID] ?? [];
const linedTexts = (): string[] => lined().map((entry) => entry.text);
const bubbles = (sid = SID) => promptStore().optimisticMessagesBySession[sid] ?? [];
const sent = (api: { submitPrompt: ReturnType<typeof vi.fn> }) =>
  api.submitPrompt.mock.calls.map((call) => call[1] as PromptSubmission);
const sentTexts = (api: { submitPrompt: ReturnType<typeof vi.fn> }): string[] =>
  sent(api).map((input) => input.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'));

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

function resetStores(): void {
  const prompt = promptStore();
  for (const sid of [SID, OTHER, 'new']) prompt.forgetPromptState(sid);
  prompt.queueBySession = {};
  prompt.queuedBySession = {};
  prompt.inFlightBySession = {};
  prompt.optimisticMessagesBySession = {};
  prompt.pendingCompactionBySession = {};
  prompt.heldFirstPromptBySession = {};
  for (const sid of [SID, OTHER, 'new']) {
    prompt.clearQueueFlushFailure(sid);
    prompt.settleContinueTurnStart(sid);
  }
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionViewsStore().clearUnread(SID);
  sessionViewsStore().clearUnread(OTHER);
  modeStore().resetMode();
  permissionsStore().$reset();
  useNewSessionEnvironment().reset();
  warningsStore().resetWarnings();
  resetSessionOccupancyState();
  sideChatDrafts.clear();
  modelsStore().setModels([{ id: 'kimi-k3', provider: 'managed:kimi-code', model: 'kimi-k3', maxContextSize: 0 }]);
  modelsStore().setDraftModel(null);
  modelsStore().setDefaultModel(null);
}

beforeEach(() => {
  resetStores();
  showOnlyWorkspace('workspace');
  setKimiClientDeps({ t: (key) => key });
  pushFailure.mockClear();
});

afterEach(() => {
  resetStores();
  showOnlyWorkspace(null);
  resetClientApi();
  resetKimiClientDeps();
  setProductTracker({ track: () => {} });
});

type Rig = ReturnType<typeof rig>;

const BUSY: readonly { name: string; make: (r: Rig) => void; clear: (r: Rig) => void }[] = [
  { name: 'the session is active', make: (r) => { r.activity.value = 'running'; }, clear: (r) => { r.activity.value = 'idle'; } },
  { name: 'the main agent is in a turn', make: (r) => { r.state.running = true; }, clear: (r) => { r.state.running = false; } },
  { name: 'the conversation is being compacted', make: (r) => { r.state.compacting = true; }, clear: (r) => { r.state.compacting = false; } },
  { name: 'a compaction is scheduled', make: () => promptStore().setPendingCompaction(SID, { promptId: 'c1' }), clear: () => promptStore().setPendingCompaction(SID, undefined) },
  { name: 'an earlier message has not reached the transcript', make: (r) => { r.state.unechoed = true; }, clear: (r) => { r.state.unechoed = false; } },
  { name: 'the server still has queued messages', make: () => promptStore().setQueue(SID, [queued('q1')]), clear: () => promptStore().clearQueue(SID) },
  { name: 'a continued turn is starting', make: () => promptStore().beginContinueTurnStart(SID), clear: () => promptStore().settleContinueTurnStart(SID) },
];
const busyWhen = (...names: string[]) => BUSY.filter(({ name }) => names.some((part) => name.includes(part)));

describe('sending while the session is busy', () => {
  it('shows a message as sent at once when nothing is in the way', async () => {
    const { pipeline, prompt } = rig();
    const sending = pipeline.sendPrompt(prompt('hello'));
    await settle();

    expect(bubbles()[0]?.metadata?.['kimiWeb.queued']).toBeUndefined();
    expect(await sending).toBe('ok');
  });

  it.each(BUSY)('shows a message as queued before the server answers when $name', async ({ make }) => {
    const answer = Promise.withResolvers<never>();
    const r = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    make(r);

    const sending = r.pipeline.sendPrompt(r.prompt('next'));
    await settle();

    expect(bubbles()[0]?.metadata).toMatchObject({ 'kimiWeb.optimisticUserMessage': true, 'kimiWeb.queued': true });
    answer.reject(apiError(50001));
    expect(await sending).toBe('rejected');
  });

  it('keeps what the queue shows of a message while the server has not answered', async () => {
    const answer = Promise.withResolvers<never>();
    const { activity, api, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    activity.value = 'running';

    const sending = pipeline.sendPrompt(prompt('next'), '/goal next');
    await settle();

    expect(sent(api)[0]?.metadata).toMatchObject({ edit_text: '/goal next' });
    expect(bubbles()[0]?.metadata?.['kimiWeb.clientMetadata']).toEqual(sent(api)[0]?.metadata);
    answer.reject(apiError(50001));
    await sending;
    expect(bubbles()).toEqual([]);
  });

  describe('when the connection comes back before the server has answered', () => {
    const send = async () => {
      const answer = Promise.withResolvers<{ promptId: string; userMessageId: string; acceptedAs: 'queue' }>();
      const { activity, api, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
      activity.value = 'running';
      const sending = pipeline.sendPrompt(prompt('next'));
      await settle();
      const promptId = sent(api)[0]!.promptId!;
      return {
        sending,
        promptId,
        accept: () => answer.resolve({ promptId, userMessageId: promptId, acceptedAs: 'queue' }),
        lose: () => answer.reject(apiError(50001)),
      };
    };
    const reconnect = (listed: readonly string[]) => {
      promptStore().awaitQueueSnapshots();
      promptStore().setQueue(SID, listed.map((promptId) => queued(promptId)));
    };
    const waiting = () => bubbles().map((message) => message.metadata?.['kimiWeb.promptId']);

    it('keeps showing the message until the server lists it', async () => {
      const { sending, promptId, accept } = await send();
      reconnect([]);
      expect(waiting()).toEqual([promptId]);

      promptStore().setQueue(SID, [queued(promptId)]);
      accept();
      expect(await sending).toBe('queued');
      expect(waiting()).toEqual([promptId]);
    });

    it('drops the message once the answer shows that somebody else removed it', async () => {
      const { sending, promptId, accept } = await send();
      promptStore().setQueue(SID, [queued(promptId)]);
      reconnect([]);
      expect(waiting()).toEqual([promptId]);

      accept();
      expect(await sending).toBe('queued');
      expect(waiting()).toEqual([]);
    });

    it('keeps a message that left the queue to run before its answer came', async () => {
      const { sending, promptId, accept } = await send();
      reconnect([]);
      promptStore().setQueue(SID, [queued(promptId)]);
      promptStore().setQueue(SID, []);

      accept();
      expect(await sending).toBe('queued');
      expect(waiting()).toEqual([promptId]);
    });

    it('drops a message somebody else removed later, although its answer was lost', async () => {
      const { sending, promptId, lose } = await send();
      promptStore().setQueue(SID, [queued(promptId)]);
      lose();
      expect(await sending).toBe('queued');

      reconnect([]);
      expect(waiting()).toEqual([]);
    });

    it('takes the message back when sending it fails', async () => {
      const { sending, lose } = await send();
      reconnect([]);
      lose();
      expect(await sending).toBe('rejected');
      expect(waiting()).toEqual([]);
    });
  });

  it('shows the second of two messages sent at once as queued', async () => {
    const answers = [Promise.withResolvers<never>(), Promise.withResolvers<never>()];
    let call = 0;
    const { pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answers[call++]!.promise) } });

    const sends = [pipeline.sendPrompt(prompt('one')), pipeline.sendPrompt(prompt('two'))];
    await settle();

    expect(bubbles().map((message) => message.metadata?.['kimiWeb.queued'])).toEqual([undefined, true]);
    for (const answer of answers) answer.reject(apiError(50001));
    await Promise.all(sends);
  });

  it('never shows a message steered into the running turn as queued', async () => {
    const answer = Promise.withResolvers<never>();
    const { activity, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    activity.value = 'running';

    const sending = pipeline.steerPrompt(prompt('also this'));
    await settle();

    expect(bubbles()[0]?.metadata).toMatchObject({ 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'sending' });
    expect(bubbles()[0]?.metadata?.['kimiWeb.queued']).toBeUndefined();
    answer.reject(apiError(50001));
    await sending;
    expect(reported()).toEqual(['steer']);
  });

  it('shows a message in tower mode as steered at once, unless it was asked to queue', async () => {
    const settled = Promise.withResolvers<boolean>();
    const { activity, api, deps, pipeline, prompt } = rig();
    activity.value = 'running';
    modeStore().towerModeBySession = { [SID]: true };
    deps.whenSessionProfileSettled.mockReturnValue(settled.promise);

    const sends = [pipeline.sendPrompt(prompt('steer')), pipeline.sendPrompt(prompt('queue'), undefined, { forceQueue: true })];
    await settle();

    expect(bubbles().map(({ metadata }) => [metadata?.['kimiWeb.steered'], metadata?.['kimiWeb.queued']])).toEqual([[true, undefined], [undefined, true]]);
    settled.resolve(true);
    await Promise.all(sends);
    expect(sent(api).map((input) => input.delivery)).toEqual(['steer', 'queue']);
  });

  it('drops the queued mark once tower mode decides to steer', async () => {
    const answer = Promise.withResolvers<never>();
    const { activity, deps, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    activity.value = 'running';
    deps.whenSessionProfileSettled.mockImplementation(async () => {
      modeStore().towerModeBySession = { [SID]: true };
      return true;
    });

    const sending = pipeline.sendPrompt(prompt('also this'));
    await settle();

    expect(bubbles()[0]?.metadata).toMatchObject({ 'kimiWeb.steered': true });
    expect(bubbles()[0]?.metadata?.['kimiWeb.queued']).toBeUndefined();
    answer.reject(apiError(50001));
    await sending;
  });

  it.each(BUSY.filter(({ name }) => !name.includes('earlier message') && !name.includes('in a turn')))(
    'tells the composer that a message would queue, or steer in tower mode, when $name', (condition) => {
      const r = rig();
      expect([r.pipeline.wouldEnqueuePrompt(), r.pipeline.wouldSteerPrompt()]).toEqual([false, false]);

      condition.make(r);
      expect([r.pipeline.promptBacklog(SID), r.pipeline.wouldEnqueuePrompt(), r.pipeline.wouldSteerPrompt()]).toEqual(['busy', true, false]);

      modeStore().towerModeBySession = { [SID]: true };
      expect([r.pipeline.wouldEnqueuePrompt(), r.pipeline.wouldSteerPrompt()]).toEqual([false, true]);
      r.state.waiting = true;
      expect([r.pipeline.wouldEnqueuePrompt(), r.pipeline.wouldSteerPrompt()]).toEqual([true, false]);
      condition.clear(r);
      for (const waiting of [true, false]) {
        r.state.waiting = waiting;
        expect([r.pipeline.wouldEnqueuePrompt(), r.pipeline.wouldSteerPrompt()]).toEqual([false, false]);
      }
    },
  );

  it('queues behind messages kept in this window and behind a held queue, whatever the mode', () => {
    const { enqueue, pipeline, state } = rig();
    modeStore().towerModeBySession = { [SID]: true };
    state.held = true;
    expect([pipeline.wouldEnqueuePrompt(), pipeline.wouldSteerPrompt()]).toEqual([true, false]);
    state.held = false;

    modeStore().towerModeBySession = {};
    enqueue('kept');
    expect(pipeline.promptBacklog(SID)).toBe('lined-up');
    expect([pipeline.wouldEnqueuePrompt(), pipeline.wouldSteerPrompt()]).toEqual([true, false]);
  });

  it('asks about the session it is given, and never queues without one', () => {
    const { pipeline } = rig();
    promptStore().setQueue(SID, [queued('q1')]);
    modeStore().towerModeBySession = { [SID]: true };
    sessionsStore().setSessions([appSession({ id: OTHER }), appSession({ id: SID })]);
    sessionsStore().setActiveSessionId(OTHER);
    expect([pipeline.wouldSteerPrompt(SID), pipeline.wouldSteerPrompt()]).toEqual([true, false]);

    sessionsStore().setActiveSessionId(undefined);
    expect([pipeline.wouldEnqueuePrompt(), pipeline.wouldSteerPrompt()]).toEqual([false, false]);
  });
});

describe('what a sent message carries', () => {
  it('gives an attached skill the same arguments an idle activation gets: names for attached files, not composer links', async () => {
    const { api, pipeline, prompt } = rig();
    const link = '[notes.txt](kimi-code-composer://attachments/1)';
    const pill = '[deploy](kimi-code://skill/deploy)';
    await pipeline.sendPrompt(prompt(`${pill} read ${link} now`, { skills: [{ name: 'deploy', args: `read ${link} now` }] }));
    await pipeline.sendPrompt(prompt(pill, { skills: [{ name: 'deploy' }] }));

    expect(sent(api)[0]?.skills).toEqual([{ name: 'deploy', args: 'read notes.txt now' }]);
    expect(sent(api)[1]?.skills).toEqual([{ name: 'deploy' }]);
    expect(bubbles()[0]?.metadata).toMatchObject({ origin: { skillActivations: [{ skillName: 'deploy', skillArgs: 'read notes.txt now' }] } });
  });

  it('sends skills and the composer content only when there are any', async () => {
    const { api, pipeline, prompt } = rig();
    const snapshot = { version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, attachments: [], attachmentOrder: [] };
    await pipeline.sendPrompt(prompt('plain'));
    await pipeline.sendPrompt(prompt('rich', { skills: [{ name: 'review', path: '/skills/review', args: 'src' }], snapshot: snapshot as never }), 'edit me');

    expect(sent(api)[0]?.skills).toBeUndefined();
    expect(sent(api)[0]?.metadata).toBeUndefined();
    expect(sent(api)[1]).toMatchObject({ skills: [{ name: 'review' }], metadata: { kimi_code_composer: snapshot, edit_text: 'edit me' } });
    const [plain, rich] = bubbles();
    expect(plain?.metadata).not.toHaveProperty('kimiWeb.composerSnapshot');
    expect(plain?.metadata).not.toHaveProperty('origin');
    expect(rich?.metadata).toMatchObject({
      'kimiWeb.composerSnapshot': snapshot,
      origin: { kind: 'user', skillActivations: [{ skillName: 'review', skillPath: '/skills/review', skillArgs: 'src' }] },
    });
  });

  it('sends nothing for an empty message or without an open session', async () => {
    const { api, pipeline, prompt } = rig();
    expect(await pipeline.sendPrompt(prompt(''))).toBe('rejected');
    expect(bubbles()).toEqual([]);

    sessionsStore().setActiveSessionId(undefined);
    expect(await pipeline.sendPrompt(prompt('hello'))).toBe('rejected');
    expect(await pipeline.steerPrompt(prompt('hello'))).toBe('rejected');
    expect(await pipeline.steerQueued('q1')).toBe('rejected');
    expect(await pipeline.unqueue('q1')).toBe(false);
    await pipeline.reorderQueue('q1', undefined);
    expect(reported()).toEqual([]);
    pipeline.enqueue(prompt('hello'));
    expect(promptStore().queuedBySession).toEqual({});
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('starts an armed goal with the trimmed text and leaves the modes it excludes', async () => {
    const { api, deps, pipeline, prompt } = rig();
    modeStore().goalModeBySession = { [SID]: true };
    modeStore().planModeBySession = { [SID]: true };
    modeStore().towerModeBySession = { [SID]: true, [OTHER]: true };

    expect(await pipeline.sendPrompt(prompt('  ship it \n'))).toBe('ok');

    expect(deps.persistSessionProfile).toHaveBeenCalledExactlyOnceWith({ goalObjective: 'ship it', planMode: false, towerMode: false }, SID);
    expect(modeStore().goalModeBySession[SID]).toBe(false);
    expect(modeStore().planModeBySession[SID]).toBe(false);
    expect(modeStore().towerModeBySession).toEqual({ [SID]: false, [OTHER]: true });
    expect(sent(api)[0]?.delivery).toBe('queue');
  });

  it('switches a session whose model is gone to one that can answer, and only that session', async () => {
    const { deps, pipeline, prompt } = rig({ sessions: [appSession({ id: OTHER }), appSession({ id: SID, model: 'gone' })] });
    modelsStore().setDefaultModel('kimi-k3');
    await pipeline.sendPrompt(prompt('hello'));
    expect(deps.modelProvider.setSessionModel).toHaveBeenCalledExactlyOnceWith(SID, 'kimi-k3');

    deps.modelProvider.setSessionModel.mockClear();
    sessionsStore().setSessions([appSession({ id: OTHER, model: 'gone' }), appSession({ id: SID })]);
    await pipeline.sendPrompt(prompt('again'));
    expect(deps.modelProvider.setSessionModel).not.toHaveBeenCalled();
  });
});

describe('when a send does not go through', () => {
  it('takes a message whose answer was lost for sent once the transcript shows it', async () => {
    const r = rig({ api: { submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => {
      r.state.transcript.add(input.promptId!);
      throw apiError(50001);
    }) } });

    expect(await r.pipeline.sendPrompt(r.prompt('hello'))).toBe('ok');
    expect(bubbles()).toEqual([]);
    expect(reported()).toEqual([]);
  });

  it('keeps a message whose answer was lost as queued once the server lists it', async () => {
    const { pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => {
      promptStore().setQueue(SID, [queued('someone-else'), queued(input.promptId!)]);
      throw apiError(50001);
    }) } });

    expect(await pipeline.steerPrompt(prompt('hello'))).toBe('queued');
    expect(bubbles()[0]?.metadata).toMatchObject({ 'kimiWeb.queued': true, 'kimiWeb.steered': undefined });
    expect(reported()).toEqual([]);
  });

  it('reports a failed message although the server lists somebody else\'s', async () => {
    const { pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(async () => {
      promptStore().setQueue(SID, [queued('someone-else')]);
      throw apiError(50001);
    }) } });

    expect(await pipeline.sendPrompt(prompt('hello'))).toBe('rejected');
    expect(bubbles()).toEqual([]);
    expect(reported()).toEqual(['sendPrompt']);
  });

  it('enters the read-only banner without dialogs or toasts on occupied sends and keeps one pending resume', async () => {
    const { pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(async () => { throw apiError(SESSION_OCCUPIED_CODE); }) } });
    const dialog = useConfirmDialog();

    expect(await pipeline.sendPrompt(prompt('from the queue'))).toBe('rejected');
    expect(dialog.isConfirmOpen.value).toBe(false);
    expect(warningsStore().warnings).toHaveLength(0);
    expect(sessionAccessStore().isReadOnly(SID)).toBe(true);
    expect(hasPendingSessionResume(SID)).toBe(true);

    sessionAccessStore().clearReadOnly(SID);
    expect(await pipeline.sendPrompt(prompt('from the composer'), undefined, { recoverConflicts: true })).toBe('rejected');
    expect(dialog.isConfirmOpen.value).toBe(false);
    expect(warningsStore().warnings).toHaveLength(0);
    expect(sessionAccessStore().isReadOnly(SID)).toBe(true);
    expect(hasPendingSessionResume(SID)).toBe(true);
    expect(bubbles()).toEqual([]);
  });

  it('withdraws a message that was still being prepared when its session was closed', async () => {
    const { api, deps, pipeline, prompt } = rig();
    deps.whenSessionProfileSettled.mockImplementation(async () => {
      permissionsStore().clearSession(SID);
      return true;
    });

    expect(await pipeline.sendPrompt(prompt('hello'))).toBe('rejected');
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(bubbles()).toEqual([]);
    expect(reported()).toEqual([]);
  });
});

describe('messages kept in this window', () => {
  it('sends the next one after a message is accepted or stopped, not after it was refused or queued', async () => {
    for (const [answer, expected] of [
      [acceptAs('turn'), ['now', 'kept']],
      [async (_sid: string, input: PromptSubmission) => ({ promptId: input.promptId!, userMessageId: input.promptId!, aborted: true }), ['now', 'kept']],
      [acceptAs('queue'), ['now']],
      [async () => { throw apiError(50001); }, ['now']],
    ] as const) {
      const { api, enqueue, pipeline, prompt } = rig();
      api.submitPrompt.mockImplementationOnce(answer as never);
      enqueue('kept');
      await pipeline.submitPromptInternal(SID, prompt('now'));
      await settle();
      expect(sentTexts(api)).toEqual(expected);
      resetStores();
    }
  });

  it.each(busyWhen('in a turn', 'being compacted', 'not reached the transcript', 'continued turn'))(
    'waits while $name', async (condition) => {
      const r = rig();
      r.enqueue('kept');
      condition.make(r);
      r.pipeline.resumeQueueIfIdle(SID);
      await settle();
      expect(r.api.submitPrompt).not.toHaveBeenCalled();

      condition.clear(r);
      r.pipeline.resumeQueueIfIdle(SID);
      await settle();
      expect(sentTexts(r.api)).toEqual(['kept']);
    },
  );

  it('waits while another message is being sent', async () => {
    const { api, enqueue, pipeline } = rig();
    enqueue('kept');
    promptStore().setInFlight(SID, true);
    pipeline.resumeQueueIfIdle(SID);
    await settle();

    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('sends a kept message with everything it was written with', async () => {
    const { api, pipeline, prompt } = rig();
    const snapshot = { version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] }, attachments: [], attachmentOrder: [] };
    promptStore().enqueueForSession(SID, prompt('look', {
      snapshot: snapshot as never,
      attachments: [{ kind: 'image', fileId: 'f1' }],
      skills: [{ name: 'review' }],
    }), 'edit me');

    pipeline.flushQueueHead(SID);
    await settle();

    expect(sent(api)[0]).toMatchObject({
      content: [{ type: 'text', text: 'look' }, { type: 'image', source: { kind: 'file', fileId: 'f1' } }],
      skills: [{ name: 'review' }],
      metadata: { kimi_code_composer: snapshot, edit_text: 'edit me' },
    });
  });

  it('puts a refused message back in front, gives up after three attempts and moves on when it is withdrawn', async () => {
    const { api, enqueue, pipeline } = rig({ api: { submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => {
      if (input.content.some((part) => part.type === 'text' && part.text === 'bad')) throw apiError(50001);
      return { promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'turn' as const };
    }) } });
    const [bad, , last] = enqueue('bad', 'good', 'last');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      pipeline.resumeQueueIfIdle(SID);
      await settle();
      expect(linedTexts()).toEqual(['bad', 'good', 'last']);
    }
    expect(sentTexts(api)).toEqual(['bad', 'bad', 'bad']);

    expect(await pipeline.unqueue(last!)).toBe(true);
    await settle();
    expect(api.submitPrompt).toHaveBeenCalledTimes(3);
    expect(await pipeline.unqueue(bad!)).toBe(true);
    await settle();
    expect(sentTexts(api)).toEqual(['bad', 'bad', 'bad', 'good']);
    expect(lined()).toEqual([]);
  });

  it('moves on when another message is put in front of one that failed three times', async () => {
    const { api, enqueue, pipeline } = rig({ api: { submitPrompt: vi.fn(async () => { throw apiError(50001); }) } });
    const [bad, good] = enqueue('bad', 'good');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      pipeline.flushQueueHead(SID);
      await settle();
    }
    api.submitPrompt.mockImplementation(acceptAs('turn'));

    await pipeline.reorderQueue(good!, bad!);
    await settle();

    expect(sentTexts(api)).toEqual(['bad', 'bad', 'bad', 'good', 'bad']);
  });

  it('counts failures per message and forgets them after a success', async () => {
    let fail = true;
    const { api, enqueue, pipeline } = rig({ api: { submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => {
      if (fail) throw apiError(50001);
      return { promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'queue' as const };
    }) } });
    enqueue('first', 'second');
    const attempt = async () => { pipeline.flushQueueHead(SID); await settle(); };
    await attempt();
    await attempt();
    fail = false;
    await attempt();
    expect(linedTexts()).toEqual(['second']);
    expect(promptStore().queueFlushFailureFor(SID)).toBeUndefined();
    fail = true;
    for (let i = 0; i < 5; i += 1) await attempt();

    expect(sentTexts(api)).toEqual(['first', 'first', 'first', 'second', 'second', 'second']);
  });

  it('gives a message moved to the front its own three attempts', async () => {
    const { api, enqueue, pipeline } = rig({ api: { submitPrompt: vi.fn(async () => { throw apiError(50001); }) } });
    const [first, second] = enqueue('first', 'second');
    const attempt = async () => { pipeline.flushQueueHead(SID); await settle(); };
    await attempt();
    await attempt();
    await pipeline.reorderQueue(second!, first!);
    for (let i = 0; i < 5; i += 1) await attempt();

    expect(sentTexts(api)).toEqual(['first', 'first', 'second', 'second', 'second']);
  });

  it('does not bring a refused message back into a session that was deleted meanwhile', async () => {
    const { enqueue, pipeline } = rig({ api: { submitPrompt: vi.fn(async () => {
      sessionsStore().setSessions([appSession({ id: OTHER })]);
      throw apiError(50001);
    }) } });
    const [id] = enqueue('kept');

    pipeline.flushQueueHead(SID);
    await settle();
    expect(lined()).toEqual([]);

    sessionsStore().setSessions([appSession({ id: OTHER }), appSession({ id: SID })]);
    enqueue('again');
    expect(id).toBeDefined();
    expect(await pipeline.steerQueued(lined()[0]!.id!)).toBe('rejected');
    expect(lined()).toEqual([]);
  });

  it('steers the chosen message and puts it back where it was when that fails', async () => {
    const { api, enqueue, pipeline } = rig();
    const [first, second] = enqueue('first', 'second', 'third');
    api.submitPrompt.mockRejectedValueOnce(apiError(50001));

    expect(await pipeline.steerQueued(second!)).toBe('rejected');
    expect(linedTexts()).toEqual(['first', 'second', 'third']);
    api.submitPrompt.mockImplementation(acceptAs('steer'));
    expect(await pipeline.steerQueued(first!)).toBe('ok');
    expect(sent(api).slice(0, 2).map((input) => input.delivery)).toEqual(['steer', 'steer']);
    expect(sentTexts(api).slice(0, 2)).toEqual(['second', 'first']);
  });

  it('keeps a steered message waiting while the queue is held', async () => {
    const { api, enqueue, pipeline, prompt, state } = rig();
    state.held = true;
    const [first] = enqueue('first');

    expect(await pipeline.steerQueued(first!)).toBe('ok');
    expect(await pipeline.steerPrompt(prompt('second'), 'edit me')).toBe('queued');
    expect(await pipeline.sendPrompt(prompt('third'))).toBe('queued');

    expect(linedTexts()).toEqual(['first', 'second', 'third']);
    expect(lined()[1]?.editText).toBe('edit me');
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('moves a kept message and ignores a move that changes nothing', async () => {
    const { enqueue, pipeline } = rig();
    const [a, b, c] = enqueue('a', 'b', 'c');

    await pipeline.reorderQueue(a!, a!);
    await pipeline.reorderQueue(a!, b!);
    await pipeline.reorderQueue(a!, 'gone');
    await pipeline.reorderQueue(c!, undefined);
    expect(linedTexts()).toEqual(['a', 'b', 'c']);
    await pipeline.reorderQueue(c!, a!);
    expect(linedTexts()).toEqual(['c', 'a', 'b']);
    await pipeline.reorderQueue(c!, undefined);
    expect(linedTexts()).toEqual(['a', 'b', 'c']);
  });
});

describe('a message that a prompt script checks before it is steered', () => {
  const list = (steer?: 'checking' | 'refused', promptId = 'q1') => promptStore().setQueue(SID, [queued(promptId, steer === undefined ? {} : { steer })]);
  const places = () => {
    const { pendingTranscriptOptimisticMessages, pendingQueueOptimisticMessages } = useOptimisticPrompts();
    return {
      transcript: pendingTranscriptOptimisticMessages(SID).map(({ metadata }) => [metadata?.['kimiWeb.promptId'], metadata?.['kimiWeb.steerPhase']]),
      queue: queuedPromptViews(createFakeKimiWebApi({}), SID, {
        held: [],
        confirmed: promptStore().queueBySession[SID] ?? [],
        sending: pendingQueueOptimisticMessages(SID),
      }).map(({ id }) => id),
    };
  };
  const steer = async () => {
    const answer = Promise.withResolvers<{ promptId: string; userMessageId: string; acceptedAs: 'queue' }>();
    const { api, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    const sending = pipeline.steerPrompt(prompt('hello'));
    await settle();
    const id = sent(api)[0]!.promptId!;
    return { id, accept: async () => { answer.resolve({ promptId: id, userMessageId: id, acceptedAs: 'queue' }); expect(await sending).toBe('queued'); } };
  };
  const talk = (id: string) => ({ transcript: [[id, 'accepted']], queue: [] });
  const wait = (id: string) => ({ transcript: [], queue: [id] });

  it.each(['before', 'after'])('stays in the conversation while the script runs and once it is let in, when the list comes %s the answer', async (order) => {
    const { id, accept } = await steer();
    if (order === 'after') await accept();
    expect(places()).toMatchObject({ transcript: [[id, order === 'after' ? undefined : 'sending']], queue: [] });
    list('checking', id);
    expect(places()).toEqual(talk(id));
    if (order === 'before') await accept();
    expect(places()).toEqual(talk(id));

    promptStore().setQueue(SID, []);
    expect(places()).toEqual(talk(id));
  });

  it('stays in the conversation when the script is done before the answer comes', async () => {
    const { id, accept } = await steer();
    list('checking', id);
    promptStore().setQueue(SID, []);
    await accept();

    expect(places()).toEqual(talk(id));
  });

  it.each(['before', 'after'])('moves to the queue when the script refuses it %s the answer', async (order) => {
    const { id, accept } = await steer();
    list('checking', id);
    if (order === 'after') await accept();
    list('refused', id);
    if (order === 'before') await accept();

    expect(places()).toEqual(wait(id));
  });

  it('waits in the queue, as before, when the server does not say that a script runs', async () => {
    const { id, accept } = await steer();
    await accept();
    list(undefined, id);

    expect(places()).toEqual(wait(id));
  });

  it('is shown in the conversation of a page that did not send it, for as long as the script runs', () => {
    list('checking');
    expect(places()).toEqual(talk('q1'));
    list('refused');
    expect(places()).toEqual(wait('q1'));
  });

  it('goes back to the queue when a message steered from there is refused, also for the second time', async () => {
    const { pipeline } = rig();
    list();
    expect(await pipeline.steerQueued('q1')).toBe('ok');
    list('checking');
    expect(places()).toEqual(talk('q1'));
    list('refused');
    expect(places()).toEqual(wait('q1'));

    expect(await pipeline.steerQueued('q1')).toBe('ok');
    expect(places()).toEqual(wait('q1'));
  });
});

describe('while compaction is running', () => {
  it('sends a steered prompt as a queued one', async () => {
    const r = rig({ api: { submitPrompt: vi.fn(async (_sid: string, input: PromptSubmission) => {
      promptStore().setQueue(SID, [queued(input.promptId!)]);
      return { promptId: input.promptId!, userMessageId: input.promptId!, acceptedAs: 'queue' as const };
    }) } });
    r.state.compacting = true;

    expect(await r.pipeline.steerPrompt(r.prompt('after compact'))).toBe('queued');
    expect(sent(r.api).map((input) => input.delivery)).toEqual(['queue']);
    expect((promptStore().queueBySession[SID] ?? []).map((input) => input.promptId)).toEqual([sent(r.api)[0]!.promptId]);
  });

  it('keeps a locally queued message in the queue until compaction ends', async () => {
    const r = rig({ api: { submitPrompt: vi.fn(acceptAs('steer')) } });
    r.state.compacting = true;
    r.enqueue('first', 'second');
    const first = lined()[0]!.id!;

    expect(await r.pipeline.steerQueued(first)).toBe('rejected');
    expect(linedTexts()).toEqual(['first', 'second']);

    r.state.running = true;
    r.state.compacting = false;
    expect(await r.pipeline.steerQueued(first)).toBe('ok');
    expect(linedTexts()).toEqual(['second']);
  });

  it('keeps a server-queued message in the queue until compaction ends', async () => {
    const r = rig();
    r.state.compacting = true;
    promptStore().setQueue(SID, [queued('q1'), queued('q2')]);

    expect(await r.pipeline.steerQueued('q1')).toBe('rejected');
    expect((promptStore().queueBySession[SID] ?? []).map((input) => input.promptId)).toEqual(['q1', 'q2']);

    r.state.compacting = false;
    expect(await r.pipeline.steerQueued('q1')).toBe('ok');
    expect((promptStore().queueBySession[SID] ?? []).map((input) => input.promptId)).toEqual(['q2']);
  });
});

describe('messages queued on the server', () => {
  const listed = (): string[] => (promptStore().queueBySession[SID] ?? []).map((entry) => entry.promptId);

  it('shows a steered message with its content, skills and composer content until the transcript has it', async () => {
    const snapshot = { version: 1 };
    const { api, pipeline } = rig();
    promptStore().setQueue(SID, [
      queued('q1', { skills: [{ name: 'review' }], clientMetadata: { kimi_code_composer: snapshot } }),
      queued('q2'),
    ]);

    expect(await pipeline.steerQueued('q1')).toBe('ok');
    expect(await pipeline.steerQueued('q2')).toBe('ok');

    expect(api.steerPrompts.mock.calls).toEqual([[SID, ['q1']], [SID, ['q2']]]);
    expect(listed()).toEqual([]);
    expect(bubbles()[0]).toMatchObject({
      content: [{ type: 'text', text: 'q1' }],
      metadata: { 'kimiWeb.promptId': 'q1', 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'accepted', 'kimiWeb.composerSnapshot': snapshot },
    });
    expect(bubbles()[1]?.metadata).not.toHaveProperty('kimiWeb.composerSnapshot');
  });

  it.each([
    { name: 'refuses it', answer: { steered: false, promptIds: ['q1'] } },
    { name: 'steers another one', answer: { steered: true, promptIds: ['q2'] } },
  ])('keeps a message in the queue when the server $name', async ({ answer }) => {
    const { pipeline } = rig({ api: { steerPrompts: vi.fn(async () => answer) } });
    promptStore().setQueue(SID, [queued('q1')]);

    expect(await pipeline.steerQueued('q1')).toBe('rejected');
    expect(await pipeline.steerQueued('unknown')).toBe('rejected');

    expect(listed()).toEqual(['q1']);
    expect(bubbles()).toEqual([]);
  });

  it.each([
    { name: 'steer', operation: 'steerQueued', method: 'steerPrompts', run: (r: Rig) => r.pipeline.steerQueued('q1'), failed: 'rejected' },
    { name: 'withdraw', operation: 'unqueue', method: 'abortQueuedPrompt', run: (r: Rig) => r.pipeline.unqueue('q1'), failed: false },
    { name: 'move', operation: 'reorderQueue', method: 'moveQueuedPrompt', run: (r: Rig) => r.pipeline.reorderQueue('q1', undefined), failed: undefined },
  ])('stays silent when a message to $name has already left the queue and reports any other failure', async ({ operation, method, run, failed }) => {
    for (const [error, expected] of [[apiError(NOT_FOUND), []], [apiError(50001), [operation]], [new Error('offline'), [operation]]] as const) {
      pushFailure.mockClear();
      const r = rig({ api: { [method]: vi.fn(async () => { throw error; }) } });
      promptStore().setQueue(SID, [queued('q1'), queued('q2')]);
      expect(await run(r)).toBe(failed);
      expect(reported()).toEqual(expected);
      expect(bubbles()).toEqual([]);
      resetStores();
    }
  });

  it.each([
    { name: 'the message has already left the queue', error: apiError(NOT_FOUND) },
    { name: 'the server is unreachable', error: new Error('offline') },
  ])('keeps the shown order of queued messages when a move fails because $name', async ({ error }) => {
    const { pipeline } = rig({ api: { moveQueuedPrompt: vi.fn(async () => { throw error; }) } });
    promptStore().setQueue(SID, [queued('q1'), queued('q2')]);

    await pipeline.reorderQueue('q1', undefined);

    expect(listed()).toEqual(['q1', 'q2']);
  });

  it('removes a withdrawn message and its bubble, and keeps both when the server did not withdraw it', async () => {
    const { api, pipeline, prompt } = rig({ api: { submitPrompt: vi.fn(acceptAs('queue')) } });
    await pipeline.sendPrompt(prompt('one'));
    await pipeline.sendPrompt(prompt('two'));
    const [one, two] = sent(api).map((input) => input.promptId!);
    promptStore().setQueue(SID, [queued(one!), queued(two!)]);

    api.abortQueuedPrompt.mockResolvedValueOnce({ aborted: false });
    expect(await pipeline.unqueue(one!)).toBe(false);
    expect(listed()).toEqual([one, two]);
    expect(bubbles()).toHaveLength(2);

    expect(await pipeline.unqueue(one!)).toBe(true);
    expect(listed()).toEqual([two]);
    expect(bubbles().map((message) => message.metadata?.['kimiWeb.promptId'])).toEqual([two]);
  });

  it('does not ask the server for a move that changes nothing', async () => {
    const { api, pipeline } = rig();
    promptStore().setQueue(SID, [queued('q1'), queued('q2')]);

    await pipeline.reorderQueue('q1', 'q1');
    await pipeline.reorderQueue('unknown', 'q1');
    expect(api.moveQueuedPrompt).not.toHaveBeenCalled();
    await pipeline.reorderQueue('q2', 'q1');
    expect(api.moveQueuedPrompt).toHaveBeenCalledExactlyOnceWith(SID, 'main', 'q2', 'q1');
    expect(listed()).toEqual(['q2', 'q1']);
  });
});

describe('moving several queued messages', () => {
  const listed = (): string[] => (promptStore().queueBySession[SID] ?? []).map((entry) => entry.promptId);
  const twoMoves = async () => {
    const answers = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    let call = 0;
    const r = rig({ api: { moveQueuedPrompt: vi.fn(() => answers[call++]!.promise) } });
    promptStore().setQueue(SID, [queued('q1'), queued('q2'), queued('q3')]);
    const moves = [r.pipeline.reorderQueue('q3', 'q1'), r.pipeline.reorderQueue('q2', 'q3')];
    await settle();
    expect(listed()).toEqual(['q2', 'q3', 'q1']);
    expect(r.api.moveQueuedPrompt).toHaveBeenCalledTimes(1);
    return { ...r, answers, moves };
  };

  it('keeps showing the order the user made while the moves are sent one after another', async () => {
    const { api, answers, moves } = await twoMoves();

    answers[0]!.resolve(undefined);
    await moves[0];
    await settle();
    expect(api.moveQueuedPrompt).toHaveBeenCalledTimes(2);
    expect(listed()).toEqual(['q2', 'q3', 'q1']);
    answers[1]!.resolve(undefined);
    await moves[1];
    expect(listed()).toEqual(['q2', 'q3', 'q1']);
  });

  it('falls back to the order the server confirmed when the last move fails', async () => {
    const { answers, moves } = await twoMoves();

    answers[0]!.resolve(undefined);
    await moves[0];
    answers[1]!.reject(apiError(50001));
    await moves[1];

    expect(listed()).toEqual(['q3', 'q1', 'q2']);
    expect(reported()).toEqual(['reorderQueue']);
  });
});

describe('stopping and continuing', () => {
  it.each([
    { name: 'the prompt', abortable: 'p1', method: 'abortPrompt' },
    { name: 'the session', abortable: undefined, method: 'cancelSession' },
  ])('reports a failed stop of $name and leaves the work running', async ({ abortable, method }) => {
    const r = rig({ api: { [method]: vi.fn(async () => { throw apiError(50001); }) } });
    r.state.running = true;
    r.state.abortable = abortable;

    expect(await r.pipeline.abortCurrentPrompt()).toBe(false);
    expect(reported()).toEqual(['abortCurrentPrompt']);
  });

  it('stays silent when the prompt to stop has already ended', async () => {
    const { api, pipeline, state } = rig({ api: { abortPrompt: vi.fn(async () => { throw apiError(NOT_FOUND); }) } });
    state.abortable = 'p1';

    expect(await pipeline.abortCurrentPrompt()).toBe(false);
    expect(reported()).toEqual([]);
    expect(api.cancelSession).not.toHaveBeenCalled();
  });

  it('cancels a scheduled compaction and keeps it scheduled when the server could not', async () => {
    const { api, pipeline } = rig();
    expect(await pipeline.cancelScheduledCompaction()).toBe(false);
    expect(api.abortPrompt).not.toHaveBeenCalled();
    const schedule = () => promptStore().setPendingCompaction(SID, { promptId: 'c1' });
    const scheduled = () => promptStore().pendingCompactionBySession[SID] !== undefined;

    schedule();
    expect([await pipeline.cancelScheduledCompaction(), scheduled()]).toEqual([true, false]);
    expect(api.abortPrompt).toHaveBeenCalledExactlyOnceWith(SID, 'c1');
    schedule();
    api.abortPrompt.mockResolvedValueOnce({ aborted: false });
    expect([await pipeline.cancelScheduledCompaction(), scheduled()]).toEqual([false, true]);
    api.abortPrompt.mockRejectedValueOnce(apiError(50001));
    expect([await pipeline.cancelScheduledCompaction(), scheduled()]).toEqual([false, true]);
    expect(reported()).toEqual(['cancelScheduledCompaction']);
    api.abortPrompt.mockRejectedValueOnce(apiError(NOT_FOUND));
    expect([await pipeline.cancelScheduledCompaction(), scheduled()]).toEqual([false, false]);
    expect(reported()).toHaveLength(1);

    schedule();
    sessionsStore().setActiveSessionId(undefined);
    expect(await pipeline.cancelScheduledCompaction()).toBe(false);
    expect(scheduled()).toBe(true);
  });

  it('continues the session it is given and holds further messages until the turn shows up', async () => {
    const { api, pipeline } = rig();
    sessionsStore().setSessions([appSession({ id: OTHER }), appSession({ id: SID })]);

    expect(await pipeline.continueSession(OTHER)).toBe('ok');

    expect(api.continueSession).toHaveBeenCalledExactlyOnceWith(OTHER);
    expect(promptStore().isContinueTurnStarting(OTHER)).toBe(true);
    expect(await pipeline.continueSession(OTHER)).toBe('noop');
    promptStore().settleContinueTurnStart(OTHER);
  });

  it.each([
    { name: 'is already running', arrive: (r: Rig) => { r.state.running = true; } },
    { name: 'has already come and gone', arrive: (r: Rig) => { r.state.lastTurn = 't2'; } },
  ])('does not wait for a continued turn that $name when the answer arrives', async ({ arrive }) => {
    const r = rig();
    r.state.lastTurn = 't1';
    r.api.continueSession.mockImplementation(async () => {
      arrive(r);
      return {};
    });

    expect(await r.pipeline.continueSession()).toBe('ok');
    expect(promptStore().isContinueTurnStarting(SID)).toBe(false);
  });

  it.each([...BUSY, { name: 'a message is kept in this window', make: (r: Rig) => { r.enqueue('kept'); } }])(
    'does not continue when $name', async ({ make }) => {
      const r = rig();
      make(r);
      expect(await r.pipeline.continueSession()).toBe('noop');
      expect(r.api.continueSession).not.toHaveBeenCalled();
    },
  );

  it('does not continue without a session, with settings that were not saved, or after the session was closed', async () => {
    const { api, deps, pipeline } = rig();
    modeStore().planArmedBySession = { [SID]: true };
    deps.persistSessionProfile.mockResolvedValueOnce(false);
    expect(await pipeline.continueSession()).toBe('rejected');
    deps.whenSessionProfileSettled.mockResolvedValueOnce(false);
    expect(await pipeline.continueSession()).toBe('rejected');
    deps.whenSessionProfileSettled.mockImplementationOnce(async () => {
      permissionsStore().clearSession(SID);
      return true;
    });
    expect(await pipeline.continueSession()).toBe('rejected');
    sessionsStore().setActiveSessionId(undefined);
    expect(await pipeline.continueSession()).toBe('noop');

    expect(api.continueSession).not.toHaveBeenCalled();
    expect(promptStore().inFlightBySession[SID]).toBe(false);
  });

  it('reports a failed continue once', async () => {
    const { api, pipeline } = rig();
    api.continueSession.mockRejectedValueOnce(apiError(50001));
    expect(await pipeline.continueSession()).toBe('rejected');
    expect(reported()).toEqual(['continueSession']);

    pushFailure.mockClear();
    warningsStore().resetWarnings();
    api.continueSession.mockRejectedValueOnce(apiError(SESSION_OCCUPIED_CODE));
    expect(await pipeline.continueSession()).toBe('rejected');
    expect(useConfirmDialog().isConfirmOpen.value).toBe(false);
    expect(reported()).toEqual([]);
    expect(sessionAccessStore().isReadOnly(SID)).toBe(true);
    expect(warningsStore().warnings).toEqual([]);
  });

  it.each([
    { name: 'a turn runs in tower mode, even while the agent waits', tower: true, activity: 'running', sending: false, delivery: 'steer' },
    { name: 'another message is being sent in tower mode', tower: true, activity: 'idle', sending: true, delivery: 'steer' },
    { name: 'nothing runs in tower mode', tower: true, activity: 'idle', sending: false, delivery: 'queue' },
    { name: 'tower mode is off', tower: undefined, activity: 'running', sending: false, delivery: 'queue' },
  ] as const)('sends a tower command as $delivery when $name', async ({ tower, activity, sending, delivery }) => {
    const r = rig();
    if (tower !== undefined) modeStore().towerModeBySession = { [SID]: tower };
    r.activity.value = activity;
    r.state.waiting = true;
    if (sending) promptStore().setInFlight(SID, true);

    await r.pipeline.sendTowerPrompt('tower status', 'edit me');

    expect(sent(r.api)).toMatchObject([{ delivery }]);
  });

  it('does nothing with a tower command when no project is open', async () => {
    const { api, pipeline } = rig({ sessions: [] });
    sessionsStore().setActiveSessionId(undefined);
    showOnlyWorkspace(null);

    await pipeline.sendTowerPrompt('tower status');

    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });
});

describe('uploading an attachment', () => {
  it('uploads to the machine of the open project', async () => {
    const { api, pipeline } = rig();
    showOnlyWorkspace('workspace', { hostId: 'dev' });
    const file = new Blob(['x']);
    const onProgress = vi.fn();
    const { signal } = new AbortController();

    expect(await pipeline.uploadImage(file, 'shot.png', onProgress, signal)).toEqual({ fileId: 'f1', name: 'shot.png', mediaType: 'image/png' });
    expect(api.uploadFile).toHaveBeenCalledExactlyOnceWith({ file, name: 'shot.png', hostId: 'dev', onProgress, signal });
    showOnlyWorkspace(null);
    await pipeline.uploadImage(file);
    expect(api.uploadFile).toHaveBeenLastCalledWith({ file, name: undefined, hostId: undefined, onProgress: undefined, signal: undefined });
  });

  it('reports a failed upload but not one the user cancelled', async () => {
    const { api, pipeline } = rig();
    api.uploadFile.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    expect(await pipeline.uploadImage(new Blob(['x']))).toBeNull();
    expect(reported()).toEqual([]);

    for (const error of [new DOMException('too slow', 'TimeoutError'), apiError(50001)]) {
      api.uploadFile.mockRejectedValueOnce(error);
      expect(await pipeline.uploadImage(new Blob(['x']))).toBeNull();
    }
    expect(reported()).toEqual(['uploadImage', 'uploadImage']);
  });
});

describe('starting a session', () => {
  const draft = () => modeStore().draftModes;

  it('carries the modes picked for the new session over once and turns them off for the next one', async () => {
    const { deps, pipeline } = rig();
    Object.assign(draft(), { planMode: true, swarmMode: true, goalMode: true });
    modeStore().swarmModeBySession = { [OTHER]: false };

    expect(await pipeline.createDraftSession('workspace')).toBe('new');

    expect(modeStore().swarmModeBySession).toEqual({ [OTHER]: false, new: true });
    expect(modeStore().goalModeBySession).toEqual({ new: true });
    expect(modeStore().planArmedBySession).toEqual({ new: true });
    expect(modeStore().towerModeBySession).toEqual({});
    expect(deps.persistSessionProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ swarmMode: true, towerMode: undefined }), 'new');
    expect(draft()).toMatchObject({ planMode: false, swarmMode: false, towerMode: false, goalMode: false });
  });

  it('writes no settings and arms nothing for a plain session', async () => {
    const { deps, pipeline } = rig({ api: { createSession: vi.fn(async () => appSession({ id: 'new', model: '' })) } });
    await pipeline.createDraftSession('workspace');

    expect(deps.upsertSessionSorted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new', model: '' }));
    expect(deps.persistSessionProfile).not.toHaveBeenCalled();
    expect(deps.modelProvider.normalizeDraftSessionModel).not.toHaveBeenCalled();
    expect(modeStore().swarmModeBySession).toEqual({});
    expect(modeStore().goalModeBySession).toEqual({});
    expect(modeStore().thinkingBySession).toStrictEqual({});
    expect(deps.selectSession).toHaveBeenCalledExactlyOnceWith('new', { urlMode: 'replace', skipTrack: true, skipStatusRefresh: true });
  });

  it('creates the session with the picked model and keeps the picked thinking for it', async () => {
    const { api, deps, pipeline } = rig({ api: { createSession: vi.fn(async () => appSession({ id: 'new', model: '' })) } });
    modelsStore().setModels(['kimi-k3', 'picked'].map((id) => ({ id, provider: 'openai', model: id, maxContextSize: 0 })));
    modelsStore().setDefaultModel('kimi-k3');
    modelsStore().setDraftModel('picked');
    modeStore().thinking = 'high';
    modeStore().draftThinkingExplicit = true;

    await pipeline.createDraftSession('workspace');

    expect(api.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'picked' }));
    expect(deps.upsertSessionSorted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new', model: 'picked' }));
    expect(modeStore().thinkingBySession).toEqual({ new: 'high' });
    expect(deps.persistSessionProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thinking: 'high' }), 'new', true);
    expect(deps.modelProvider.normalizeDraftSessionModel).toHaveBeenCalledExactlyOnceWith('new', 'picked');
    expect(modelsStore().draftModel).toBeNull();
    expect(modeStore().draftThinkingExplicit).toBe(false);
  });

  it('keeps the model the server chose and does not write it again when it is the picked one', async () => {
    const { deps, pipeline } = rig();
    modelsStore().setModels(['kimi-k3', 'picked'].map((id) => ({ id, provider: 'openai', model: id, maxContextSize: 0 })));
    modelsStore().setDraftModel('picked');
    await pipeline.createDraftSession('workspace');
    expect(deps.upsertSessionSorted).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'kimi-k3' }));

    modelsStore().setDraftModel('kimi-k3');
    modeStore().thinking = 'high';
    modeStore().draftThinkingExplicit = true;
    await pipeline.createDraftSession('workspace');
    expect(deps.modelProvider.normalizeDraftSessionModel).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'in a worktree', worktree: sessionWorktree('running'), expected: { is_worktree: true, worktree_origin: 'product' } },
    { name: 'that fell back to the project folder', worktree: sessionWorktree('local'), expected: { is_worktree: false } },
    { name: 'in the project folder', worktree: undefined, expected: { is_worktree: false } },
  ])('records a session created $name', async ({ worktree, expected }) => {
    const { pipeline } = rig({ api: { createSession: vi.fn(async () => appSession({ id: 'new', worktree })) } });
    const track = vi.fn();
    setProductTracker({ track });

    await pipeline.createDraftSession('workspace');

    expect(track).toHaveBeenCalledExactlyOnceWith('session_created', { kind: 'new', source: 'sidebar', ...expected });
  });

  it('opens the project the server put the session in', async () => {
    const { pipeline } = rig({ api: { createSession: vi.fn(async () => appSession({ id: 'new', workspaceId: 'elsewhere' })) } });
    await pipeline.createDraftSession('workspace');

    expect(workspacesStore().storedActiveWorkspaceId).toBe('elsewhere');
  });

  it('shows the first message of a new session as sent although the session is still being prepared', async () => {
    const answer = Promise.withResolvers<never>();
    const r = rig({ api: { submitPrompt: vi.fn(() => answer.promise) } });
    r.state.unechoed = true;

    const starting = r.pipeline.startSessionAndSendPrompt('workspace', r.prompt('hello'));
    await vi.waitFor(() => expect(r.api.submitPrompt).toHaveBeenCalledOnce());

    expect(bubbles('new')).toHaveLength(1);
    expect(bubbles('new')[0]?.metadata?.['kimiWeb.queued']).toBeUndefined();
    answer.reject(apiError(50001));
    await starting;
  });

  it('keeps a worktree that finished setting up before the create answer arrived', async () => {
    const ready = sessionWorktree('ready', { path: '/wt/a' });
    const { pipeline } = rig({ api: { createSession: vi.fn(async () => {
      sessionsStore().appendSession(appSession({ id: 'new', cwd: '/wt/a', worktree: ready }));
      return appSession({ id: 'new', worktree: sessionWorktree('running') });
    }) } });

    await pipeline.createDraftSession('workspace');

    expect(sessionsStore().sessions.find((session) => session.id === 'new')).toMatchObject({ cwd: '/wt/a', worktree: ready });
  });

  it('refuses a second first message, skill or side chat while the session is being created', async () => {
    const created = Promise.withResolvers<AppSession>();
    const { api, deps, pipeline, prompt } = rig({ api: { createSession: vi.fn(() => created.promise) } });
    const first = pipeline.startSessionAndSendPrompt('workspace', prompt('hello'));

    expect(await pipeline.startSessionAndActivateSkill('workspace', 'review')).toEqual({ sessionId: null, activated: false });
    expect(await pipeline.startSessionAndOpenSideChat('workspace', 'btw')).toBeNull();
    created.resolve(appSession({ id: 'new' }));
    expect(await first).toEqual({ sessionId: 'new', promptRejected: false });

    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(deps.modelProvider.activateSkill).not.toHaveBeenCalled();
    expect(await pipeline.startSessionAndSendPrompt('gone', prompt('hello'))).toEqual({ sessionId: null, promptRejected: false });
    expect(await pipeline.startSessionAndActivateSkill('gone', 'review')).toEqual({ sessionId: null, activated: false });
  });

  it('tells a first message that was stopped from one that was refused', async () => {
    const { api, pipeline, prompt } = rig();
    api.submitPrompt.mockImplementationOnce((async (_sid: string, input: PromptSubmission) => ({ promptId: input.promptId!, userMessageId: input.promptId!, aborted: true })) as never);
    expect(await pipeline.startSessionAndSendPrompt('workspace', prompt('hello'))).toEqual({ sessionId: 'new', promptRejected: false, promptStopped: true });

    api.submitPrompt.mockRejectedValueOnce(apiError(50001));
    expect(await pipeline.startSessionAndSendPrompt('workspace', prompt('hello'))).toEqual({ sessionId: 'new', promptRejected: true });
  });

  it.each([
    { failures: 1, sends: 2, result: { sessionId: 'new', promptRejected: false } },
    { failures: 3, sends: 3, result: { sessionId: 'new', promptRejected: true, unconfirmed: true } },
  ])('resends a first message under the same ID when the network fails $failures time(s)', async ({ failures, sends, result }) => {
    vi.useFakeTimers();
    try {
      const { api, pipeline, prompt } = rig();
      for (let i = 0; i < failures; i += 1) api.submitPrompt.mockRejectedValueOnce(networkError());
      const first = beginFirstPrompt('workspace', 0, { text: 'hello' })!;
      const sending = pipeline.startSessionAndSendPrompt('workspace', prompt('hello'), first);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(await sending).toEqual(result);
      const ids = api.submitPrompt.mock.calls.map(([, input]) => input.promptId);
      expect(ids).toEqual(Array.from({ length: sends }, () => first.promptId));
      settleFirstPrompt(first, 'accepted');
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens a side chat in the project folder even when new sessions get a worktree', async () => {
    const { api, deps, pipeline, prompt } = rig();
    useNewSessionEnvironment().selectEnvironment('worktree');
    await useNewSessionEnvironment().ensureBranches('workspace');

    expect(await pipeline.startSessionAndOpenSideChat('workspace', { text: 'btw' })).toEqual({ sessionId: 'new', target: { agentId: 'btw', seq: 1 }, sent: true });
    expect(deps.sideChat.openSideChatOn).toHaveBeenCalledExactlyOnceWith('new', { text: 'btw' });
    await pipeline.startSessionAndSendPrompt('workspace', prompt('hello'));

    expect(api.createSession.mock.calls.map(([input]: unknown[]) => 'worktree' in (input as object))).toEqual([false, true]);
  });

  it('asks the side chat what the user typed even if the composer changes meanwhile', async () => {
    const { deps, pipeline } = rig();
    const question: PromptEnvelopeContent = { text: 'why', attachments: [{ kind: 'image', fileId: 'f1' }] };

    const opening = pipeline.startSessionAndOpenSideChat('workspace', question);
    question.attachments!.length = 0;
    await opening;

    expect(deps.sideChat.openSideChatOn).toHaveBeenCalledExactlyOnceWith('new', { text: 'why', attachments: [{ kind: 'image', fileId: 'f1' }] });
  });

  it('puts an unsent question into the side chat it was meant for', async () => {
    const { deps, pipeline } = rig();
    const open = async (prompt: string | PromptEnvelopeContent | undefined, result: { target: { agentId: string; seq: number } | null; sent: boolean }) => {
      deps.sideChat.openSideChatOn.mockResolvedValueOnce(result as never);
      return pipeline.startSessionAndOpenSideChat('workspace', prompt);
    };
    const target = { agentId: 'btw', seq: 1 };

    await open('sent', { target, sent: true });
    await open('no chat', { target: null, sent: false });
    await open({ text: 'rich' }, { target, sent: false });
    await open('', { target, sent: false });
    expect([...sideChatDrafts]).toEqual([]);
    expect(await open('unsent', { target, sent: false })).toEqual({ sessionId: 'new', target, sent: false });
    expect([...sideChatDrafts]).toEqual([['btw', 'unsent']]);
  });

  it('reports a side chat that could not be opened and still returns the session it created', async () => {
    const { api, deps, pipeline } = rig();
    deps.sideChat.openSideChatOn.mockRejectedValueOnce(apiError(50001));
    expect(await pipeline.startSessionAndOpenSideChat('workspace')).toEqual({ sessionId: 'new', target: null, sent: false });
    api.createSession.mockRejectedValueOnce(apiError(50001));
    expect(await pipeline.startSessionAndOpenSideChat('workspace')).toBeNull();
    expect(reported()).toEqual(['startSessionAndOpenSideChat', 'startSessionAndOpenSideChat']);

    deps.modelProvider.activateSkill.mockRejectedValueOnce(apiError(50001));
    expect(await pipeline.startSessionAndActivateSkill('workspace', 'review')).toEqual({ sessionId: 'new', activated: false });
  });
});

describe('waiting for a worktree', () => {
  const open = (session: Partial<AppSession>) => rig({ sessions: [appSession({ id: OTHER }), appSession({ id: SID, ...session })] });

  it('lines up a skill picked while the queue is held, with its path, arguments and attachments', async () => {
    const { api, deps, pipeline, state } = rig();
    state.held = true;
    const attachments = [{ kind: 'image' as const, fileId: 'f1' }];
    expect(await pipeline.activateSkill('review', 'src', attachments, undefined, { skillPath: '/skills/review' })).toBe(true);
    expect(await pipeline.activateSkill('plain')).toBe(true);

    expect(lined()).toMatchObject([
      { text: '/review src', attachments, skills: [{ name: 'review', path: '/skills/review', args: 'src' }] },
      { text: '/plain', attachments: [], skills: [{ name: 'plain' }] },
    ]);
    expect(lined()[1]?.skills[0]).toStrictEqual({ name: 'plain' });
    expect(deps.modelProvider.activateSkill).not.toHaveBeenCalled();
    state.held = false;
    expect(await pipeline.activateSkill('review')).toBe(true);
    expect(deps.modelProvider.activateSkill).toHaveBeenCalledTimes(1);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('leaves a skill picked without a session to the model provider', async () => {
    const { deps, pipeline } = rig();
    sessionsStore().setActiveSessionId(undefined);
    await pipeline.activateSkill('review');

    expect(deps.modelProvider.activateSkill).toHaveBeenCalledExactlyOnceWith('review', undefined, undefined, undefined, undefined);
  });

  it('gives up a skill whose session disappeared while its worktree was set up', async () => {
    const { deps, pipeline } = open({ worktree: sessionWorktree('running') });
    const activation = pipeline.activateSkill('review');
    sessionsStore().setSessions([appSession({ id: OTHER })]);
    pipeline.syncWorktreeHold(SID);

    expect(await activation).toBe(false);
    expect(deps.modelProvider.activateSkill).not.toHaveBeenCalled();
  });

  it('refuses to steer into a session whose worktree is gone', async () => {
    const { api, pipeline, prompt } = open({ worktree: sessionWorktree('ready', { missing: true }) });

    expect(await pipeline.steerPrompt(prompt('hello'))).toBe('rejected');
    expect(lined()).toEqual([]);
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('shows a held first message with its composer content, replacing the bubble it was sent with', async () => {
    const snapshot = { version: 1 };
    const { pipeline } = open({ worktree: { ...sessionWorktree('running'), heldPrompt: heldPromptFixture({ metadata: { kimi_code_composer: snapshot } }) } });
    const held = () => promptStore().heldFirstPromptBySession[SID];
    const bubble = (id: string, promptId?: string) => ({ id, sessionId: SID, role: 'user' as const, content: [], createdAt: AT, ...(promptId === undefined ? {} : { metadata: { 'kimiWeb.promptId': promptId } }) });
    promptStore().setOptimisticMessages(SID, [bubble('plain'), bubble('unrelated', 'p9')]);

    pipeline.syncWorktreeHold(SID);
    expect(held()?.metadata).toMatchObject({ 'kimiWeb.promptId': 'held-1', 'kimiWeb.composerSnapshot': snapshot });
    expect(bubbles().map((message) => message.id)).toEqual(['plain', 'unrelated']);

    const shown = held();
    pipeline.syncWorktreeHold(SID);
    expect(held()).toBe(shown);

    promptStore().releaseHeldFirstPrompt(SID);
    promptStore().addOptimisticMessage(SID, bubble('sent', 'held-1'));
    pipeline.syncWorktreeHold(SID);
    expect(held()?.id).toBe('sent');
    expect(bubbles().map((message) => message.id)).toEqual(['plain', 'unrelated']);
  });

  it('puts a held message that failed back once, next to the messages already waiting, and says why', async () => {
    const heldPrompt = heldPromptFixture({ failure: { code: 50001, msg: 'checkout failed' } });
    const { enqueue, pipeline } = open({ worktree: { ...sessionWorktree('failed'), heldPrompt } });
    enqueue('waiting');

    pipeline.syncWorktreeHold(SID);
    pipeline.syncWorktreeHold(SID);

    expect(lined().map((entry) => [entry.id === 'held-1', entry.text])).toEqual([[true, 'hello'], [false, 'waiting']]);
    expect(pushFailure.mock.calls.map(([operation, error]) => [operation, (error as Error).message])).toEqual([['sendPrompt', 'checkout failed']]);
  });

  it('does not line a failed held message up again when it is still waiting from before', async () => {
    const heldPrompt = heldPromptFixture({ failure: { code: 50001, msg: 'checkout failed' } });
    const { pipeline, prompt } = open({ worktree: { ...sessionWorktree('failed'), heldPrompt } });
    promptStore().restoreQueueEntry(SID, { ...prompt('hello'), id: 'held-1', enqueuedAt: 0 });

    pipeline.syncWorktreeHold(SID);

    expect(lined().map((entry) => entry.id)).toEqual(['held-1']);
    expect(reported()).toEqual(['sendPrompt']);
  });

  it('sends a restored skill message again with exactly the parts the skill had', async () => {
    const restored = (skill: { name: string; path?: string; args?: string } | undefined, kind: 'skill' | 'prompt') => {
      const heldPrompt = heldPromptFixture({ kind, skill, skills: [{ name: 'bundled' }], failure: { code: 50001, msg: 'boom' } });
      open({ worktree: { ...sessionWorktree('ready'), heldPrompt } }).pipeline.syncWorktreeHold(SID);
      const [entry] = lined();
      resetStores();
      return [entry?.text, entry?.skills];
    };

    expect(restored({ name: 'review' }, 'skill')).toStrictEqual(['/review', [{ name: 'review' }]]);
    expect(restored({ name: 'review', args: 'src' }, 'prompt')).toStrictEqual(['hello', [{ name: 'bundled' }]]);
    expect(restored(undefined, 'skill')).toStrictEqual(['hello', [{ name: 'bundled' }]]);
  });

  it.each([
    { name: 'failed', now: 'failed', later: false, answer: 'running' },
    { name: 'finished', now: 'ready', later: false, answer: 'failed' },
    { name: 'been started again', now: 'running', later: true, answer: 'failed' },
  ] as const)('ignores a late answer to a worktree action once the setup has $name', async ({ now, later, answer }) => {
    const run = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:01:00.000Z' };
    const newer = { ...run, startedAt: '2026-11-18T00:02:00.000Z' };
    const reply = Promise.withResolvers<AppSession>();
    const { api, pipeline } = open({ worktree: sessionWorktree('running', { path: '/wt/a' }, run) });
    api.sessionWorktreeAction.mockReturnValueOnce(reply.promise);

    const action = pipeline.runSessionWorktreeAction(SID, 'cancel');
    const live = sessionWorktree(now, { path: '/wt/a' }, later ? newer : run);
    sessionsStore().updateSession(SID, (current) => ({ ...current, worktree: live }));
    reply.resolve(appSession({ id: SID, worktree: sessionWorktree(answer, { path: '/wt/a' }, run) }));

    expect(await action).toBe(true);
    expect(sessionsStore().sessions.find((session) => session.id === SID)?.worktree).toEqual(live);
  });

  it('takes the answer of an action on a session that had no worktree and ignores one for a deleted session', async () => {
    const { api, pipeline } = open({});
    const answer = appSession({ id: SID, cwd: '/wt/a', worktree: sessionWorktree('ready', { path: '/wt/a' }) });
    api.sessionWorktreeAction.mockResolvedValue(answer);

    expect(await pipeline.runSessionWorktreeAction(SID, 'recreate')).toBe(true);
    expect(sessionsStore().sessions.find((session) => session.id === SID)).toMatchObject({ cwd: '/wt/a', worktree: answer.worktree });

    sessionsStore().setSessions([appSession({ id: OTHER })]);
    expect(await pipeline.runSessionWorktreeAction(SID, 'recreate')).toBe(true);
    expect(sessionsStore().sessions.map((session) => session.id)).toEqual([OTHER]);
  });

  it('checks the branches again only when the server refused the worktree itself', async () => {
    const { api, pipeline } = rig();
    useNewSessionEnvironment().selectEnvironment('worktree');
    await useNewSessionEnvironment().ensureBranches('workspace');
    api.getWorkspaceGitBranches.mockClear();
    const start = async (error: Error, local = false) => {
      api.createSession.mockRejectedValueOnce(error);
      await expect(pipeline.createDraftSession('workspace', { local })).rejects.toBe(error);
    };

    await start(apiError(50001));
    await start(new Error('offline'));
    await start(apiError(40001), true);
    expect(api.getWorkspaceGitBranches).not.toHaveBeenCalled();
    await start(apiError(40001));
    expect(api.getWorkspaceGitBranches).toHaveBeenCalledTimes(1);
  });
});


describe('unread clearing when the user speaks in this window', () => {
  function markBoth(): void {
    sessionViewsStore().markUnread(SID);
    sessionViewsStore().markManualUnread(SID);
  }

  it.each(['turn', 'queue', 'steer'] as const)('clears automatic and manual unread once submitPromptInternal is accepted as %s', async (kind) => {
    const { pipeline, prompt, api } = rig();
    api.submitPrompt.mockImplementationOnce(acceptAs(kind));
    markBoth();

    const outcome = await pipeline.submitPromptInternal(SID, prompt('hello'), {
      delivery: kind === 'steer' ? 'steer' : 'queue',
    });

    expect(outcome).toBe(kind === 'queue' ? 'queued' : 'ok');
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
  });

  it('clears unread on sendPrompt, including while the queue is held', async () => {
    const { pipeline, prompt, state } = rig();
    state.held = true;
    markBoth();

    expect(await pipeline.sendPrompt(prompt('queued while held'))).toBe('queued');

    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    expect(linedTexts()).toEqual(['queued while held']);
  });

  it('clears unread on local enqueue and on steerPrompt routed into a held queue', async () => {
    const { pipeline, prompt, state } = rig();
    markBoth();
    pipeline.enqueue(prompt('first'));
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();

    state.held = true;
    markBoth();
    expect(await pipeline.steerPrompt(prompt('steer held'))).toBe('queued');
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
  });

  it('clears unread when activateSkill succeeds or is queued while held, and keeps it when activation fails', async () => {
    const { pipeline, deps, state } = rig();
    markBoth();
    expect(await pipeline.activateSkill('review')).toBe(true);
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();

    state.held = true;
    markBoth();
    expect(await pipeline.activateSkill('review', 'src')).toBe(true);
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    expect(linedTexts()).toEqual(['/review src']);

    state.held = false;
    deps.modelProvider.activateSkill.mockResolvedValueOnce(false);
    markBoth();
    expect(await pipeline.activateSkill('review')).toBe(false);
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });

  it('clears unread when continueSession succeeds and keeps it when rejected', async () => {
    const ok = rig();
    markBoth();
    expect(await ok.pipeline.continueSession()).toBe('ok');
    expect(sessionViewsStore().unreadBySession[SID]).toBeUndefined();
    resetStores();

    const rejected = rig();
    rejected.api.continueSession.mockRejectedValueOnce(apiError(50001));
    markBoth();
    expect(await rejected.pipeline.continueSession()).toBe('rejected');
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });

  it('keeps unread when a submission is rejected, aborted, or withdrawn before reaching the server', async () => {
    const rejected = rig();
    rejected.api.submitPrompt.mockRejectedValueOnce(apiError(50001));
    markBoth();
    expect(await rejected.pipeline.sendPrompt(rejected.prompt('nope'))).toBe('rejected');
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
    resetStores();

    const aborted = rig();
    aborted.api.submitPrompt.mockImplementationOnce(async (_sid: string, input: PromptSubmission) => ({
      promptId: input.promptId!,
      userMessageId: input.promptId!,
      aborted: true,
    }));
    markBoth();
    expect(await aborted.pipeline.sendPrompt(aborted.prompt('stop'))).toBe('stopped');
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
    resetStores();

    const withdrawn = rig();
    const gate = Promise.withResolvers<boolean>();
    withdrawn.deps.whenSessionProfileSettled.mockImplementationOnce(() => gate.promise);
    markBoth();
    const sending = withdrawn.pipeline.submitPromptInternal(SID, withdrawn.prompt('withdraw'));
    const pendingId = (promptStore().optimisticMessagesBySession[SID] ?? [])[0]?.metadata?.['kimiWeb.promptId'] as string;
    withdrawn.state.abortable = pendingId;
    await withdrawn.pipeline.abortCurrentPrompt();
    gate.resolve(true);
    expect(await sending).toBe('ok');
    expect(withdrawn.api.submitPrompt).not.toHaveBeenCalled();
    expect(sessionViewsStore().unreadBySession[SID]).toBe(true);
  });
});
