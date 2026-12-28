import { appendFile, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import { migrateOneSession } from '../../src/sessions/migrate-one.js';

const sessionDir = fileURLToPath(new URL('../fixtures/tiny-hello-world/', import.meta.url));

async function importedSession() {
  const targetHome = await mkdtemp(join(tmpdir(), 'migration-retry-'));
  onTestFinished(() => rm(targetHome, { recursive: true, force: true }));
  const migrate = () => migrateOneSession({
    source: { uuid: 'hello', sessionDir, contextPath: join(sessionDir, 'context.jsonl') },
    targetHome,
    workdirPath: '/project',
  });
  const first = await migrate();
  if (first.outcome !== 'migrated') throw new Error(first.outcome);
  const state = join(first.targetDir, 'state.json');
  const wire = join(first.targetDir, 'agents', 'main', 'wire.jsonl');
  return { state, wire, migrate };
}

it.each(['missing', 'corrupt'])('preserves newer turns when the imported session state is %s', async (fault) => {
  const { state, wire, migrate } = await importedSession();
  await appendFile(wire, '{"type":"turn.prompt","agentId":"main","input":[{"type":"text","text":"follow-up"}]}\n');
  const before = await readFile(wire);
  if (fault === 'missing') await rm(state);
  else await writeFile(state, '{"title":');

  const result = await migrate();

  expect(await readFile(wire)).toEqual(before);
  expect(result.outcome).toBe('conflict');
});

it('keeps other session files even if the main history contains only a header', async () => {
  const { state, wire, migrate } = await importedSession();
  await rm(state);
  await writeFile(wire, '{"type":"metadata"}\n');
  const saved = join(dirname(wire), 'pending.txt');
  await writeFile(saved, 'keep this draft');

  const result = await migrate();

  expect(await readFile(saved, 'utf8')).toBe('keep this draft');
  expect(result.outcome).toBe('conflict');
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'can retry after restoring write access to an interrupted import',
  async () => {
    const { state, wire, migrate } = await importedSession();
    const header = '{"type":"metadata"}\n';
    await writeFile(wire, header);
    await writeFile(state, '{"title":');
    await chmod(state, 0o400);

    expect((await migrate()).outcome).toBe('conflict');
    expect(await readFile(wire, 'utf8')).toBe(header);

    await chmod(state, 0o600);
    expect((await migrate()).outcome).toBe('migrated');
    expect((await migrate()).outcome).toBe('already-migrated');
  },
);
