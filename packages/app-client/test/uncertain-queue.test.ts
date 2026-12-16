import { computed } from 'vue';
import { DaemonApiError, type PromptSubmission } from '@moonshot-ai/app-core/api';
import { expect, test, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../src/client/api';
import { usePromptPipeline, type PromptPipelineDeps } from '../src/client/usePromptPipeline';
import { promptStore } from '../src/stores/prompt';
import { sessionsStore } from '../src/stores/sessions';
import { warningsStore } from '../src/stores/warnings';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { appSession } from '../src/testing/worktreeFixtures';
import { networkError } from './daemonErrors';

test.each(['remove', 'move', 'steer', 'offline steer', 'held steer'])('keeps unconfirmed input and resumes only the next eligible message (%s)', async action => {
  const steer = action === 'steer' || action === 'offline steer';
  let held = false;
  const sid = 'pending-' + action;
  const sent: PromptSubmission[] = [];
  initClientApi(createFakeKimiWebApi({
    submitPrompt: async (_sid, input) => {
      sent.push(input);
      if (action === 'offline steer' && input.delivery === 'steer') throw networkError();
      if (sent.length === 1) throw new DaemonApiError({
        code: 50001, msg: 'Unconfirmed', details: { reason: 'prompt_outcome_unknown' }, requestId: 'uncertain',
      });
      return { status: 'running', promptId: input.promptId, userMessageId: input.promptId, acceptedAs: 'turn' };
    },
  }));
  sessionsStore().setSessions([appSession({ id: sid })]);
  sessionsStore().setActiveSessionId(sid);
  const pipeline = usePromptPipeline({
    activity: computed(() => 'idle' as const),
    nextOptimisticMsgId: () => 'temp-' + sent.length,
    isQueueHeld: () => held,
    whenSessionProfileSettled: async () => true,
  } as PromptPipelineDeps);
  const queue = () => promptStore().queuedBySession[sid] ?? [];
  try {
    pipeline.enqueue(pipeline.createPromptEnvelope({ text: 'First.' }), 'Original input');
    pipeline.enqueue(pipeline.createPromptEnvelope({ text: 'Next.' }));
    const original = queue()[0]!.id!;
    vi.useFakeTimers();
    const submission = steer ? pipeline.steerQueued(original) : pipeline.resumeQueueIfIdle(sid);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await submission).toBe(steer ? 'rejected' : undefined);
    await vi.waitFor(() => expect(queue()).toMatchObject([{ id: original, editText: 'Original input' }, { text: 'Next.' }]));
    const attempts = action === 'offline steer' ? 3 : 1;
    expect(sent[0]?.delivery).toBe(steer ? 'steer' : 'queue');
    expect(sent).toEqual(Array(attempts).fill(sent[0]));
    expect(warningsStore().warnings.at(-1)?.message).toBe('warnings.promptOutcomeUnknown');
    pipeline.resumeQueueIfIdle(sid);
    expect(queue()).toHaveLength(2);
    held = action === 'held steer';
    const change = held ? await pipeline.steerQueued(original)
      : action === 'move' ? await pipeline.reorderQueue(original, undefined)
      : await pipeline.unqueue(original);
    expect(change).toBe(held ? 'ok' : action === 'move' ? undefined : true);
    if (held) {
      held = false;
      pipeline.resumeQueueIfIdle(sid);
    }
    await vi.waitFor(() => expect(sent).toHaveLength(attempts + 1));
    expect(sent.at(-1)!.content).toMatchObject([{ text: 'Next.' }]);
    expect(sent.at(-1)!.promptId).not.toBe(sent[0]!.promptId);
    expect(queue().map(entry => entry.id)).toEqual(action === 'move' || action === 'held steer' ? [original] : []);
  } finally {
    vi.useRealTimers();
    promptStore().clearQueued(sid);
    promptStore().clearOptimisticMessages(sid);
    promptStore().forgetPromptState(sid);
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    warningsStore().resetWarnings();
    resetClientApi();
  }
});

test('only a live queue frame can confirm pending shortcuts, even across reconnects and local reorders', () => {
  const store = promptStore();
  const item = { promptId: 'first', content: [{ type: 'text' as const, text: 'Queued.' }], createdAt: new Date().toISOString() };
  const old = new AbortController();
  const remote = new AbortController();
  const fresh = new AbortController();
  const pending = store.beginSubmission('local', item.promptId);
  const other = store.beginSubmission('remote', item.promptId);
  try {
    store.setQueue('local', [item, { ...item, promptId: 'other' }], [], old.signal);
    store.setQueue('remote', [item], [], remote.signal);
    store.addOptimisticMessage('remote', {
      id: 'pending', sessionId: 'remote', role: 'user', content: item.content, createdAt: item.createdAt,
      metadata: { 'kimiWeb.promptId': item.promptId, 'kimiWeb.queued': true },
    });
    expect(store.serverHasQueuedPendingSubmissions('local')).toBe(true);
    old.abort();
    store.awaitQueueSnapshots(sid => sid === 'local');
    store.confirmQueueMove('local', item.promptId, undefined);
    store.restoreConfirmedQueue('local');
    expect(store.serverHasQueuedPendingSubmissions('local')).toBe(false);
    expect(store.queueEvidence('local', item.promptId)).toBe('stale');
    expect(store.serverHasQueuedPendingSubmissions('remote')).toBe(true);
    store.setQueue('local', [item], [], fresh.signal);
    expect(store.serverHasQueuedPendingSubmissions('local')).toBe(true);
    store.setQueue('local', [], [item.promptId], fresh.signal);
    expect(store.serverHasQueuedPendingSubmissions('local')).toBe(false);
    expect(store.queueEvidence('local', item.promptId)).toBeUndefined();
  } finally {
    pending.finish();
    other.finish();
    store.forgetPromptState('local');
    store.clearOptimisticMessages('remote');
    store.forgetPromptState('remote');
  }
});
