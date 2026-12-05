import { randomBytes } from 'node:crypto';
import { mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import { atomicWrite } from '#/utils/fs';

const ROUNDS = 300;

type Writer = (path: string, content: string) => Promise<void>;

const current: Writer = (path, content) => atomicWrite(path, content);

const renameOnly: Writer = async (path, content) => {
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  const fh = await open(tmp, 'w');
  try {
    await fh.writeFile(content);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
};

function codeOf(reason: unknown): string {
  return (reason as NodeJS.ErrnoException).code ?? String(reason);
}

function count(into: Record<string, number>, key: string): void {
  into[key] = (into[key] ?? 0) + 1;
}

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'diag-atomic-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('DIAG atomic replace on Windows', () => {
  for (const [name, write] of [['current', current], ['renameOnly', renameOnly]] as const) {
    it(`${name}: two concurrent writers`, async () => {
      await withDir(async (dir) => {
        const target = join(dir, 'state.json');
        await writeFile(target, '{}');
        const failures: Record<string, number> = {};
        for (let round = 0; round < ROUNDS; round += 1) {
          const results = await Promise.allSettled([write(target, `a${round}`), write(target, `b${round}`)]);
          for (const result of results) if (result.status === 'rejected') count(failures, codeOf(result.reason));
        }
        process.stderr.write(`DIAG ${name} concurrent-writers platform=${process.platform} writes=${ROUNDS * 2} failures=${JSON.stringify(failures)}\n`);
      });
    });

    it(`${name}: a reader during replaces`, async () => {
      await withDir(async (dir) => {
        const target = join(dir, 'state.json');
        await writeFile(target, '{"n":-1}');
        const readFailures: Record<string, number> = {};
        const writeFailures: Record<string, number> = {};
        let reads = 0;
        let writing = true;
        const reader = (async () => {
          while (writing) {
            reads += 1;
            try {
              const text = await readFile(target, 'utf8');
              if (!text.startsWith('{"n":')) count(readFailures, 'torn');
            } catch (error) {
              count(readFailures, codeOf(error));
            }
          }
        })();
        for (let round = 0; round < ROUNDS; round += 1) {
          try {
            await write(target, `{"n":${round}}`);
          } catch (error) {
            count(writeFailures, codeOf(error));
          }
        }
        writing = false;
        await reader;
        process.stderr.write(`DIAG ${name} reader platform=${process.platform} writes=${ROUNDS} reads=${reads} readFailures=${JSON.stringify(readFailures)} writeFailures=${JSON.stringify(writeFailures)}\n`);
      });
    });
  }
});
