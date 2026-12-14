import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { KapFrame, KapSocket } from '@moonshot-ai/testkit/kap';
import { bash, edit, read, reply, say, write } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const execFileAsync = promisify(execFile);

function isMainTurnEnd(frame: KapFrame, sessionId: string): boolean {
  return frame.type === 'turn.ended' && frame['session_id'] === sessionId && frame['agent_id'] === 'main';
}

function executionStartIndex(socket: KapSocket, toolCallId: string): number {
  return socket.frames.findIndex((frame) =>
    (frame.type === 'item.updated' && frame['item_id'] === toolCallId && (frame['set'] as { stage?: string } | undefined)?.stage === 'executing') ||
    (frame.type === 'item.started' && (frame['item'] as { item_id?: string; stage?: string } | undefined)?.item_id === toolCallId &&
      (frame['item'] as { stage?: string }).stage === 'executing'),
  );
}

function executionEndIndex(socket: KapSocket, toolCallId: string): number {
  return socket.frames.findIndex((frame) =>
    frame.type === 'item.ended' && (frame['item'] as { item_id?: string } | undefined)?.item_id === toolCallId,
  );
}

function toolOutputDelta(socket: KapSocket, toolCallId: string, text: string) {
  return (frame: KapFrame): boolean =>
    frame.type === 'item.delta' && frame['item_id'] === toolCallId && String(frame['delta']).includes(text);
}

async function releaseGate(workDir: string, line: string): Promise<void> {
  await execFileAsync('sh', ['-c', `echo ${line} > gate.pipe`], { cwd: workDir });
}

function modelToolText(body: unknown, toolCallId: string): string {
  const messages = (body as { messages?: ReadonlyArray<{ role: string; tool_call_id?: string; content?: unknown }> }).messages ?? [];
  const content = messages.find((message) => message.role === 'tool' && message.tool_call_id === toolCallId)?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '')).join('\n');
  }
  return '';
}

describe('same-message tool ordering over KAP', () => {
  test('runs same-message Write and sequential Edits before dependent foreground Bash commands', async ({ kap, model }) => {
    const workDir = await mkdtemp(join(tmpdir(), 'kap-tool-order-'));
    try {
      await writeFile(join(workDir, 'config.txt'), 'value=0\n');
      model.script(
        reply(
          write({ path: 'hello.sh', content: '#!/bin/sh\necho batch-order-ok\n' }, { id: 'call_write' }),
          bash({ command: 'sh hello.sh' }, { id: 'call_bash' }),
        ),
        say('first done'),
        reply(
          edit({ path: 'config.txt', old_string: 'value=0', new_string: 'value=1' }, { id: 'call_edit_1' }),
          edit({ path: 'config.txt', old_string: 'value=1', new_string: 'value=2' }, { id: 'call_edit_2' }),
          bash({ command: 'cat config.txt' }, { id: 'call_cat' }),
        ),
        say('second done'),
      );
      const socket = await kap.connect();
      const session = await kap.createSession({ cwd: workDir });
      await socket.subscribe(session.id);

      const firstTurn = socket.mark();
      await kap.prompt(session.id, 'Create hello.sh and run it.');
      expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: firstTurn });
      expect(executionStartIndex(socket, 'call_write')).toBeGreaterThanOrEqual(0);
      expect(executionStartIndex(socket, 'call_bash')).toBeGreaterThan(executionStartIndex(socket, 'call_write'));
      expect(modelToolText(model.request(1).body, 'call_bash')).toContain('batch-order-ok');
      expect(modelToolText(model.request(1).body, 'call_bash')).not.toContain('No such file');

      const secondTurn = socket.mark();
      await kap.prompt(session.id, 'Increment config.txt twice and print it.');
      expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: secondTurn });
      const edit1Start = executionStartIndex(socket, 'call_edit_1');
      const edit2Start = executionStartIndex(socket, 'call_edit_2');
      expect(edit1Start).toBeGreaterThanOrEqual(0);
      expect(edit2Start).toBeGreaterThan(edit1Start);
      expect(executionStartIndex(socket, 'call_cat')).toBeGreaterThan(edit2Start);
      expect(modelToolText(model.request(3).body, 'call_edit_1')).toContain('Replaced 1 occurrence');
      expect(modelToolText(model.request(3).body, 'call_edit_2')).toContain('Replaced 1 occurrence');
      expect(modelToolText(model.request(3).body, 'call_cat')).toContain('value=2');
      expect(await readFile(join(workDir, 'config.txt'), 'utf8')).toBe('value=2\n');
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  test('runs AST-proven read-only Bash commands concurrently', async ({ kap, model }) => {
    const workDir = await mkdtemp(join(tmpdir(), 'kap-tool-ro-'));
    try {
      await writeFile(join(workDir, 'marker.txt'), 'marker\n');
      await execFileAsync('mkfifo', [join(workDir, 'gate.pipe')]);
      model.script(
        reply(
          bash({ command: 'ls marker.txt && cat gate.pipe' }, { id: 'call_ro_wait' }),
          bash({ command: 'node -v' }, { id: 'call_ro_fast' }),
        ),
        say('done'),
      );
      const socket = await kap.connect();
      const session = await kap.createSession({ cwd: workDir });
      await socket.subscribe(session.id);

      await kap.prompt(session.id, 'List marker.txt then read gate.pipe, and print the node version.');
      await socket.waitFor(toolOutputDelta(socket, 'call_ro_wait', 'marker.txt'));
      await socket.waitFor((frame) => frame.type === 'item.ended' && (frame['item'] as { item_id?: string })?.item_id === 'call_ro_fast');
      expect(executionEndIndex(socket, 'call_ro_wait')).toBe(-1);

      await releaseGate(workDir, 'released');
      expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
      expect(modelToolText(model.request(1).body, 'call_ro_wait')).toContain('released');
      expect(modelToolText(model.request(1).body, 'call_ro_fast')).toMatch(/v\d+\./);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  test('holds cross-file writes and following reads behind an exclusive same-message barrier', async ({ kap, model }) => {
    const workDir = await mkdtemp(join(tmpdir(), 'kap-tool-barrier-'));
    try {
      await writeFile(join(workDir, 'b.txt'), 'b-content\n');
      await writeFile(join(workDir, 'c.txt'), 'c-content\n');
      await execFileAsync('mkfifo', [join(workDir, 'gate.pipe')]);
      model.script(
        reply(
          bash({
            command: "printf 'a=1\\n' > a.txt && printf 'a-written\\n' && cat gate.pipe > /dev/null",
          }, { id: 'call_exclusive' }),
          write({ path: 'd.txt', content: 'd-content\n' }, { id: 'call_write_d' }),
          read({ path: 'b.txt' }, { id: 'call_read_b' }),
          read({ path: 'c.txt' }, { id: 'call_read_c' }),
        ),
        say('done'),
      );
      const socket = await kap.connect();
      const session = await kap.createSession({ cwd: workDir });
      await socket.subscribe(session.id);

      const turnStart = socket.mark();
      await kap.prompt(session.id, 'Write a.txt, write d.txt, then read b.txt and c.txt.');
      await socket.waitFor(toolOutputDelta(socket, 'call_exclusive', 'a-written'));
      for (const id of ['call_write_d', 'call_read_b', 'call_read_c']) {
        expect(executionStartIndex(socket, id), `${id} must wait behind the exclusive barrier`).toBe(-1);
        expect(executionEndIndex(socket, id), `${id} must not end behind the exclusive barrier`).toBe(-1);
      }

      await releaseGate(workDir, 'release');
      expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
      await socket.waitFor((frame) => isMainTurnEnd(frame, session.id), { after: turnStart });

      const exclusiveStart = executionStartIndex(socket, 'call_exclusive');
      const writeDStart = executionStartIndex(socket, 'call_write_d');
      const readBStart = executionStartIndex(socket, 'call_read_b');
      const readCStart = executionStartIndex(socket, 'call_read_c');
      expect(exclusiveStart).toBeGreaterThanOrEqual(0);
      expect(writeDStart).toBeGreaterThan(exclusiveStart);
      expect(Math.min(readBStart, readCStart)).toBeGreaterThan(writeDStart);
      expect(Math.max(readBStart, readCStart)).toBeLessThan(
        Math.min(executionEndIndex(socket, 'call_read_b'), executionEndIndex(socket, 'call_read_c')),
      );
      expect(await readFile(join(workDir, 'a.txt'), 'utf8')).toBe('a=1\n');
      expect(await readFile(join(workDir, 'd.txt'), 'utf8')).toBe('d-content\n');
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
