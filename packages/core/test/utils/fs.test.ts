import { existsSync, readFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { atomicWrite, atomicWriteStream } from '#/utils/fs';

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'core-fs-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

async function* singleChunk(text: string): AsyncGenerator<Uint8Array> {
  yield new TextEncoder().encode(text);
}

describe('atomicWrite', () => {
  it('replaces an existing destination without unlinking it first', async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, 'target.txt');
    await writeFile(target, 'old');

    const originalRename = fsPromises.rename;
    const observations: { readonly existedAtRename: boolean; readonly unlinkedDestination: boolean }[] = [];
    const rename = spyOn(fsPromises, 'rename');
    const unlink = spyOn(fsPromises, 'unlink');
    try {
      rename.mockImplementation(async (from, to) => {
        observations.push({
          existedAtRename: existsSync(String(to)),
          unlinkedDestination: unlink.mock.calls.some(([path]) => String(path) === String(to)),
        });
        await originalRename(from, to);
      });
      await atomicWrite(target, 'new');
    } finally {
      rename.mockRestore();
      unlink.mockRestore();
    }

    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(observations).toHaveLength(1);
    expect(observations[0]?.existedAtRename).toBe(true);
    expect(observations[0]?.unlinkedDestination).toBe(false);
  });

  it('replaces an existing destination through the stream writer without unlinking it first', async () => {
    const directory = await temporaryDirectory();
    const target = join(directory, 'stream.txt');
    await writeFile(target, 'old');

    const originalRename = fsPromises.rename;
    const observations: { readonly existedAtRename: boolean; readonly unlinkedDestination: boolean }[] = [];
    const rename = spyOn(fsPromises, 'rename');
    const unlink = spyOn(fsPromises, 'unlink');
    try {
      rename.mockImplementation(async (from, to) => {
        observations.push({
          existedAtRename: existsSync(String(to)),
          unlinkedDestination: unlink.mock.calls.some(([path]) => String(path) === String(to)),
        });
        await originalRename(from, to);
      });
      await atomicWriteStream(target, singleChunk('new'));
    } finally {
      rename.mockRestore();
      unlink.mockRestore();
    }

    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(observations).toHaveLength(1);
    expect(observations[0]?.existedAtRename).toBe(true);
    expect(observations[0]?.unlinkedDestination).toBe(false);
  });
});
