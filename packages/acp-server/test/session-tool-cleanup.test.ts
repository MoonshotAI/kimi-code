import { describe, expect, it } from 'bun:test';

import type { AcpClient } from '../src/acp-client';
import type { AcpTerminalCreatedEvent, IAcpConnection } from '../src/acp-fs';
import { AcpSession } from '../src/session';

interface Harness {
  readonly session: AcpSession;
  readonly updates: unknown[];
  readonly agentEvents: Map<string, (event: unknown) => void>;
  readonly terminalCreated: { current: ((event: AcpTerminalCreatedEvent) => void) | undefined };
}

function makeHarness(): Harness {
  const updates: unknown[] = [];
  const agentEvents = new Map<string, (event: unknown) => void>();
  const sessionEvents = new Map<string, (event: unknown) => void>();
  const terminalCreated: { current: ((event: AcpTerminalCreatedEvent) => void) | undefined } = {
    current: undefined,
  };

  const sessionHandle = {
    events: {
      on: (name: string, handler: (event: unknown) => void) => {
        sessionEvents.set(name, handler);
        return { dispose: () => {} };
      },
    },
    interactions: { list: async () => [] },
    skills: { list: async () => [] },
    agent: () => ({
      events: {
        on: (name: string, handler: (event: unknown) => void) => {
          agentEvents.set(name, handler);
          return { dispose: () => {} };
        },
      },
      getModel: async () => 'k2',
      getThinking: async () => 'off',
      prompt: async () => ({ turn_id: 1 }),
      cancel: async () => {},
    }),
  };

  const klient = {
    session: () => sessionHandle,
    global: { kosong: { listModels: async () => [] } },
  };

  const conn = {
    sessionUpdate: async (notification: unknown) => {
      updates.push(notification);
    },
  };

  const acpConnection = {
    onTerminalCreated: (handler: (event: AcpTerminalCreatedEvent) => void) => {
      terminalCreated.current = handler;
      return () => {};
    },
  };

  const session = new AcpSession(
    conn as unknown as AcpClient,
    klient as never,
    's1',
    acpConnection as unknown as IAcpConnection,
    false,
  );
  return { session, updates, agentEvents, terminalCreated };
}

function terminalUpdates(updates: readonly unknown[]): unknown[] {
  return updates.filter((update) => JSON.stringify(update).includes('"terminal"'));
}

describe('AcpSession tool bookkeeping cleanup', () => {
  it('drops the turn entries when the turn ends without a tool result', async () => {
    const { session, updates, agentEvents, terminalCreated } = makeHarness();
    await session.init();

    const prompt = session.prompt([{ type: 'text', text: 'hello' }]);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    agentEvents.get('tool.call.started')?.({
      turnId: 1,
      toolCallId: 'call_1',
      name: 'Bash',
      args: { command: 'echo hi' },
    });
    expect(terminalUpdates(updates)).toHaveLength(0);

    agentEvents.get('turn.ended')?.({ turnId: 1, reason: 'completed' });
    await prompt;

    terminalCreated.current?.({
      sessionId: 's1',
      shellCommand: 'cd /repo && echo hi',
      terminalId: 'term-1',
    });

    expect(terminalUpdates(updates)).toHaveLength(0);
  });

  it('drops every entry on dispose', async () => {
    const { session, updates, agentEvents, terminalCreated } = makeHarness();
    await session.init();

    const prompt = session.prompt([{ type: 'text', text: 'hello' }]);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    agentEvents.get('tool.call.started')?.({
      turnId: 1,
      toolCallId: 'call_1',
      name: 'Bash',
      args: { command: 'echo hi' },
    });

    session.dispose();
    await prompt.catch(() => {});

    terminalCreated.current?.({
      sessionId: 's1',
      shellCommand: 'cd /repo && echo hi',
      terminalId: 'term-1',
    });

    expect(terminalUpdates(updates)).toHaveLength(0);
  });
});
