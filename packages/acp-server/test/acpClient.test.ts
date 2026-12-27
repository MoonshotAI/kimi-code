import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { runAcpServerWithStream } from '../src/start';
import { createTestClient } from './_helpers/acpClient';

vi.mock('../src/start', () => ({
  runAcpServerWithStream: vi.fn(() => ({ close: async () => {} })),
}));

async function connect() {
  const client = await createTestClient({ homeDir: '.' });
  onTestFinished(() => client.close());
  const [peer] = vi.mocked(runAcpServerWithStream).mock.calls.at(-1)!;
  const reader = peer.readable.getReader();
  const writer = peer.writable.getWriter();

  async function respond(result = {}) {
    const { value } = await reader.read();
    if (!value || !('id' in value)) throw new Error('expected an RPC request');
    await writer.write({ jsonrpc: '2.0', id: value.id, result });
  }

  function commands(sessionId: string, name: string) {
    return writer.write({
      jsonrpc: '2.0', method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name, description: name }] },
      },
    });
  }

  async function request(method: string, sessionId?: string) {
    const call = client.send(method, { sessionId });
    await respond();
    await call;
  }

  return { client, respond, commands, request };
}

describe('ACP test client command notifications', () => {
  it('skips the previous activation and replay when commands are already buffered', async () => {
    const { client, respond, commands, request } = await connect();
    const create = client.send('session/new');
    await respond({ sessionId: 'a' });
    await create;
    await commands('a', 'initial');
    await client.waitForSessionUpdate('available_commands_update');

    const load = client.send('session/load', { sessionId: 'a' });
    await commands('a', 'before-response');
    await respond();
    await load;
    await commands('b', 'other');
    await commands('a', 'fresh');
    await request('session/list');

    const update = await client.waitForSessionUpdate('available_commands_update');
    expect(update.params).toMatchObject({ update: { availableCommands: [{ name: 'fresh' }] } });
  });

  it('ignores live commands from another session after the response', async () => {
    const { client, commands, request } = await connect();
    await request('session/load', 'a');
    const next = client.waitForSessionUpdate('available_commands_update');
    await commands('b', 'other');
    await commands('a', 'fresh');
    expect((await next).params).toMatchObject({ sessionId: 'a' });
  });

  it('fails teardown if a reload only has stale or unrelated commands', async () => {
    const { client, commands, request } = await connect();
    await request('session/load', 'a');
    await commands('a', 'old');
    await request('session/load', 'a');
    await request('session/load', 'b');
    await commands('b', 'other');
    await request('session/list');

    vi.useFakeTimers();
    try {
      const failed = expect(client.waitForLoadCommands()).rejects.toThrow(/available_commands_update.*session\/load for a/);
      await vi.runAllTimersAsync();
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the latest activation when a previously active session returns', async () => {
    const { client, commands, request } = await connect();
    await request('session/load', 'a');
    await commands('a', 'old');
    await request('session/load', 'b');
    await commands('b', 'other');
    await request('session/resume', 'a');
    await commands('a', 'resumed');
    const update = await client.waitForSessionUpdate('available_commands_update');
    expect(update.params).toMatchObject({ update: { availableCommands: [{ name: 'resumed' }] } });
    await client.waitForLoadCommands();
  });

  it('keeps explicit session closure independent from normal load verification', async () => {
    const { client, request } = await connect();
    await request('session/load', 'a');
    await request('session/close', 'a');
    await expect(client.waitForLoadCommands()).resolves.toBeUndefined();
  });
});
