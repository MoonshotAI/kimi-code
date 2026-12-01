import { describe, expect, it, mock, spyOn } from 'bun:test';

import type { RequestPermissionResponse, ResumeSessionRequest } from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import type { Interaction } from '@moonshot-ai/agent-core-v2';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/contract';
import type { Klient, SessionHandle } from '@moonshot-ai/klient';

import type { AcpClient } from '../src/acp-client';
import type { IAcpConnection } from '../src/acp-fs';
import { AcpInteractionBridge } from '../src/interaction-bridge';
import { log } from '../src/log';
import { AcpServer } from '../src/server';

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
}

function makeFakeSession(): FakeSession {
  let listener: ((pending: readonly Interaction[]) => void) | undefined;
  let pending: readonly Interaction[] = [];
  const responses: Array<{ id: string; response: unknown }> = [];
  const handle = {
    events: {
      on: (_event: string, l: (payload: readonly Interaction[]) => void) => {
        listener = l;
        return {
          dispose: () => {
            listener = undefined;
          },
        };
      },
      onError: () => ({ dispose: () => {} }),
    },
    interactions: {
      list: () => Promise.resolve(pending),
      respond: (id: string, response: unknown) => {
        responses.push({ id, response });
        return Promise.resolve();
      },
    },
  } as unknown as SessionHandle;
  return {
    handle,
    responses,
    setPending: (p) => {
      pending = p;
    },
    fire: () => listener?.(pending),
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

  it('responds rejected when the client RPC fails', async () => {
    const session = makeFakeSession();
    const conn = {
      requestPermission: async () => {
        throw new Error('transport dropped');
      },
    } as unknown as AcpClient;
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(session.responses).toEqual([{ id: 'approval-1', response: { decision: 'rejected' } }]);
    bridge.dispose();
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
        required: ['q0', 'q1'],
        properties: {
          q0: { type: 'string', title: 'One' },
          q1: { type: 'array', minItems: 1 },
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

    expect(permissionCalls).toHaveLength(1);
    expect(permissionCalls[0]).toMatchObject({
      toolCall: { toolCallId: '5:tc_q', title: 'AskUserQuestion' },
    });
    expect(session.responses).toEqual([{ id: 'question-el-1', response: { 'Pick one': 'B' } }]);
    bridge.dispose();
  });

  it('reports unsupported when the client has no question surface at all', async () => {
    const session = makeFakeSession();
    const conn = {
      requestPermission: async () => {
        throw RequestError.methodNotFound('session/request_permission');
      },
      createElicitation: async () => {
        throw RequestError.methodNotFound('elicitation/create');
      },
    } as unknown as AcpClient;
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID, true);
    await flush();

    expect(session.responses).toEqual([
      { id: 'question-el-1', response: { cancelled: true, reason: 'unsupported' } },
    ]);
    bridge.dispose();
  });

  it('reports unsupported for a non-form client whose permission surface is missing', async () => {
    const session = makeFakeSession();
    const conn = {
      requestPermission: async () => {
        throw RequestError.methodNotFound('session/request_permission');
      },
    } as unknown as AcpClient;
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(session.responses).toEqual([
      { id: 'question-el-1', response: { cancelled: true, reason: 'unsupported' } },
    ]);
    bridge.dispose();
  });

  it('still reports dismissal when the permission RPC fails for a non-method error', async () => {
    const session = makeFakeSession();
    const conn = {
      requestPermission: async () => {
        throw new Error('transport dropped');
      },
    } as unknown as AcpClient;
    session.setPending([questionInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(session.responses).toEqual([{ id: 'question-el-1', response: null }]);
    bridge.dispose();
  });

  it('re-dispatches a pending interaction after a transient respond failure', async () => {
    const session = makeFakeSession();
    const warn = spyOn(log, 'warn').mockImplementation(() => {});
    let respondCalls = 0;
    const respond = mock((id: string, response: unknown) => {
      respondCalls += 1;
      if (respondCalls <= 2) {
        return Promise.reject(new Error('interaction approval-1 is already resolved'));
      }
      session.responses.push({ id, response });
      return Promise.resolve();
    });
    (session.handle.interactions as { respond: unknown }).respond = respond;
    const { conn } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    // Both the primary and the fallback respond failed, so nothing settled.
    expect(session.responses).toEqual([]);

    session.setPending([]);
    session.setPending([approvalInteraction]);
    session.fire();
    await flush();

    expect(session.responses).toEqual([
      { id: 'approval-1', response: { decision: 'approved', selectedLabel: 'Approve once' } },
    ]);
    expect(respond).toHaveBeenCalledTimes(3);
    expect(
      warn.mock.calls.filter(
        (call) => call[0] === 'acp: interaction still pending after repeated dispatch failures',
      ),
    ).toHaveLength(0);
    warn.mockRestore();
    bridge.dispose();
  });

  it('stops re-dispatching and warns once after repeated dispatch failures', async () => {
    const session = makeFakeSession();
    const warn = spyOn(log, 'warn').mockImplementation(() => {});
    const respond = mock(() =>
      Promise.reject(new Error('interaction approval-1 is already resolved')),
    );
    (session.handle.interactions as { respond: unknown }).respond = respond;
    const { conn } = makeFakeConn(() => ({
      outcome: { outcome: 'selected', optionId: 'approve_once' },
    }));
    session.setPending([approvalInteraction]);
    const bridge = new AcpInteractionBridge(conn, session.handle, SESSION_ID);
    await flush();

    expect(respond).toHaveBeenCalledTimes(2);

    session.fire();
    await flush();
    expect(respond).toHaveBeenCalledTimes(4);

    const settledWarns = (): number =>
      warn.mock.calls.filter(
        (call) => call[0] === 'acp: interaction still pending after repeated dispatch failures',
      ).length;

    session.fire();
    await flush();
    expect(settledWarns()).toBe(1);
    expect(respond).toHaveBeenCalledTimes(4);

    session.fire();
    session.fire();
    await flush();
    expect(settledWarns()).toBe(1);
    expect(respond).toHaveBeenCalledTimes(4);
    warn.mockRestore();
    bridge.dispose();
  });
});

interface EventHub {
  on(name: string, listener: (payload: readonly Interaction[]) => void): { dispose(): void };
  fire(name: string, payload: readonly Interaction[]): void;
}

function makeEventHub(): EventHub {
  const handlers = new Map<string, Set<(payload: readonly Interaction[]) => void>>();
  return {
    on(name, listener) {
      const set = handlers.get(name) ?? new Set<(payload: readonly Interaction[]) => void>();
      set.add(listener);
      handlers.set(name, set);
      return {
        dispose: () => {
          set.delete(listener);
        },
      };
    },
    fire(name, payload) {
      for (const listener of [...(handlers.get(name) ?? [])]) listener(payload);
    },
  };
}

describe('AcpServer session handover', () => {
  it('drains the previous session on the engine event instead of polling', async () => {
    const hub = makeEventHub();
    let listCalls = 0;
    const pending: readonly Interaction[] = [approvalInteraction];
    const agent = {
      getModel: () => Promise.resolve('model-1'),
      getThinking: () => Promise.resolve('off'),
      events: { on: () => ({ dispose: () => {} }) },
    };
    const session = {
      restore: () => Promise.resolve(true),
      agent: () => agent,
      events: { on: hub.on },
      interactions: {
        list: () => {
          listCalls += 1;
          return Promise.resolve(pending);
        },
        respond: () => Promise.resolve(),
      },
      skills: { list: () => Promise.resolve([]) },
      get: () => Promise.resolve({ title: null }),
    };
    const klient = {
      session: () => session,
      global: {
        auth: {
          ensureReady: () => Promise.resolve(),
          summarize: () => Promise.resolve([{ loggedIn: true }]),
        },
        config: { inspect: () => Promise.resolve({}) },
        kosong: { listModels: () => Promise.resolve([]) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const server = new AcpServer({} as AcpClient, klient, acpConnection, { disableAuth: true });
    const params = { sessionId: SESSION_ID, cwd: '/repo' } as ResumeSessionRequest;

    await server.resumeSession(params);
    listCalls = 0;

    const loading = server.resumeSession(params);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // One read, then the wait is event-driven: a polling drain would have read
    // the pending set several times in 50ms.
    expect(listCalls).toBe(1);

    const firedAt = Date.now();
    hub.fire('interactions.changed', []);
    await loading;

    expect(Date.now() - firedAt).toBeLessThan(500);
    expect(listCalls).toBeLessThanOrEqual(2);
  });
});
