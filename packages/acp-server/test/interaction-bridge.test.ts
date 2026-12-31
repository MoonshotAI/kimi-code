import type { RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { Interaction } from '@moonshot-ai/agent-core-v2';
import type { SessionHandle } from '@moonshot-ai/klient';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';
import { describe, expect, it, vi } from 'vitest';

import type { AcpClient } from '../src/acp-client';
import { AcpInteractionBridge } from '../src/interaction-bridge';
import { log } from '../src/log';

const SESSION_ID = 'session_test';

const commandDisplay: ToolInputDisplay = {
  kind: 'command',
  command: 'echo hi',
} as unknown as ToolInputDisplay;

interface FakeSession {
  readonly handle: SessionHandle;
  readonly responses: Array<{ id: string; response: unknown }>;
  setPending(pending: readonly Interaction[]): void;
  fire(): void;
  fireResolved(id: string, response: unknown): void;
}

function makeFakeSession(
  getTasks: () => Promise<readonly object[]> = async () => [],
  respondImpl?: (id: string, response: unknown) => Promise<void>,
): FakeSession {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let pending: readonly Interaction[] = [];
  const responses: Array<{ id: string; response: unknown }> = [];
  const handle = {
    agent: () => ({ getTasks }),
    events: {
      on: (event: string, listener: (payload: unknown) => void) => {
        const group = listeners.get(event) ?? new Set();
        group.add(listener);
        listeners.set(event, group);
        return { dispose: () => group.delete(listener) };
      },
      onError: () => ({ dispose: () => {} }),
    },
    interactions: {
      list: () => Promise.resolve(pending),
      respond: (id: string, response: unknown) => {
        responses.push({ id, response });
        return respondImpl?.(id, response) ?? Promise.resolve();
      },
    },
  } as unknown as SessionHandle;
  const emit = (event: string, payload: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
  };
  return {
    handle,
    responses,
    setPending: (p) => {
      pending = p;
    },
    fire: () => emit('interactions.changed', pending),
    fireResolved: (id, response) => emit('interactions.resolved', { id, response }),
  };
}

interface FakeConn {
  readonly conn: AcpClient;
  readonly calls: Array<Record<string, unknown>>;
}

function makeFakeConn(
  handler: (params: Record<string, unknown>) => RequestPermissionResponse,
): FakeConn {
  const calls: Array<Record<string, unknown>> = [];
  const conn = {
    requestPermission: async (params: Record<string, unknown>) => {
      calls.push(params);
      return handler(params);
    },
  } as unknown as AcpClient;
  return { conn, calls };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const approvalInteraction: Interaction = {
  id: 'approval-1',
  kind: 'approval',
  payload: {
    toolName: 'Bash',
    action: 'run `echo hi`',
    toolCallId: 'call_1',
    turnId: 3,
    display: commandDisplay,
  },
  tags: { turnId: 3 },
  createdAt: 0,
};

describe('AcpInteractionBridge', () => {
  it('forwards an approval request to the client and responds with the decision', async () => {
    const session = makeFakeSession();
    const { conn, calls } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      sessionId: SESSION_ID,
      toolCall: { toolCallId: '3:call_1', title: 'Bash' },
    });
    expect(session.responses).toEqual([
      { id: 'approval-1', response: { decision: 'approved', selectedLabel: 'Approve once' } },
    ]);
    bridge.dispose();
  });

  it('maps approve_always to a session-scoped approval', async () => {
    const session = makeFakeSession();
    const { conn } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'approve_always' },
    }));
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(session.responses[0]?.response).toEqual({
      decision: 'approved',
      scope: 'session',
      selectedLabel: 'Approve for this session',
    });
    bridge.dispose();
  });

  it('reports an approval error without exposing the client RPC failure', async () => {
    const session = makeFakeSession();
    const conn = {
      requestPermission: async () => {
        throw new Error('transport dropped');
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(session.responses).toEqual([{ id: 'approval-1', response: { decision: 'error', error: 'request_failed' } }]);
    bridge.dispose();
  });

  describe('when a sub agent asks', () => {
    const fromAgent = (agentId: string): Interaction => ({
      ...approvalInteraction,
      payload: { ...(approvalInteraction.payload as object), agentId },
    });

    const task = (description: string, agentId = 'agent-1'): object => ({ kind: 'agent', agentId, description });

    async function textsShown(agentId: string, getTasks: () => Promise<readonly object[]>): Promise<string[]> {
      const session = makeFakeSession(getTasks);
      const { conn, calls } = makeFakeConn(() => ({ outcome: { outcome: 'selected', optionId: 'approve_once' } }));
      session.setPending([fromAgent(agentId)]);
      const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
      await flush();
      bridge.dispose();
      expect(session.responses).toEqual([{ id: 'approval-1', response: { decision: 'approved', selectedLabel: 'Approve once' } }]);
      const toolCall = calls[0]?.['toolCall'] as { content: Array<{ content: { text: string } }> };
      return toolCall.content.map((part) => part.content.text);
    }

    it('names it by its description on one line', async () => {
      expect(await textsShown('agent-1', async () => [task('Lint sources', 'agent-2'), task(' Audit\n files ')])).toEqual(['echo hi', 'sub agent · Audit files', 'Requesting approval to run `echo hi`']);
    });

    it.each([
      ['is unknown', async () => [task('Lint sources', 'agent-2')]],
      ['is blank', async () => [task(' \n')]],
      ['cannot be looked up', async () => { throw new Error('task list unavailable'); }],
    ])('still asks, naming it by its id, when its description %s', async (_case, getTasks) => {
      expect(await textsShown('agent-1', getTasks)).toContain('sub agent · agent-1');
    });

    it('does not mark an approval of the main agent', async () => {
      expect(await textsShown('main', async () => [task('Audit files', 'main')])).toEqual(['echo hi', 'Requesting approval to run `echo hi`']);
    });
  });

  it('bridges a plan review interaction and preserves the selected plan label', async () => {
    const session = makeFakeSession();
    const { conn, calls } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'plan_opt_1' },
    }));
    const planInteraction: Interaction = {
      id: 'plan-1',
      kind: 'approval',
      payload: {
        toolName: 'ExitPlanMode',
        action: 'review the plan',
        toolCallId: 'plan-call',
        turnId: 7,
        display: {
          kind: 'plan_review',
          plan: 'step one',
          options: [{ label: 'Fast path' }, { label: 'Safe path' }],
        },
      },
      tags: { turnId: 7 },
      createdAt: 0,
    };
    session.setPending([planInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(calls[0]?.['options']).toEqual([
      expect.objectContaining({ optionId: 'plan_opt_0', name: 'Fast path' }),
      expect.objectContaining({ optionId: 'plan_opt_1', name: 'Safe path' }),
      expect.objectContaining({ optionId: 'plan_revise' }),
      expect.objectContaining({ optionId: 'plan_reject_and_exit' }),
    ]);
    expect(session.responses).toEqual([
      { id: 'plan-1', response: { decision: 'approved', selectedLabel: 'Safe path' } },
    ]);
    bridge.dispose();
  });

  it('forwards a question request and responds with the answer', async () => {
    const session = makeFakeSession();
    const { conn, calls } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'q0_opt_0' },
    }));
    const questionInteraction: Interaction = {
      id: 'question-1',
      kind: 'question',
      payload: {
        toolCallId: 'tc_q',
        turnId: 5,
        questions: [{ question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }],
      },
      tags: { turnId: 5 },
      createdAt: 0,
    };
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(calls[0]).toMatchObject({
      toolCall: { toolCallId: '5:tc_q', title: 'AskUserQuestion' },
    });
    expect(session.responses).toEqual([{ id: 'question-1', response: { 'Pick one': 'A' } }]);
    bridge.dispose();
  });

  it('ignores non-approval/question interactions', async () => {
    const session = makeFakeSession();
    const { conn, calls } = makeFakeConn(() => ({ outcome: { outcome: 'cancelled' } }));
    const userToolInteraction: Interaction = {
      id: 'ut-1',
      kind: 'user_tool',
      payload: {},
      tags: {},
      createdAt: 0,
    };
    session.setPending([userToolInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(calls).toHaveLength(0);
    expect(session.responses).toEqual([]);
    bridge.dispose();
  });

  it('does not double-handle the same pending id across change events', async () => {
    const session = makeFakeSession();
    const { conn, calls } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    session.fire();
    session.fire();
    await flush();

    expect(calls).toHaveLength(1);
    bridge.dispose();
  });

  it('settles an approval exactly once when the client answers after cancellation', async () => {
    const session = makeFakeSession();
    let resolvePermission!: (response: RequestPermissionResponse) => void;
    const calls: unknown[] = [];
    const conn = {
      requestPermission: (params: unknown) => {
        calls.push(params);
        return new Promise<RequestPermissionResponse>((resolve) => {
          resolvePermission = resolve;
        });
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    session.setPending([]);
    session.fire();
    resolvePermission({ outcome: { outcome: 'selected', optionId: 'approve_once' } });
    await flush();

    expect(calls).toHaveLength(1);
    expect(session.responses).toEqual([
      { id: 'approval-1', response: { decision: 'approved', selectedLabel: 'Approve once' } },
    ]);
    bridge.dispose();
  });

  it('never cancels its own request when the editor answer resolves the interaction mid-respond', async () => {
    let finishRespond!: () => void;
    const session = makeFakeSession(undefined, () => new Promise<void>((resolve) => { finishRespond = resolve; }));
    let signal: AbortSignal | undefined;
    const conn = {
      requestPermission: (_params: unknown, cancellationSignal: AbortSignal) => {
        signal = cancellationSignal;
        return Promise.resolve<RequestPermissionResponse>({ outcome: { outcome: 'selected', optionId: 'approve_once' } });
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await vi.waitFor(() => { expect(session.responses).toHaveLength(1); });

    session.fireResolved(approvalInteraction.id, { decision: 'approved' });
    expect(signal?.aborted).toBe(false);

    finishRespond();
    await flush();
    bridge.dispose();
    expect(signal?.aborted).toBe(false);
  });

  it('gives up on a withdrawn approval without waiting for the editor, ignoring its late failure', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const session = makeFakeSession();
    let signal: AbortSignal | undefined;
    let rejectRequest!: (error: unknown) => void;
    const conn = {
      requestPermission: (_params: unknown, cancellationSignal: AbortSignal) => {
        signal = cancellationSignal;
        return new Promise<RequestPermissionResponse>((_resolve, reject) => { rejectRequest = reject; });
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await vi.waitFor(() => { expect(signal).toBeDefined(); });

    session.fireResolved(approvalInteraction.id, { decision: 'approved', scope: 'session' });
    expect(signal?.aborted).toBe(true);
    rejectRequest(new Error('editor closed after cancel'));
    await flush();

    expect(session.responses).toEqual([]);
    expect(warn).not.toHaveBeenCalledWith('acp: approval request failed', expect.anything());
    warn.mockRestore();
    bridge.dispose();
  });

  it('does not send a permission request once withdrawn while looking up the sub agent', async () => {
    let finishLookup!: (tasks: readonly object[]) => void;
    const session = makeFakeSession(() => new Promise<readonly object[]>((resolve) => { finishLookup = resolve; }));
    const requestPermission = vi.fn(() => new Promise<RequestPermissionResponse>(() => {}));
    const fromSubagent: Interaction = {
      ...approvalInteraction,
      payload: { ...(approvalInteraction.payload as object), agentId: 'agent-1' },
    };
    session.setPending([fromSubagent]);
    const bridge = new AcpInteractionBridge({ requestPermission } as unknown as AcpClient, session.handle, SESSION_ID);
    await flush();

    session.fireResolved(approvalInteraction.id, { decision: 'approved', scope: 'session' });
    finishLookup([]);
    await flush();

    expect(requestPermission).not.toHaveBeenCalled();
    expect(session.responses).toEqual([]);
    bridge.dispose();
  });

  it('aborts approvals still waiting on the editor when disposed', async () => {
    const session = makeFakeSession();
    let signal: AbortSignal | undefined;
    const conn = {
      requestPermission: (_params: unknown, cancellationSignal: AbortSignal) => {
        signal = cancellationSignal;
        return new Promise<RequestPermissionResponse>(() => {});
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await vi.waitFor(() => { expect(signal).toBeDefined(); });

    bridge.dispose();
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(session.responses).toEqual([]);
  });

  const questionInteraction: Interaction = {
    id: 'question-el-1',
    kind: 'question',
    payload: {
      toolCallId: 'tc_q',
      turnId: 5,
      questions: [
        { question: 'Pick one', header: 'One', options: [{ label: 'A' }, { label: 'B' }] },
        {
          question: 'Pick many',
          options: [{ label: 'X' }, { label: 'Y' }, { label: 'Z' }],
          multiSelect: true,
        },
      ],
    },
    tags: { turnId: 5 },
    createdAt: 0,
  };

  it('routes questions through elicitation/create when the client supports form mode', async () => {
    const session = makeFakeSession();
    const elicitationCalls: Array<Record<string, unknown>> = [];
    const { conn, calls: permissionCalls } = makeFakeConn(() => ({
      outcome: { outcome: 'cancelled' },
    }));
    (conn as { createElicitation?: unknown }).createElicitation = async (
      params: Record<string, unknown>,
    ) => {
      elicitationCalls.push(params);
      return { action: 'accept', content: { q0: 'B', q1: ['Z', 'X'] } };
    };
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID, true);
    await flush();

    expect(permissionCalls).toHaveLength(0);
    expect(elicitationCalls).toHaveLength(1);
    expect(elicitationCalls[0]).toMatchObject({
      sessionId: SESSION_ID,
      toolCallId: '5:tc_q',
      mode: 'form',
      requestedSchema: {
        properties: {
          q0: { type: 'string', title: 'One' },
          q0_other: { type: 'string', title: 'Other' },
          q1: { type: 'array' },
          q1_other: { type: 'string', title: 'Other' },
        },
      },
    });
    expect(session.responses).toEqual([
      { id: 'question-el-1', response: { 'Pick one': 'B', 'Pick many': 'X, Z' } },
    ]);
    bridge.dispose();
  });

  it('responds null (dismissed) when the elicitation is declined', async () => {
    const session = makeFakeSession();
    const { conn } = makeFakeConn(() => ({ outcome: { outcome: 'cancelled' } }));
    (conn as { createElicitation?: unknown }).createElicitation = async () => ({
      action: 'decline',
    });
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID, true);
    await flush();

    expect(session.responses).toEqual([{ id: 'question-el-1', response: null }]);
    bridge.dispose();
  });

  it('falls back to request_permission when elicitation/create fails', async () => {
    const session = makeFakeSession();
    const { conn, calls: permissionCalls } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'q0_opt_1' },
    }));
    (conn as { createElicitation?: unknown }).createElicitation = async () => {
      throw new Error('method not found');
    };
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID, true);
    await flush();

    expect(permissionCalls).toEqual([
      expect.objectContaining({ toolCall: expect.objectContaining({ toolCallId: '5:tc_q', title: 'AskUserQuestion' }) as object }),
      expect.objectContaining({ toolCall: expect.objectContaining({ toolCallId: '5:tc_q', title: 'AskUserQuestion' }) as object }),
    ]);
    expect(session.responses).toEqual([{ id: 'question-el-1', response: { 'Pick one': 'B', 'Pick many': 'Y' } }]);
    bridge.dispose();
  });
});

describe('AcpInteractionBridge questions in an editor without forms', () => {
  const labels = ['First?', 'Second?', 'Third?'];
  const pick = (optionId: string) => ({ outcome: { outcome: 'selected' as const, optionId } });
  const threeQuestions: Interaction = {
    id: 'question-3',
    kind: 'question',
    payload: { toolCallId: 'tc_q', turnId: 5, questions: labels.map((question) => ({ question, options: [{ label: 'A' }, { label: 'B' }] })) },
    tags: { turnId: 5 },
    createdAt: 0,
  };

  it.each([
    ['answers every question', [pick('q0_opt_0'), pick('q0_opt_1'), pick('q0_opt_0')], 3, { 'First?': 'A', 'Second?': 'B', 'Third?': 'A' }],
    ['skips one question', [pick('q0_opt_0'), pick('q0_skip'), pick('q0_opt_1')], 3, { 'First?': 'A', 'Third?': 'B' }],
    ['skips every question', [pick('q0_skip'), pick('q0_skip'), pick('q0_skip')], 3, null],
    ['cancels at the second question', [pick('q0_opt_0'), { outcome: { outcome: 'cancelled' as const } }], 2, null],
    ['cancels at the first question', [{ outcome: { outcome: 'cancelled' as const } }], 1, null],
    ['loses the editor at the second question', [pick('q0_opt_0')], 2, null],
  ])('asks one question after the other when the user %s', async (_name, replies, asked, response) => {
    const session = makeFakeSession();
    let next = 0;
    const { conn, calls } = makeFakeConn(() => {
      const reply = replies[next++];
      if (reply === undefined) throw new Error('editor went away');
      return reply;
    });
    session.setPending([threeQuestions]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await vi.waitFor(() => { expect(session.responses).not.toEqual([]); });

    const shown = calls.map((call) => (call as { toolCall: { content: { content: { text: string } }[] } }).toolCall.content[0]?.content.text);
    expect(shown).toEqual(labels.slice(0, asked).map((label, i) => `(${i + 1}/3) ${label}`));
    expect(session.responses).toEqual([{ id: 'question-3', response }]);
    bridge.dispose();
  });

  it.each([
    ['answers', pick('q0_opt_0')],
    ['cancels', { outcome: { outcome: 'cancelled' as const } }],
  ])('leaves the questions to the reopened session when the user %s the old request', async (_name, reply) => {
    const session = makeFakeSession();
    let answer: ((reply: RequestPermissionResponse) => void) | undefined;
    const requestPermission = vi.fn(() => new Promise<RequestPermissionResponse>((resolve) => { answer = resolve; }));
    session.setPending([threeQuestions]);
    const bridge = new AcpInteractionBridge({ requestPermission } as unknown as AcpClient, session.handle, SESSION_ID);
    await vi.waitFor(() => { expect(requestPermission).toHaveBeenCalledTimes(1); });

    bridge.dispose();
    answer?.(reply);
    await flush();

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(session.responses).toEqual([]);
  });
});
