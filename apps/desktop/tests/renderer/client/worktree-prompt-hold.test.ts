import { computed, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError } from '../../../src/renderer/core/api';
import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import { browserReferenceNode, composerSchema, createComposerSnapshot, docToText } from '../../../src/renderer/editor/model';
import type { AppSession, AppSessionWorktree, AppWorktreeHeldPrompt } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { buildPromptContent, buildPromptMetadata } from '../../../src/renderer/client/lib/browserReferenceSubmission';
import { createWorkspaceRig, type WorkspaceRig } from '../../../src/renderer/client/testing/workspaceRig';
import {
  appSession,
  appWorkspace,
  heldPromptFixture,
  sessionWorktree as worktree,
  workspaceGitBranches,
} from '../../../src/renderer/client/testing/worktreeFixtures';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { useNewSessionEnvironment } from '../../../src/renderer/client/composables/useNewSessionEnvironment';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';

const SID = 'session-1';

function session(overrides: Partial<AppSession> = {}): AppSession {
  return appSession({ id: SID, title: SID, ...overrides });
}

function setWorktree(next: AppSessionWorktree | undefined, cwd = '/workspace'): void {
  sessionsStore().updateSession(SID, (current) => ({ ...current, cwd, worktree: next }));
}

function resetStores(): void {
  const store = workspacesStore();
  store.workspaces = [];
  store.storedActiveWorkspaceId = null;
  store.hiddenWorkspaceIds = [];
  store.sessionsHasMoreByWorkspace = {};
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  modeStore().resetMode();
  const prompt = promptStore();
  prompt.queuedBySession = {};
  prompt.inFlightBySession = {};
  prompt.optimisticMessagesBySession = {};
  prompt.heldFirstPromptBySession = {};
  prompt.forgetPromptState(SID);
  prompt.setDraftEntry('newChat');
  useNewSessionEnvironment().reset();
  warningsStore().resetWarnings();
}

function sentTexts(submitPrompt: ReturnType<typeof vi.fn>): string[] {
  return submitPrompt.mock.calls.map((call) => {
    const content = (call[1] as { content: Array<{ type: string; text?: string }> }).content;
    return content.find((part) => part.type === 'text')?.text ?? '';
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function start(ws: WorkspaceRig, text = 'hello') {
  return ws.startSessionAndSendPrompt('workspace', ws.createPromptEnvelope({ text }));
}

function send(ws: WorkspaceRig, text: string) {
  return ws.sendPrompt(ws.createPromptEnvelope({ text }));
}

function openExisting(next: AppSessionWorktree): void {
  sessionsStore().setSessions([session({ cwd: '/wt/a', worktree: next })]);
  sessionsStore().setActiveSessionId(SID);
}

async function moveTo(ws: WorkspaceRig, next: AppSessionWorktree): Promise<void> {
  setWorktree(next, next.path);
  ws.syncWorktreeHold(SID);
  await flush();
}

function becomeReady(ws: WorkspaceRig): Promise<void> {
  return moveTo(ws, worktree('ready', { path: '/wt/a' }));
}

function heldPrompt(): AppWorktreeHeldPrompt | undefined {
  return sessionsStore().sessions.find((candidate) => candidate.id === SID)?.worktree?.heldPrompt;
}

function failHeldPrompt(ws: WorkspaceRig): void {
  const current = sessionsStore().sessions.find((candidate) => candidate.id === SID)!.worktree!;
  setWorktree(
    { ...worktree('ready', { path: '/wt/a' }), heldPrompt: { ...current.heldPrompt!, failure: { code: 50001, msg: 'boom' } } },
    '/wt/a',
  );
  ws.syncWorktreeHold(SID);
}

const HOLDING = new Set(['running', 'failed', 'stopped']);

async function createRig(options: { worktree?: boolean } = {}) {
  const created = session(options.worktree === false ? {} : { worktree: worktree('running') });
  const api = {
    createSession: vi.fn(async () => created),
    getSession: vi.fn(async () => created),
    getGitStatus: vi.fn().mockRejectedValue(new Error('not needed')),
    getSessionWarnings: vi.fn(async () => []),
    getWorkspaceGitBranches: vi.fn(async () => workspaceGitBranches()),
    updateSession: vi.fn(async () => ({})),
    submitPrompt: vi.fn(
      async (sid: string, input: { promptId?: string; content: AppWorktreeHeldPrompt['content']; metadata?: Record<string, unknown> }) => {
        const current = sessionsStore().sessions.find((candidate) => candidate.id === sid)?.worktree;
        if (current !== undefined && HOLDING.has(current.setup.status)) {
          sessionsStore().updateSession(sid, (existing) => ({
            ...existing,
            worktree: {
              ...current,
              heldPrompt: heldPromptFixture({
                promptId: input.promptId!,
                content: input.content,
                ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
              }),
            },
          }));
        }
        return { promptId: input.promptId!, userMessageId: input.promptId! };
      },
    ),
    cancelSession: vi.fn(async () => ({ cancelled: true })),
    sessionWorktreeAction: vi.fn(async (): Promise<AppSession> => session({ worktree: worktree('stopped') })),
  };
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key) => key });

  sessionShellStore().sessionLoading = false;
  const modelProvider = {
    skillsBySession: ref({}),
    loadSkillsForSession: vi.fn(),
    draftModel: ref<string | null>('kimi-k3'),
    resolveThinkingForPrompt: vi.fn(() => undefined),
    activateSkill: vi.fn(async () => true),
    setSessionModel: vi.fn(async () => true),
  };
  let optimisticSeq = 0;
  const deps = {
    sideChat: {},
    modelProvider,
    activity: computed(() => 'idle' as const),
    updateSession: vi.fn(),
    upsertSessionSorted: (next: AppSession) => sessionsStore().upsertSessionSorted(next),
    appendSession: (next: AppSession) => sessionsStore().appendSession(next),
    unpinSessions: vi.fn(),
    setActiveSessionId: (id: string | undefined) => sessionsStore().setActiveSessionId(id),
    nextOptimisticMsgId: () => `optimistic-${(optimisticSeq += 1)}`,
    mainUndoTarget: vi.fn(() => null),
    hasLoadedMessages: vi.fn(() => false),
    persistSessionProfile: vi.fn(async () => true),
    whenSessionProfileSettled: vi.fn(async () => true),
    markSessionStatusSettled: vi.fn(),
  };

  const store = workspacesStore();
  store.workspaces = [appWorkspace('workspace')];
  store.storedActiveWorkspaceId = 'workspace';

  if (options.worktree !== false) {
    useNewSessionEnvironment().selectEnvironment('worktree');
    await useNewSessionEnvironment().ensureBranches('workspace');
  }

  return { api, modelProvider, ws: createWorkspaceRig(deps as never) };
}

describe('worktree first-prompt hold', () => {
  beforeEach(() => {
    resetStores();
    modelsStore().setModels([{ id: 'kimi-k3', provider: 'managed:kimi-code', model: 'kimi-k3', maxContextSize: 0 }]);
    modelsStore().setDraftModel(null);
    modelsStore().setDefaultModel(null);
    permissionsStore().$reset();
    permissionsStore().pickInDraft('auto');
  });

  afterEach(() => {
    resetStores();
    resetClientApi();
    resetKimiClientDeps();
  });

  it('creates the session with the worktree request and hands the first prompt to the server to hold', async () => {
    const { api, ws } = await createRig();

    const started = await start(ws);
    ws.syncWorktreeHold(SID);

    expect(started).toEqual({ sessionId: SID, promptRejected: false });
    expect(api.createSession.mock.calls[0]![0]).toMatchObject({
      workspaceId: 'workspace',
      cwd: '/workspace',
      worktree: { sourceBranch: 'main' },
    });
    expect(sentTexts(api.submitPrompt)).toEqual(['hello']);
    const shown = promptStore().heldFirstPromptBySession[SID];
    expect(shown?.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(shown?.metadata?.['kimiWeb.promptId']).toBe(heldPrompt()?.promptId);
    expect(promptStore().optimisticMessagesBySession[SID]).toBeUndefined();
    expect(promptStore().isStartingFirstPrompt).toBe(false);
  });

  it('keeps the held prompt on screen until its echo once the server sends it', async () => {
    const { api, ws } = await createRig();
    await start(ws);
    ws.syncWorktreeHold(SID);
    const promptId = heldPrompt()!.promptId;

    setWorktree(worktree('ready', { path: '/wt/a' }), '/wt/a');
    ws.syncWorktreeHold(SID);
    ws.syncWorktreeHold(SID);
    await flush();

    expect(api.submitPrompt).toHaveBeenCalledTimes(1);
    expect(promptStore().heldFirstPromptBySession[SID]).toBeUndefined();
    expect(promptStore().optimisticMessagesBySession[SID]?.map((message) => message.metadata?.['kimiWeb.promptId'])).toEqual([
      promptId,
    ]);
  });

  it.each([
    {
      name: 'prompt with its attachments and skills',
      held: heldPromptFixture({
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', source: { kind: 'file', fileId: 'f-1' }, name: 'shot.png' },
          { type: 'file', fileId: 'f-2', name: 'notes.txt', mediaType: 'text/plain', size: 3 },
        ],
        skills: [{ name: 'review', args: 'now' }],
        failure: { code: 50001, msg: 'boom' },
      }),
      queued: {
        id: 'held-1',
        text: 'look',
        attachments: [
          { kind: 'image', fileId: 'f-1', name: 'shot.png' },
          { kind: 'file', fileId: 'f-2', name: 'notes.txt', mediaType: 'text/plain', size: 3 },
        ],
        skills: [{ name: 'review', args: 'now' }],
      },
    },
    {
      name: 'skill activation',
      held: heldPromptFixture({
        promptId: 'held-skill',
        kind: 'skill',
        content: [{ type: 'image', source: { kind: 'file', fileId: 'f-1' } }],
        skill: { name: 'review', path: '/workspace/.kimi-code/skills/review/SKILL.md', args: 'now' },
        failure: { code: 40401, msg: 'missing' },
      }),
      queued: {
        id: 'held-skill',
        text: '/review now',
        attachments: [{ kind: 'image', fileId: 'f-1' }],
        skills: [{ name: 'review', path: '/workspace/.kimi-code/skills/review/SKILL.md', args: 'now' }],
      },
    },
  ])('puts a failed held $name back in the queue after the client reloads', async ({ held, queued }) => {
    const { ws } = await createRig({ worktree: false });
    openExisting({ ...worktree('ready', { path: '/wt/a' }), heldPrompt: held });

    ws.syncWorktreeHold(SID);

    expect(promptStore().queuedBySession[SID]).toEqual([expect.objectContaining(queued)]);
    expect(warningsStore().warnings).toHaveLength(1);
  });

  it('restores a failed held prompt with a browser screenshot so that it sends the same content again', async () => {
    const capture: BrowserCapture = {
      version: 1, id: 'capture', ordinal: 1, label: 'Button: Save', capturedAt: '2026-11-18T00:00:00.000Z',
      page: { url: 'https://example.test', title: 'Example' },
      target: { kind: 'element', tagName: 'button', text: 'Save', bounds: { x: 10, y: 10, width: 50, height: 30 } },
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 2 },
      screenshot: { attachmentId: 'shot', crop: { x: 10, y: 10, width: 50, height: 30 }, pixelWidth: 100, pixelHeight: 60 },
    };
    const doc = composerSchema.node('doc', null, [
      composerSchema.node('paragraph', null, [composerSchema.text('rename '), browserReferenceNode({ refId: 'ref-a', label: capture.label })]),
    ]);
    const snapshot = createComposerSnapshot(
      doc,
      [{ attId: 'shot', key: 'blob:shot', kind: 'image', name: 'shot.png', purpose: 'browser-screenshot', fileId: 'f-shot', uploading: false, refCount: 0 }],
      ['shot'],
      { references: [{ id: 'ref-a', captureId: capture.id, comment: 'Use Store' }], captures: [capture] },
    );
    const sent = { text: docToText(doc), snapshot, attachments: [{ clientId: 'shot', kind: 'image' as const, fileId: 'f-shot', name: 'shot.png' }] };
    const content = buildPromptContent(sent);
    const { ws } = await createRig({ worktree: false });
    openExisting({
      ...worktree('ready', { path: '/wt/a' }),
      heldPrompt: heldPromptFixture({ content, metadata: buildPromptMetadata(sent), failure: { code: 50001, msg: 'boom' } }),
    });

    ws.syncWorktreeHold(SID);

    const restored = promptStore().queuedBySession[SID]![0]!;
    expect(restored.attachments).toMatchObject([{ clientId: 'shot', fileId: 'f-shot' }]);
    expect(buildPromptContent(restored)).toEqual(content);
  });

  it('drops a held prompt that is withdrawn while setup runs and flushes the queue once setup ends', async () => {
    const { api, ws } = await createRig();
    await start(ws, 'first');
    ws.syncWorktreeHold(SID);
    await send(ws, 'second');

    setWorktree(worktree('running'));
    ws.syncWorktreeHold(SID);

    expect(promptStore().heldFirstPromptBySession[SID]).toBeUndefined();
    expect(promptStore().optimisticMessagesBySession[SID]).toBeUndefined();

    await becomeReady(ws);
    expect(sentTexts(api.submitPrompt)).toEqual(['first', 'second']);
  });

  it('restores failed held prompts of different sessions that share a prompt id', async () => {
    const { ws } = await createRig({ worktree: false });
    const failed = (): AppSessionWorktree => ({
      ...worktree('ready', { path: '/wt/a' }),
      heldPrompt: heldPromptFixture({ promptId: 'shared', failure: { code: 50001, msg: 'boom' } }),
    });
    sessionsStore().setSessions([
      session({ cwd: '/wt/a', worktree: failed() }),
      session({ id: 'other', title: 'other', cwd: '/wt/a', worktree: failed() }),
    ]);

    ws.syncWorktreeHold(SID);
    ws.syncWorktreeHold('other');

    expect(promptStore().queuedBySession[SID]?.map((entry) => entry.id)).toEqual(['shared']);
    expect(promptStore().queuedBySession['other']?.map((entry) => entry.id)).toEqual(['shared']);
    expect(warningsStore().warnings).toHaveLength(2);
  });

  it('shows a prompt the server holds after the client reloads', async () => {
    const { ws } = await createRig({ worktree: false });
    openExisting({
      ...worktree('running'),
      heldPrompt: heldPromptFixture({ kind: 'skill', content: [{ type: 'text', text: 'evidence' }], skill: { name: 'review', args: 'now' } }),
    });

    ws.syncWorktreeHold(SID);

    const shown = promptStore().heldFirstPromptBySession[SID];
    expect(shown?.content).toEqual([
      { type: 'text', text: '/review now' },
      { type: 'text', text: 'evidence' },
    ]);
    expect(shown?.metadata).toMatchObject({
      'kimiWeb.promptId': 'held-1',
      origin: { kind: 'skill_activation', skillName: 'review', skillArgs: 'now' },
    });
    expect(ws.wouldEnqueuePrompt(SID)).toBe(true);
  });

  it('queues later messages behind the held prompt and flushes them in order', async () => {
    const { api, ws } = await createRig();
    await start(ws, 'first');
    ws.syncWorktreeHold(SID);

    expect(ws.wouldEnqueuePrompt(SID)).toBe(true);
    expect(ws.wouldSteerPrompt(SID)).toBe(false);
    expect(await send(ws, 'second')).toBe('queued');
    expect(await send(ws, 'third')).toBe('queued');
    ws.flushQueueHead(SID);
    ws.resumeQueueIfIdle(SID);
    await flush();
    expect(sentTexts(api.submitPrompt)).toEqual(['first']);
    expect(promptStore().queuedBySession[SID]?.map((entry) => entry.text)).toEqual(['second', 'third']);

    await becomeReady(ws);
    expect(sentTexts(api.submitPrompt)).toEqual(['first', 'second', 'third']);
    expect(promptStore().queuedBySession[SID]).toEqual([]);
  });

  it('refuses a direct submit while the worktree is not ready', async () => {
    const { api, ws } = await createRig();
    await start(ws, 'first');

    ws.syncWorktreeHold(SID);

    expect(await ws.submitPromptInternal(SID, ws.createPromptEnvelope({ text: 'sneaky' }))).toBe('rejected');
    expect(sentTexts(api.submitPrompt)).toEqual(['first']);
    expect(promptStore().optimisticMessagesBySession[SID]).toBeUndefined();
  });

  it('queues into an existing session whose worktree is being recreated, then flushes', async () => {
    const { api, ws } = await createRig({ worktree: false });
    openExisting(worktree('running', { path: '/wt/a', missing: true }));

    expect(await send(ws, 'later')).toBe('queued');
    expect(api.submitPrompt).not.toHaveBeenCalled();

    await becomeReady(ws);
    expect(sentTexts(api.submitPrompt)).toEqual(['later']);
  });

  it('sends the next question when the checkout is restored before the start reply arrives', async () => {
    const { api, ws } = await createRig({ worktree: false });
    const checkout = { path: '/wt/a', branch: 'kimi/a' };
    const run = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:01:00.000Z' };
    openExisting(worktree('ready', { ...checkout, missing: true }));
    const reply = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(reply.promise);
    const action = ws.runSessionWorktreeAction(SID, 'recreate');
    await moveTo(ws, worktree('running', checkout, run));
    await moveTo(ws, worktree('ready', checkout, { ...run, commandsRan: 2 }));
    reply.resolve(session({ cwd: checkout.path, worktree: worktree('running', { ...checkout, missing: true }, run) }));
    expect(await action).toBe(true);

    expect(await send(ws, 'Read the restored file')).toBe('ok');
    expect(sentTexts(api.submitPrompt)).toEqual(['Read the restored file']);
    expect(sessionsStore().sessions[0]?.worktree?.missing).not.toBe(true);
  });

  it('releases a queued question once when the action reply finishes a running checkout', async () => {
    const { api, ws } = await createRig({ worktree: false });
    const checkout = { path: '/wt/a', branch: 'kimi/a' };
    const run = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:01:00.000Z' };
    openExisting(worktree('ready', { ...checkout, missing: true }));
    const reply = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(reply.promise);
    const action = ws.runSessionWorktreeAction(SID, 'recreate');
    await moveTo(ws, worktree('running', checkout, run));
    expect(await send(ws, 'Check the restored file')).toBe('queued');
    expect(api.submitPrompt).not.toHaveBeenCalled();

    const ready = worktree('ready', checkout, run);
    reply.resolve(session({ cwd: checkout.path, worktree: ready }));
    await action;
    await flush();
    expect(sentTexts(api.submitPrompt)).toEqual(['Check the restored file']);
    await moveTo(ws, ready);
    expect(api.submitPrompt).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'stopped', 'local'] as const)('keeps a %s outcome when a retry acknowledges its start late', async status => {
    const { api, ws } = await createRig({ worktree: false });
    openExisting(worktree('stopped', { path: '/wt/a', missing: true }, { purpose: 'recreate' }));
    const run = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:01:00.000Z' };
    const reply = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(reply.promise);
    const action = ws.runSessionWorktreeAction(SID, 'retry');
    const latest = worktree(status, status === 'local' ? {} : { path: '/wt/a', missing: true }, run);
    await moveTo(ws, latest);
    reply.resolve(session({ cwd: '/wt/a', worktree: worktree('running', { path: '/wt/a' }, run) }));
    await action;

    expect(sessionsStore().sessions[0]?.worktree).toEqual(latest);
    expect(sessionsStore().sessions[0]?.cwd).toBe(latest.path ?? '/workspace');
  });

  it('accepts a new recreation but ignores the previous start reply after a retry', async () => {
    const { api, ws } = await createRig({ worktree: false });
    const checkout = { path: '/wt/a', missing: true };
    const first = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:01:00.000Z' };
    const next = { ...first, startedAt: '2026-11-18T00:02:00.000Z' };
    openExisting(worktree('ready', checkout, { purpose: 'recreate' }));
    const reply = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(reply.promise);
    const action = ws.runSessionWorktreeAction(SID, 'recreate');
    await moveTo(ws, worktree('failed', checkout, first));
    const retry = worktree('running', checkout, next);
    api.sessionWorktreeAction.mockResolvedValueOnce(session({ cwd: '/wt/a', worktree: retry }));
    await ws.runSessionWorktreeAction(SID, 'retry');
    expect(sessionsStore().sessions[0]?.worktree).toEqual(retry);
    reply.resolve(session({ cwd: '/wt/a', worktree: worktree('running', checkout, first) }));
    await action;
    expect(sessionsStore().sessions[0]?.worktree).toEqual(retry);
  });

  it('accepts the next recovery after a sidebar refresh and can finish it from the action reply', async () => {
    const { api, ws } = await createRig({ worktree: false });
    const checkout = { path: '/wt/a', branch: 'kimi/a' };
    const run = { purpose: 'recreate' as const, startedAt: '2026-11-18T00:03:00.000Z' };
    const removed = worktree('ready', { ...checkout, missing: true }, { purpose: 'recreate' });
    openExisting(removed);
    const start = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(start.promise);
    const action = ws.runSessionWorktreeAction(SID, 'recreate');
    openExisting(structuredClone(removed));
    const running = worktree('running', checkout, run);
    start.resolve(session({ cwd: checkout.path, worktree: running }));
    await action;
    expect(await send(ws, 'After checkout')).toBe('queued');

    const stop = Promise.withResolvers<AppSession>();
    api.sessionWorktreeAction.mockReturnValueOnce(stop.promise);
    const cancel = ws.runSessionWorktreeAction(SID, 'cancel');
    await moveTo(ws, worktree('running', checkout, { ...run, commandsRan: 1 }));
    stop.resolve(session({ cwd: checkout.path, worktree: worktree('stopped', checkout, run) }));
    await cancel;
    expect(sessionsStore().sessions[0]?.worktree?.setup.status).toBe('stopped');
    expect(api.submitPrompt).not.toHaveBeenCalled();
  });

  it('applies a worktree action result and releases the hold when it settles', async () => {
    const { api, ws } = await createRig();
    await start(ws);
    await send(ws, 'second');
    const held = heldPrompt()!;
    setWorktree({ ...worktree('failed'), heldPrompt: held });

    api.sessionWorktreeAction.mockResolvedValueOnce(session({ worktree: { ...worktree('running'), heldPrompt: held } }));
    expect(await ws.runSessionWorktreeAction(SID, 'retry', { useRemote: false })).toBe(true);
    expect(api.sessionWorktreeAction).toHaveBeenLastCalledWith(SID, 'retry', { useRemote: false });
    await flush();
    expect(sentTexts(api.submitPrompt)).toEqual(['hello']);

    api.sessionWorktreeAction.mockResolvedValueOnce(session({ worktree: worktree('local') }));
    expect(await ws.runSessionWorktreeAction(SID, 'useLocal')).toBe(true);
    await flush();
    expect(sessionsStore().sessions[0]?.worktree?.setup.status).toBe('local');
    expect(sentTexts(api.submitPrompt)).toEqual(['hello', 'second']);
  });

  it('reports a failed worktree action and keeps the hold', async () => {
    const { api, ws } = await createRig();
    await start(ws);
    ws.syncWorktreeHold(SID);
    const before = sessionsStore().sessions[0]?.worktree;
    api.sessionWorktreeAction.mockRejectedValueOnce(new Error('offline'));

    expect(await ws.runSessionWorktreeAction(SID, 'retry')).toBe(false);

    expect(warningsStore().warnings).toHaveLength(1);
    expect(sessionsStore().sessions[0]?.worktree).toEqual(before);
    expect(promptStore().heldFirstPromptBySession[SID]).toBeDefined();
  });

  it('drops the held prompt when the session disappears', async () => {
    const { ws } = await createRig();
    await start(ws);
    ws.syncWorktreeHold(SID);

    sessionsStore().removeSession(SID);
    ws.syncWorktreeHold(SID);
    await flush();

    expect(promptStore().heldFirstPromptBySession[SID]).toBeUndefined();
  });

  it('puts a held prompt the server could not send at the head of the queue, once', async () => {
    const { api, ws } = await createRig();
    const attachments = [{ kind: 'image' as const, fileId: 'f-1', name: 'shot.png' }];
    const skills = [{ name: 'review' }];
    await ws.startSessionAndSendPrompt('workspace', ws.createPromptEnvelope({ text: 'first', attachments, skills }));
    ws.syncWorktreeHold(SID);
    await send(ws, 'second');
    const promptId = heldPrompt()!.promptId;

    failHeldPrompt(ws);
    ws.syncWorktreeHold(SID);
    await flush();

    expect(sentTexts(api.submitPrompt)).toEqual(['first']);
    expect(promptStore().heldFirstPromptBySession[SID]).toBeUndefined();
    expect(promptStore().queuedBySession[SID]?.map((entry) => [entry.id ?? 'local', entry.text])).toEqual([
      [promptId, 'first'],
      [expect.any(String), 'second'],
    ]);
    expect(promptStore().queuedBySession[SID]?.[0]).toMatchObject({ attachments, skills });
    expect(warningsStore().warnings).toHaveLength(1);

    ws.resumeQueueIfIdle(SID);
    await flush();
    expect(sentTexts(api.submitPrompt)).toEqual(['first']);
  });

  it('keeps holding while setup is still running, after the session already points at the worktree', async () => {
    const { api, ws } = await createRig();
    await start(ws);
    await send(ws, 'second');

    await moveTo(ws, worktree('running', { path: '/wt/a', branch: 'kimi/a' }));
    expect(sentTexts(api.submitPrompt)).toEqual(['hello']);

    expect(await ws.abortCurrentPrompt()).toBe(true);
    expect(api.sessionWorktreeAction).toHaveBeenCalledExactlyOnceWith(SID, 'cancel', undefined);

    await becomeReady(ws);
    expect(sentTexts(api.submitPrompt)).toEqual(['hello', 'second']);
  });

  it('sends in local mode after a missing worktree is abandoned', async () => {
    const { api, ws } = await createRig({ worktree: false });
    openExisting(worktree('ready', { path: '/wt/a', branch: 'kimi/a', missing: true }));
    expect(await send(ws, 'blocked')).toBe('rejected');

    api.sessionWorktreeAction.mockResolvedValueOnce(session({ cwd: '/workspace', worktree: worktree('local') }));
    expect(await ws.runSessionWorktreeAction(SID, 'useLocal')).toBe(true);

    expect(sessionsStore().sessions[0]).toMatchObject({ cwd: '/workspace', worktree: { setup: { status: 'local' } } });
    expect(sessionsStore().sessions[0]?.worktree?.path).toBeUndefined();
    expect(await send(ws, 'hello')).toBe('ok');
    expect(sentTexts(api.submitPrompt)).toEqual(['hello']);
  });

  it('surfaces a rejected source branch as an error, holds nothing and restores the default branch', async () => {
    const { api, ws } = await createRig();
    const environment = useNewSessionEnvironment();
    api.getWorkspaceGitBranches.mockResolvedValueOnce(
      workspaceGitBranches({ branches: [...workspaceGitBranches().branches, { name: 'gone', committedAt: '2026-11-17T00:00:00.000Z' }] }),
    );
    await environment.refreshBranches('workspace');
    environment.selectSource('workspace', { branch: 'gone' });
    api.createSession.mockRejectedValueOnce(
      new DaemonApiError({ code: 40001, msg: 'source_branch does not exist', requestId: 'r1' }),
    );

    const started = await start(ws);
    await flush();

    expect(api.createSession.mock.calls[0]![0]).toMatchObject({ worktree: { sourceBranch: 'gone' } });
    expect(started).toEqual({ sessionId: null, promptRejected: false });
    expect(warningsStore().warnings).toHaveLength(1);
    expect(promptStore().heldFirstPromptBySession).toEqual({});
    expect(promptStore().isStartingFirstPrompt).toBe(false);
    expect(sessionsStore().sessions).toEqual([]);
    expect(api.submitPrompt).not.toHaveBeenCalled();
    expect(environment.selection('workspace')).toMatchObject({ branch: { name: 'main' }, isDefault: true });
  });

  it('stops offering Worktree after the server says the project cannot have one', async () => {
    const { api, ws } = await createRig();
    const environment = useNewSessionEnvironment();
    api.createSession.mockRejectedValueOnce(
      new DaemonApiError({ code: 40938, msg: 'workspace root is not a repository root', requestId: 'r1' }),
    );
    api.getWorkspaceGitBranches.mockResolvedValueOnce(workspaceGitBranches({ isRepo: false, remotes: [], branches: [] }));

    const started = await start(ws);
    await flush();

    expect(started).toEqual({ sessionId: null, promptRejected: false });
    expect(promptStore().heldFirstPromptBySession).toEqual({});
    expect(environment.availability('workspace')).toBe('notGitRepo');
    expect(environment.effectiveEnvironment('workspace')).toBe('local');

    api.createSession.mockResolvedValueOnce(session());
    const retried = await start(ws);
    expect(retried).toEqual({ sessionId: SID, promptRejected: false });
    expect(Object.hasOwn(api.createSession.mock.calls[1]![0], 'worktree')).toBe(false);
    expect(sentTexts(api.submitPrompt)).toEqual(['hello']);
  });

  it('does not refresh branches for an unrelated create failure', async () => {
    const { api, ws } = await createRig();
    api.getWorkspaceGitBranches.mockClear();
    api.createSession.mockRejectedValueOnce(new Error('network down'));

    const started = await start(ws);
    await flush();

    expect(started).toEqual({ sessionId: null, promptRejected: false });
    expect(api.getWorkspaceGitBranches).not.toHaveBeenCalled();
  });

  it('hands a first skill activation to the server while the worktree is set up', async () => {
    const { modelProvider, ws } = await createRig();

    const started = await ws.startSessionAndActivateSkill('workspace', 'review', 'now');

    expect(started).toEqual({ sessionId: SID, activated: true });
    expect(modelProvider.activateSkill).toHaveBeenCalledExactlyOnceWith('review', 'now', undefined, SID, {
      snapshot: undefined,
      skillPath: undefined,
    });
  });

  it('holds a later skill activation in an existing session until setup finishes', async () => {
    const { modelProvider, ws } = await createRig();
    await start(ws);

    const activation = ws.activateSkill('review', undefined, undefined, SID);
    await flush();
    expect(modelProvider.activateSkill).not.toHaveBeenCalled();

    await becomeReady(ws);
    expect(await activation).toBe(true);
    expect(modelProvider.activateSkill).toHaveBeenCalledExactlyOnceWith('review', undefined, undefined, SID, undefined);
  });

  it('activates a held skill in its own session after the user switched to another one', async () => {
    const { modelProvider, ws } = await createRig();
    await start(ws);
    sessionsStore().setActiveSessionId(SID);

    const activation = ws.activateSkill('review');
    sessionsStore().appendSession(session({ id: 'other', title: 'other', worktree: undefined }));
    sessionsStore().setActiveSessionId('other');
    await becomeReady(ws);

    expect(await activation).toBe(true);
    expect(modelProvider.activateSkill).toHaveBeenCalledExactlyOnceWith('review', undefined, undefined, SID, undefined);
  });

  it('refuses a skill activation while the worktree is missing', async () => {
    const { modelProvider, ws } = await createRig();
    await start(ws);
    await moveTo(ws, worktree('ready', { path: '/wt/a', missing: true }));

    expect(await ws.activateSkill('review', undefined, undefined, SID)).toBe(false);
    expect(modelProvider.activateSkill).not.toHaveBeenCalled();
  });
});
