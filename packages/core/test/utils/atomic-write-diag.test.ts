import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import { atomicWrite } from '#/utils/fs';

const ROUNDS = 200;

function codeOf(reason: unknown): string {
  return (reason as NodeJS.ErrnoException).code ?? String(reason);
}

describe('DIAG atomicWrite on the same path', () => {
  it('two concurrent writers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'diag-atomic-'));
    const target = join(dir, '.projects-write-lock');
    const failures: Record<string, number> = {};
    try {
      for (let round = 0; round < ROUNDS; round += 1) {
        const results = await Promise.allSettled([atomicWrite(target, new Uint8Array()), atomicWrite(target, new Uint8Array())]);
        for (const result of results) {
          if (result.status === 'rejected') failures[codeOf(result.reason)] = (failures[codeOf(result.reason)] ?? 0) + 1;
        }
      }
      process.stderr.write(`DIAG atomicWrite concurrent platform=${process.platform} rounds=${ROUNDS} failures=${JSON.stringify(failures)}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('one writer in sequence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'diag-atomic-'));
    const target = join(dir, '.projects-write-lock');
    const failures: Record<string, number> = {};
    try {
      for (let round = 0; round < ROUNDS * 2; round += 1) {
        try {
          await atomicWrite(target, new Uint8Array());
        } catch (error) {
          failures[codeOf(error)] = (failures[codeOf(error)] ?? 0) + 1;
        }
      }
      process.stderr.write(`DIAG atomicWrite sequential platform=${process.platform} rounds=${ROUNDS * 2} failures=${JSON.stringify(failures)}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
