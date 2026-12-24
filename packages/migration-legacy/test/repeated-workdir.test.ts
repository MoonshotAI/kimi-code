import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { detectMigration } from '../src/detect.js';
import { migrateSessionsStep } from '../src/sessions/index.js';
import { oldMd5BucketName } from '../src/sessions/workdir-bucket.js';

const workdir = '/workspace/shared-project';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'repeated-workdir-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function legacyHome(kaos: readonly string[]): Promise<string> {
  const home = join(root, '.kimi');
  const bucket = join(home, 'sessions', oldMd5BucketName(workdir));
  await mkdir(bucket, { recursive: true });
  await writeFile(
    join(home, 'kimi.json'),
    JSON.stringify({ work_dirs: kaos.map((name) => ({ path: workdir, kaos: name })) }),
  );
  await writeFile(join(bucket, 'talk.jsonl'), '{"role":"user","content":"Keep this conversation"}\n');
  return home;
}

describe('a folder that was opened both locally and over SSH', () => {
  it.each([
    { order: 'local first', kaos: ['local', 'ssh'] },
    { order: 'SSH first', kaos: ['ssh', 'local'] },
  ])('offers and migrates its local conversations ($order)', async ({ kaos }) => {
    const sourceHome = await legacyHome(kaos);

    expect((await detectMigration({ sourcePath: sourceHome })).totalSessions).toBe(1);

    const report = await migrateSessionsStep({ sourceHome, targetHome: join(root, '.kimi-code') });
    expect(report).toMatchObject({ sessionsMigrated: 1, bucketsSkippedNonlocalKaos: 0, sessionsFailed: [] });
  });

  it('still leaves a folder alone that was only opened over SSH', async () => {
    const sourceHome = await legacyHome(['ssh', 'ssh']);

    expect((await detectMigration({ sourcePath: sourceHome })).totalSessions).toBe(0);

    const report = await migrateSessionsStep({ sourceHome, targetHome: join(root, '.kimi-code') });
    expect(report).toMatchObject({ sessionsMigrated: 0, bucketsSkippedNonlocalKaos: 1, sessionsFailed: [] });
  });
});
