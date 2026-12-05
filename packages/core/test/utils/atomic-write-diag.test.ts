import { randomBytes } from 'node:crypto';
import { mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import { FileStorageService } from '#/store/backend/node';
import { atomicWrite } from '#/utils/fs';

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

type Writer = (path: string, content: string) => Promise<number>;

const current: Writer = async (path, content) => {
  await atomicWrite(path, content);
  return 1;
};

function renameRetry(attempts: number, baseMs: number): Writer {
  return async (path, content) => {
    const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(content);
      await fh.sync();
    } finally {
      await fh.close();
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(tmp, path);
        return attempt;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === undefined || !RETRY_CODES.has(code) || attempt >= attempts) {
          await rm(tmp, { force: true });
          throw error;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, baseMs * 2 ** (attempt - 1));
        });
      }
    }
  };
}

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

const WRITERS = [
  ['current', current],
  ['retry8x10', renameRetry(8, 10)],
  ['retry10x5', renameRetry(10, 5)],
] as const;

describe('DIAG atomic replace v4 on Windows', () => {
  for (const [name, write] of WRITERS) {
    it(`${name}: tight reader loop`, async () => {
      await withDir(async (dir) => {
        const target = join(dir, 'state.json');
        await writeFile(target, '{"n":-1}');
        const readFailures: Record<string, number> = {};
        const writeFailures: Record<string, number> = {};
        const attempts: Record<string, number> = {};
        let slowest = 0;
        let reads = 0;
        let writing = true;
        const reader = (async () => {
          while (writing) {
            reads += 1;
            try {
              await readFile(target, 'utf8');
            } catch (error) {
              count(readFailures, codeOf(error));
            }
          }
        })();
        for (let round = 0; round < 200; round += 1) {
          const started = performance.now();
          try {
            count(attempts, String(await write(target, `{"n":${round}}`)));
          } catch (error) {
            count(writeFailures, codeOf(error));
          }
          slowest = Math.max(slowest, performance.now() - started);
        }
        writing = false;
        await reader;
        process.stderr.write(`DIAG v4 ${name} tight-reader platform=${process.platform} writes=200 reads=${reads} readFailures=${JSON.stringify(readFailures)} writeFailures=${JSON.stringify(writeFailures)} attempts=${JSON.stringify(attempts)} slowestMs=${slowest.toFixed(0)}\n`);
      });
    });

    it(`${name}: one read beside each write`, async () => {
      await withDir(async (dir) => {
        const target = join(dir, 'state.json');
        await writeFile(target, '{"n":-1}');
        const readFailures: Record<string, number> = {};
        const writeFailures: Record<string, number> = {};
        for (let round = 0; round < 100; round += 1) {
          const [written, read] = await Promise.allSettled([write(target, `{"n":${round}}`), readFile(target, 'utf8')]);
          if (written.status === 'rejected') count(writeFailures, codeOf(written.reason));
          if (read.status === 'rejected') count(readFailures, codeOf(read.reason));
        }
        process.stderr.write(`DIAG v4 ${name} paired platform=${process.platform} rounds=100 readFailures=${JSON.stringify(readFailures)} writeFailures=${JSON.stringify(writeFailures)}\n`);
      });
    });
  }

  it('product FileStorageService: one read beside each write', async () => {
    await withDir(async (dir) => {
      const storage = new FileStorageService(dir);
      const encoder = new TextEncoder();
      await storage.write('sessions/p1/s1', 'state.json', encoder.encode('{"n":-1}'));
      let missing = 0;
      const failures: Record<string, number> = {};
      for (let round = 0; round < 100; round += 1) {
        const [written, read] = await Promise.allSettled([
          storage.write('sessions/p1/s1', 'state.json', encoder.encode(`{"n":${round}}`)),
          storage.read('sessions/p1/s1', 'state.json'),
        ]);
        if (written.status === 'rejected') count(failures, `write:${codeOf(written.reason)}`);
        if (read.status === 'rejected') count(failures, `read:${codeOf(read.reason)}`);
        else if (read.value === undefined) missing += 1;
      }
      process.stderr.write(`DIAG v4 storage paired platform=${process.platform} rounds=100 readUndefined=${missing} failures=${JSON.stringify(failures)}\n`);
    });
  });
});
