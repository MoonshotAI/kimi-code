import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrateLegacySubagents } from '../../src/sessions/subagents.js';

let root: string;
let sourceDir: string;
let targetDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'subagents-root-'));
  sourceDir = join(root, 'src');
  targetDir = join(root, 'tgt');
  await mkdir(sourceDir, { recursive: true });
  await mkdir(targetDir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function seedSubagent(agentId: string): Promise<string> {
  const dir = join(sourceDir, 'subagents', 'sub1');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'meta.json'),
    JSON.stringify({
      agent_id: agentId,
      subagent_type: 'coder',
      status: 'idle',
      description: 'escape attempt',
      created_at: 1_700_000_000,
      updated_at: 1_700_000_007,
    }),
  );
  await writeFile(
    join(dir, 'context.jsonl'),
    [
      '{"role":"user","content":"do it"}',
      '{"role":"assistant","content":[{"type":"text","text":"done"}]}',
    ].join('\n') + '\n',
  );
  return dir;
}

describe('migrateLegacySubagents agent_id validation', () => {
  for (const agentId of [
    '../../escaped',
    '..',
    '.',
    'nested/child',
    'nested\\child',
    '/absolute',
    'C:\\windows',
  ]) {
    it(`records ${JSON.stringify(agentId)} as a failure and writes nothing outside the target`, async () => {
      const dir = await seedSubagent(agentId);
      const result = await migrateLegacySubagents(sourceDir, targetDir);

      expect(result.infos).toEqual([]);
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0]?.sourcePath).toBe(dir);
      expect(result.failures[0]?.reason).toContain('agent_id');

      expect(existsSync(join(targetDir, 'agents'))).toBe(false);
      expect(existsSync(join(root, 'escaped'))).toBe(false);
      expect(existsSync(join(sourceDir, 'escaped'))).toBe(false);
    });
  }

  it('still migrates a plain agent id', async () => {
    await seedSubagent('sub1');
    const result = await migrateLegacySubagents(sourceDir, targetDir);

    expect(result.failures).toEqual([]);
    expect(result.infos.map((info) => info.agentId)).toEqual(['sub1']);
    expect(existsSync(join(targetDir, 'agents', 'sub1', 'wire.jsonl'))).toBe(true);
  });
});
