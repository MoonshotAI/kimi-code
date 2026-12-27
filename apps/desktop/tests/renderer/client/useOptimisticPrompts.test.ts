import { afterEach, describe, expect, it } from 'vitest';

import type { AppMessage } from '../../../src/renderer/core/api';
import type { ConversationTurn, UserMessageItem } from '../../../src/renderer/core/conversation';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useOptimisticPrompts } from '../../../src/renderer/client/composables/useOptimisticPrompts';
import { promptStore } from '../../../src/renderer/client/stores/prompt';

const AT = '2026-01-01T00:00:00.000Z';
const SID = 's1';

function bubble(promptId: string | undefined, metadata: Record<string, unknown> = {}): AppMessage {
  return {
    id: `opt-${promptId ?? 'none'}`,
    sessionId: SID,
    role: 'user',
    content: [{ type: 'text', text: `text of ${promptId}` }],
    createdAt: AT,
    metadata: promptId === undefined ? metadata : { 'kimiWeb.promptId': promptId, ...metadata },
  } as AppMessage;
}

function opener(promptId: string): UserMessageItem {
  return {
    type: 'user_message',
    item_id: `item-${promptId}`,
    status: 'ended',
    outcome: 'completed',
    created_at: AT,
    placement: 'opener',
    prompt_ids: [promptId],
    origin: { kind: 'user' },
    text: promptId,
    attachments: [],
    skills: [],
  };
}

function agentTurn(promptId: string, status: 'running' | 'ended'): ConversationTurn {
  return {
    turn_id: `turn-${promptId}`,
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status,
    outcome: status === 'ended' ? 'completed' : undefined,
    started_at: AT,
    steps: [],
    items: [opener(promptId)],
  };
}

function showTranscript(turns: ConversationTurn[]): void {
  setConversationHooks({ connection: () => null });
  const { mainConversations } = useConversations();
  mainConversations.activate(SID, 'main');
  mainConversations.handleFrame(SID, 'main', { type: 'turns', turns, has_more: false });
}

function queue(...promptIds: string[]): void {
  promptStore().showQueue(SID, promptIds.map((promptId) => ({ promptId, content: [], createdAt: AT })));
}

function optimisticIds(): (string | undefined)[] {
  return (promptStore().optimisticMessagesBySession[SID] ?? []).map((message) => message.metadata?.['kimiWeb.promptId'] as string | undefined);
}

afterEach(() => {
  useConversations().mainConversations.forget(SID);
  promptStore().clearOptimisticMessages(SID);
  promptStore().clearQueue(SID);
  promptStore().setInFlight(SID, false);
  setConversationHooks(null);
});

describe('useOptimisticPrompts', () => {
  it('drops prompts once the transcript echoes them', () => {
    showTranscript([agentTurn('p1', 'ended')]);
    promptStore().setOptimisticMessages(SID, [bubble('p1'), bubble('p2')]);
    const { unechoedOptimisticMessages, pruneEchoedPrompts } = useOptimisticPrompts();

    expect(unechoedOptimisticMessages(SID).map((message) => message.id)).toEqual(['opt-p2']);

    pruneEchoedPrompts(SID);

    expect(optimisticIds()).toEqual(['p2']);
  });

  it('shows each pending prompt once and keeps queued prompts out of the transcript unless they were steered', () => {
    showTranscript([]);
    promptStore().setOptimisticMessages(SID, [
      bubble('p1'),
      bubble('p1', { attempt: 2 }),
      bubble('p2'),
      bubble('p3', { 'kimiWeb.steered': true }),
      bubble('p4', { 'kimiWeb.queued': true }),
      bubble('p5', { 'kimiWeb.queued': true, 'kimiWeb.steered': true }),
    ]);
    queue('p2', 'p3');
    const { pendingTranscriptOptimisticMessages } = useOptimisticPrompts();

    const pending = pendingTranscriptOptimisticMessages(SID);

    expect(pending.map((message) => message.id)).toEqual(['opt-p1', 'opt-p3', 'opt-p5']);
    expect(pending[0]!.metadata?.['attempt']).toBe(2);
  });

  it('shows a queued prompt in exactly one place from the send until its turn starts', () => {
    showTranscript([]);
    promptStore().setOptimisticMessages(SID, [
      bubble('p1', { 'kimiWeb.queued': true }),
      bubble('p2', { 'kimiWeb.queued': true, 'kimiWeb.shownBeforeQueued': true }),
      bubble('p3', { 'kimiWeb.queued': true, 'kimiWeb.steered': true }),
    ]);
    const { pendingQueueOptimisticMessages, pendingTranscriptOptimisticMessages } = useOptimisticPrompts();
    const places = () => ({
      queue: pendingQueueOptimisticMessages(SID).map((message) => message.id),
      transcript: pendingTranscriptOptimisticMessages(SID).map((message) => message.id),
    });

    expect(places()).toEqual({ queue: ['opt-p1'], transcript: ['opt-p2', 'opt-p3'] });

    queue('p1', 'p2');
    expect(places()).toEqual({ queue: [], transcript: ['opt-p3'] });

    promptStore().setQueue(SID, []);
    expect(places()).toEqual({ queue: [], transcript: ['opt-p1', 'opt-p2', 'opt-p3'] });

    showTranscript([agentTurn('p1', 'running')]);
    expect(places()).toEqual({ queue: [], transcript: ['opt-p2', 'opt-p3'] });
  });

  it('takes a prompt out of the queue once it is steered from there', () => {
    showTranscript([]);
    promptStore().setOptimisticMessages(SID, [
      bubble('p1', { 'kimiWeb.queued': true }),
      bubble('p1', { 'kimiWeb.queued': true, 'kimiWeb.steered': true, attempt: 2 }),
    ]);
    const { pendingQueueOptimisticMessages, pendingTranscriptOptimisticMessages } = useOptimisticPrompts();

    expect(pendingQueueOptimisticMessages(SID)).toEqual([]);
    expect(pendingTranscriptOptimisticMessages(SID).map((message) => message.metadata?.['attempt'])).toEqual([2]);
  });

  it('settles idle sessions down to queued, awaiting, accepted steer and echoed prompts', () => {
    showTranscript([agentTurn('p1', 'ended')]);
    promptStore().setOptimisticMessages(SID, [
      bubble('p1'),
      bubble('p2', { 'kimiWeb.agentRan': true }),
      bubble('p3'),
      bubble('p4', { 'kimiWeb.queued': true }),
      bubble('p5', { 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'accepted', 'kimiWeb.agentRan': true }),
      bubble(undefined),
    ]);
    queue('p3');
    const { pruneSettledOptimisticPrompts } = useOptimisticPrompts();

    promptStore().setInFlight(SID, true);
    pruneSettledOptimisticPrompts(SID);
    expect(optimisticIds()).toHaveLength(6);

    promptStore().setInFlight(SID, false);
    pruneSettledOptimisticPrompts(SID);
    expect(optimisticIds()).toEqual(['p1', 'p3', 'p4', 'p5']);
  });

  it('keeps only the prompts still waiting in a queue or for the agent to start, and accepted steers', () => {
    showTranscript([agentTurn('p1', 'ended')]);
    promptStore().setOptimisticMessages(SID, [
      bubble('p1'),
      bubble('p2'),
      bubble('p3', { 'kimiWeb.queued': true, 'kimiWeb.dequeued': true, 'kimiWeb.agentRan': true }),
      bubble('p4', { 'kimiWeb.queued': true }),
      bubble('p5'),
      bubble('p6', { 'kimiWeb.agentRan': true }),
      bubble('p7', { 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'accepted', 'kimiWeb.agentRan': true }),
    ]);
    queue('p2');
    const { keepQueuedOptimisticPrompts } = useOptimisticPrompts();

    keepQueuedOptimisticPrompts(SID);

    expect(optimisticIds()).toEqual(['p2', 'p4', 'p5', 'p7']);
  });

  it('aborts the running turn opener, otherwise the latest unqueued pending prompt', () => {
    const { mainPromptIdToAbort } = useOptimisticPrompts();
    showTranscript([agentTurn('p0', 'running')]);
    promptStore().setOptimisticMessages(SID, [bubble('p1')]);

    expect(mainPromptIdToAbort(SID)).toBe('p0');

    showTranscript([agentTurn('p0', 'ended')]);
    promptStore().setOptimisticMessages(SID, [bubble('p1'), bubble('p2')]);
    queue('p2');

    expect(mainPromptIdToAbort(SID)).toBe('p1');
  });

  it('hands out distinct optimistic message ids across callers', () => {
    const first = useOptimisticPrompts().nextOptimisticMsgId();
    const second = useOptimisticPrompts().nextOptimisticMsgId();

    expect(first).toMatch(/^msg_opt_/);
    expect(second).not.toBe(first);
  });
});
