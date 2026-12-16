import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ISessionExportService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { submitPromptOnce } from '../src/services/promptReceipts';
import { startServer, type RunningServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer, env: PRODUCT_DEFAULT_READ_MODEL }));

test('concurrent callers share one failure and an ambiguous hand-off stays reserved', async ({ kap }) => {
  const { id } = await kap.createSession();
  const request = { route: 'prompts' as const, body: { content: [{ type: 'text' as const, text: 'Record a deposit.' }] } };
  const entered = deferred();
  const finish = deferred();
  const run = vi.fn(async (attempt: { enqueued(): void }) => {
    attempt.enqueued();
    entered.resolve();
    await finish.promise;
    throw new Error('Failure after enqueue');
  });
  const submit = () => submitPromptOnce(kap.server.core, id, 'deposit', request, run);
  const first = submit();
  await entered.promise;
  const second = submit();
  finish.resolve();
  await Promise.all([first, second].map(result => expect(result).rejects.toThrow('Failure after enqueue')));
  await kap.restart();
  await expect(submit()).rejects.toThrow('outcome is unknown');
  expect(run).toHaveBeenCalledTimes(1);
});

test('local receipts omit echoed private data, stay out of exports and disappear with the session', async ({ kap, model }) => {
  const { id, workspace_id } = await kap.createSession();
  const root = join(kap.home.dataDir, 'sessions', workspace_id, id, 'kap-receipts');
  const path = `/api/v1/sessions/${id}/prompts`;
  const text = 'Private unexported echo';
  const metadata = { note: 'private metadata echo' };
  const submit = () => kap.rest.post(path, { prompt_id: '../../legacy', content: [{ type: 'text', text }], metadata });
  model.script(say('Noted.'));
  const original = await submit();
  await kap.waitIdle(id);
  const files = await readdir(root);
  expect(files).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.json$/)]);
  const file = join(root, files[0]!);
  const stored = await readFile(file, 'utf8');
  expect(stored).not.toContain(text);
  expect(stored).not.toContain(metadata.note);
  const preview = await kap.server.core.accessor.get(ISessionExportService).preview?.(id);
  expect(preview?.files).toContain('state.json');
  expect(preview?.files.some(name => name.includes('kap-receipts'))).toBe(false);
  await kap.restart();
  expect(await submit()).toEqual(original);
  expect(original).not.toHaveProperty('accepted_as');
  await writeFile(file, '{');
  await expect(submit()).rejects.toMatchObject({ code: 50001 });
  expect(model.requests('main')).toHaveLength(1);
  await kap.server.core.accessor.get(ISessionManager).delete(id);
  await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(submit()).rejects.toMatchObject({ code: 40401 });
});
