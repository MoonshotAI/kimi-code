import { kimiCliEnv, TestProcess, TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';
import { agent, batch, held, say } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { offlineStubs } from '../../../../../tests/e2e/surfaces/offline';

import { withWorkload } from './fixture';
import { paired } from './paired';

interface Message {
  readonly id?: number;
  readonly error?: unknown;
  readonly result?: { sessionId?: string; stopReason?: string };
  readonly method?: string;
  readonly params?: { sessionId?: string; update?: { sessionUpdate?: string; content?: { text?: string } } };
}

function send(child: TestProcess, method: string, params: object, id?: number) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
}

async function response(child: TestProcess, id: number) {
  const line = await child.waitForLine(text => (JSON.parse(text) as Message).id === id, { description: `response to request ${id}` });
  const message = JSON.parse(line) as Message;
  if (message.error || !message.result) throw new Error(`ACP request ${id} did not return a result`);
  return message.result;
}

it('reports editor progress and cancels two active reviews before the next request', async () => {
  await paired('editor', {
    progress: { extraMs: 300, ratio: 1.5 },
    stop: { extraMs: 250, ratio: 1.5 },
    resume: { extraMs: 250, ratio: 1.5 },
  }, entry => withWorkload(entry, async ({ home, model }) => {
    const child = TestProcess.start({
      label: 'interaction editor', command: { entry }, args: ['acp'], stdin: true,
      cwd: home.workspace, env: kimiCliEnv(home), logDir: home.root, fetchStubs: offlineStubs(),
    });
    try {
      send(child, 'initialize', { protocolVersion: 1, clientCapabilities: {} }, 1);
      await response(child, 1);
      send(child, 'session/new', { cwd: home.workspace, mcpServers: [] }, 2);
      const { sessionId } = await response(child, 2);
      if (!sessionId) throw new Error('No ACP session');
      const jobs = ['Inspect balances', 'Inspect dates'];
      model.script(batch(...jobs.map(prompt => agent({ prompt, description: prompt }))), say('Both reviews cancelled.'));
      const gates = jobs.map(prompt => {
        model.scriptFor(prompt, held(prompt, say('Private subtask result.')));
        return model.hold(prompt);
      });
      const start = performance.now();
      send(child, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Run two independent reviews.' }] }, 3);
      // A reply arrives in pieces, as from the real models, so its first piece counts.
      const update = async (type: string, reply?: string) => {
        await child.waitForLine(line => {
          const msg = JSON.parse(line) as Message;
          return msg.method === 'session/update' && msg.params?.sessionId === sessionId &&
            msg.params.update?.sessionUpdate === type && (!reply || reply.startsWith(msg.params.update.content?.text || ' '));
        }, { description: `editor ${type}` });
        return performance.now();
      };
      const progress = await update('tool_call') - start;
      const pending = await Promise.all(gates.map(gate => gate.reached()));
      const cancel = performance.now();
      send(child, 'session/cancel', { sessionId });
      expect((await response(child, 3)).stopReason).toBe('cancelled');
      const acknowledged = performance.now();
      await until('both active requests to stop', () => pending.every(request => request.state === 'aborted'));
      const stopped = performance.now();
      for (const gate of gates) gate.release();
      send(child, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Can I continue?' }] }, 4);
      const resumed = await update('agent_message_chunk', 'Both reviews cancelled.');
      expect((await response(child, 4)).stopReason).toBe('end_turn');
      const main = model.requests('main');
      expect(main).toHaveLength(2);
      expect(main[1]!.userTextsSinceReply.at(-1)).toBe('Can I continue?');
      expect(main[1]!.rawBody).not.toContain('Private subtask result.');
      child.stdin.end();
      await until('editor process exit', () => child.exited, { timeoutMs: TIMEOUTS.server });
      expect((await child.closed).code).toBe(0);
      expect(await child.networkViolations()).toEqual([]);
      return { durations: { progress, stop: stopped - cancel, resume: resumed - stopped }, details: { acknowledgement: acknowledged - cancel } };
    } finally {
      model.releaseHeld();
      await child.forceKill();
    }
  }));
});
