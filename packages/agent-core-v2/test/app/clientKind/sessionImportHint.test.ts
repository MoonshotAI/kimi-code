import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  markSessionImportHint,
  readSessionImportHint,
  SESSION_IMPORT_HINT_KEY,
} from '#/app/clientKind/sessionImportHint';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';

describe('sessionImportHint', () => {
  let homeDir: string;
  let hintPath: string;
  let docs: JsonAtomicDocumentStore;
  const bootstrap = { scope: (name: string) => name };

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-session-import-hint-'));
    hintPath = join(homeDir, 'cache', SESSION_IMPORT_HINT_KEY);
    docs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('returns no kinds when the hint is missing, malformed, or from another version', async () => {
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);

    await mkdir(join(homeDir, 'cache'), { recursive: true });
    await writeFile(hintPath, '{broken', 'utf8');
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);

    await writeFile(hintPath, JSON.stringify({ version: 0, client_kinds: ['cli'] }), 'utf8');
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);

    await writeFile(hintPath, JSON.stringify({ version: 1, client_kinds: 'cli' }), 'utf8');
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);
  });

  it('ignores kinds that are not importable', async () => {
    await mkdir(join(homeDir, 'cache'), { recursive: true });
    await writeFile(
      hintPath,
      JSON.stringify({ version: 1, client_kinds: ['vscode', 'cli', 'unknown', 'cli'] }),
      'utf8',
    );

    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual(['cli']);
  });

  it('only reports kinds whose sessions are hidden from the target client', async () => {
    await markSessionImportHint(docs, bootstrap, 'cli', ['cli']);

    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual(['cli']);
    expect(await readSessionImportHint(docs, bootstrap, 'vscode')).toEqual(['cli']);
    expect(await readSessionImportHint(docs, bootstrap, 'cli')).toEqual([]);
  });

  it('writes the hint under cache and coalesces concurrent marks into a single write', async () => {
    const setSpy = vi.spyOn(docs, 'set');
    await Promise.all([
      markSessionImportHint(docs, bootstrap, 'cli', ['cli']),
      markSessionImportHint(docs, bootstrap, 'cli', ['cli']),
      markSessionImportHint(docs, bootstrap, 'cli', ['cli']),
    ]);

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(hintPath, 'utf8'))).toEqual({
      version: 1,
      client_kinds: ['cli'],
    });
  });

  it.each([
    ['a kind that is not importable', 'vscode', ['vscode']],
    ['an unknown kind', undefined, ['cli']],
    ['a session visible to every client', 'cli', ['desktop', 'cli', 'vscode', 'acp']],
    ['a session without visibility', 'cli', undefined],
  ] as const)('does not mark %s', async (_label, clientKind, visibility) => {
    const setSpy = vi.spyOn(docs, 'set');
    await markSessionImportHint(docs, bootstrap, clientKind, visibility);

    expect(setSpy).not.toHaveBeenCalled();
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);
  });

  it('does not rewrite the hint when the kind is already recorded on disk', async () => {
    await markSessionImportHint(docs, bootstrap, 'cli', ['cli']);
    const past = new Date('2020-01-01T00:00:00.000Z');
    await utimes(hintPath, past, past);
    const before = (await stat(hintPath)).mtimeMs;

    const freshDocs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
    const setSpy = vi.spyOn(freshDocs, 'set');
    await markSessionImportHint(freshDocs, bootstrap, 'cli', ['cli']);
    await markSessionImportHint(freshDocs, bootstrap, 'cli', ['cli']);

    expect(setSpy).not.toHaveBeenCalled();
    expect((await stat(hintPath)).mtimeMs).toBe(before);
  });

  it('swallows write failures and allows a later attempt to retry', async () => {
    const originalSet = docs.set.bind(docs);
    const setSpy = vi
      .spyOn(docs, 'set')
      .mockRejectedValueOnce(new Error('disk full'))
      .mockImplementationOnce(originalSet);

    await expect(markSessionImportHint(docs, bootstrap, 'cli', ['cli'])).resolves.toBeUndefined();
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual([]);

    await markSessionImportHint(docs, bootstrap, 'cli', ['cli']);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(await readSessionImportHint(docs, bootstrap, 'desktop')).toEqual(['cli']);
  });
});
