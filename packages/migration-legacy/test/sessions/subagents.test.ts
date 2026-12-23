import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateOneSession } from '../../src/sessions/migrate-one.js';
import { computeWorkdirBucket } from '../../src/sessions/workdir-bucket.js';
import { targetSessionsDir } from '../../src/paths.js';

const workdirPath = '/workspace/proj';

let root: string;
let source: string;
let target: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'subagents-'));
  source = join(root, 'legacy');
  target = join(targetSessionsDir(root), computeWorkdirBucket(workdirPath), 'ses_legacy');
  await mkdir(source);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeRows(path: string, rows: readonly unknown[]): Promise<void> {
  await writeFile(path, rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n'));
}

async function readRecords(agentId: string): Promise<Array<Record<string, unknown>>> {
  const text = await readFile(join(target, 'agents', agentId, 'wire.jsonl'), 'utf-8');
  return text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function writeSubagent(id: string, meta: string | Record<string, unknown>, rows?: readonly unknown[]): Promise<void> {
  const dir = join(source, 'subagents', id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'meta.json'), typeof meta === 'string' ? meta : JSON.stringify({ agent_id: id, ...meta }));
  if (rows !== undefined) await writeRows(join(dir, 'context.jsonl'), rows);
}

function eventLink(agentId: string, toolCallId: string, prompt: string): unknown {
  return {
    message: {
      type: 'SubagentEvent',
      payload: {
        agent_id: agentId,
        parent_tool_call_id: toolCallId,
        event: { type: 'TurnBegin', payload: { user_input: prompt } },
      },
    },
  };
}

function migrate() {
  return migrateOneSession({
    source: { uuid: 'legacy', sessionDir: source, contextPath: join(source, 'context.jsonl') },
    workdirPath,
    targetHome: root,
  });
}

const conversation = [
  { role: 'user', content: 'look' },
  { role: 'assistant', content: 'found it' },
];

describe('subagents of a legacy session', () => {
  it('keeps how each subagent ended, even when only its result is left in the conversation', async () => {
    await writeRows(join(source, 'context.jsonl'), [
      { role: 'tool', tool_call_id: 'call-1', content: 'gave up' },
      { role: 'user', content: 'and now?' },
    ]);
    await writeRows(join(source, 'wire.jsonl'), ['{ damaged', eventLink('broke', 'call-1', 'Look for the leak')]);
    await writeSubagent('broke', { status: 'failed', created_at: 10, updated_at: 12 }, [
      ...conversation,
      { role: '_usage', token_count: 321 },
    ]);
    await writeFile(join(source, 'subagents', 'broke', 'state.json'), '{ damaged');
    await writeSubagent('cut-off', { status: 'running', description: 'Search', created_at: 20, updated_at: 21 }, conversation);

    await expect(migrate()).resolves.toEqual({ outcome: 'migrated', targetDir: target });

    const main = await readRecords('main');
    expect(main.map((record) => record['type'])).toEqual([
      'metadata',
      'turn.prompt',
      'task.started',
      'context.append_message',
      'task.terminated',
      'turn.prompt',
      'context.append_message',
      'task.started',
      'task.terminated',
    ]);
    expect([main[2], main[4], main[7], main[8]].map((record) => record?.['info'])).toEqual([
      expect.objectContaining({ taskId: 'broke', description: 'Look for the leak', status: 'running' }),
      expect.objectContaining({ taskId: 'broke', status: 'failed', startedAt: 10_000, endedAt: 12_000 }),
      expect.objectContaining({ taskId: 'cut-off', description: 'Search', status: 'running' }),
      expect.objectContaining({ taskId: 'cut-off', status: 'lost', startedAt: 20_000, endedAt: 21_000 }),
    ]);
    const subagent = await readRecords('broke');
    expect(subagent.map((record) => record['type'])).toEqual([
      'metadata',
      'turn.prompt',
      'context.append_message',
      'context.append_message',
      'turn.ended',
      'token_counting.measured',
    ]);
    expect(subagent.at(-1)).toMatchObject({ agentId: 'broke', length: 2, tokens: 321 });
  });

  it('leaves out subagents with damaged or missing files and keeps the rest of the session', async () => {
    await writeRows(join(source, 'context.jsonl'), conversation);
    await writeSubagent('damaged', '{ damaged', conversation);
    await writeSubagent('no-history', { status: 'idle' });
    await writeSubagent('good', { status: 'idle', description: 'Search' }, conversation);

    await expect(migrate()).resolves.toEqual({ outcome: 'migrated', targetDir: target });

    const state = JSON.parse(await readFile(join(target, 'state.json'), 'utf-8')) as { agents: object };
    expect(Object.keys(state.agents).toSorted()).toEqual(['good', 'main']);
    expect((await readRecords('main')).filter((record) => record['type'] === 'task.terminated')).toEqual([
      expect.objectContaining({ info: expect.objectContaining({ taskId: 'good', status: 'completed' }) }),
    ]);
    await expect(stat(join(target, 'agents', 'damaged'))).rejects.toThrow('ENOENT');
  });
});
