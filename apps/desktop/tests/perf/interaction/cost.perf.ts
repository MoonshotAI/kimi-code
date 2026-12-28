import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { agent, read, requestCost, say, type FakeProviderType, type RequestCost } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { PerfReport } from '../../../../../tests/scenarios/support/perf-metrics';

import { current, withSession } from './fixture';

const providers: FakeProviderType[] = ['kimi', 'openai', 'openai_responses', 'anthropic', 'google-genai'];

async function costs(entry: string, type: FakeProviderType) {
  return withSession(entry, async ({ model, server, home }) => {
    const start = async (prompt: string) => {
      const { id } = await server.createSession();
      await server.prompt(id, prompt);
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
      return id;
    };
    model.script(say('Welcome.'));
    await start('Hello');
    if (type === 'kimi') {
      await writeFile(join(home.workspace, 'test.txt'), 'Review the output.\n');
      model.script(read('test.txt'), say('The notes are ready.'));
      await start('Read test.txt');
      model.script(agent({ prompt: 'Review the files.', description: 'Read files' }), say('Finished.'));
      model.lane('subagent').script(say('All clear.'));
      await start('Review the project with a helper.');
      model.script(say('Here is the checklist.'), say('Done.'));
      model.lane('compaction').script(say('The user asked for a checklist.'));
      const id = await start('Write a checklist.');
      await server.compact(id);
      await server.waitIdle(id);
      await server.prompt(id, 'Finish it.');
      expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    }
    return model.requests().map(requestCost);
  }, { type });
}

function verify(provider: FakeProviderType, before: RequestCost[], after: RequestCost[]) {
  expect(after.length).toBeGreaterThan(0);
  expect(after.map(row => row.lane), provider).toEqual(before.map(row => row.lane));
  for (const [i, actual] of after.entries()) {
    const expected = before[i]!;
    const label = `${provider} request ${i + 1} (${actual.lane})`;
    expect(actual.messageCount, `${label} messageCount`).toBe(expected.messageCount);
    expect(actual.toolCount, `${label} toolCount`).toBe(expected.toolCount);
    for (const field of ['bytes', 'systemBytes', 'messageBytes', 'toolBytes'] as const) {
      expect(actual[field] - expected[field], `${label} ${field}`).toBeLessThanOrEqual(512);
    }
  }
}

it('compares requests on the same OS including platform-specific tool descriptions and paths', async () => {
  const checkout = process.env['PERF_COST_REFERENCE_ENTRY'];
  const self = process.env['PERF_MODE'] === 'self';
  const reference = self ? current : checkout || process.env['PERF_REFERENCE_ENTRY'];
  if (!reference) throw new Error('Missing reference for the platform cost comparison');
  const costReference = checkout && !self
    ? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dirname(checkout), encoding: 'utf8' }).trim()
    : undefined;
  const report = new PerfReport('interaction-cost');
  for (const type of providers) {
    const before = await costs(reference, type);
    const after = await costs(current, type);
    const total = (rows: RequestCost[]) => rows.reduce((n, row) => n + row.bytes, 0);
    const labels = { type, profile: process.env['PERF_PROFILE'] ?? 'local', ...(costReference && { costReference }) };
    report.add({ name: 'interaction.cost.bytes', kind: 'count', unit: 'bytes', value: total(after), baseline: total(before), labels });
    verify(type, before, after);
  }
  await report.write();
});
