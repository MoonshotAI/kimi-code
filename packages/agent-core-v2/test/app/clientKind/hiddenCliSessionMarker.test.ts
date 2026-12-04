import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HIDDEN_CLI_SESSIONS_MARKER_KEY,
  hasHiddenCliSessions,
  markHiddenCliSession,
} from '#/app/clientKind/hiddenCliSessionMarker';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';

describe('hiddenCliSessionMarker', () => {
  let homeDir: string;
  let markerPath: string;
  let docs: JsonAtomicDocumentStore;
  const bootstrap = { scope: (name: string) => name };

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-hidden-cli-marker-'));
    markerPath = join(homeDir, 'cache', HIDDEN_CLI_SESSIONS_MARKER_KEY);
    docs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('returns false when the marker is missing, malformed, or from another version', async () => {
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(false);

    await mkdir(join(homeDir, 'cache'), { recursive: true });
    await writeFile(markerPath, '{broken', 'utf8');
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(false);

    await writeFile(markerPath, JSON.stringify({ version: 0, has_hidden_cli_sessions: true }), 'utf8');
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(false);

    await writeFile(markerPath, JSON.stringify({ version: 1, has_hidden_cli_sessions: false }), 'utf8');
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(false);
  });

  it('writes the marker under cache and coalesces concurrent marks into a single write', async () => {
    const setSpy = vi.spyOn(docs, 'set');
    await Promise.all([
      markHiddenCliSession(docs, bootstrap),
      markHiddenCliSession(docs, bootstrap),
      markHiddenCliSession(docs, bootstrap),
    ]);

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await readFile(markerPath, 'utf8'))).toEqual({
      version: 1,
      has_hidden_cli_sessions: true,
    });
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(true);
  });

  it('does not rewrite the marker when it is already set on disk', async () => {
    await markHiddenCliSession(docs, bootstrap);
    const past = new Date('2020-01-01T00:00:00.000Z');
    await utimes(markerPath, past, past);
    const before = (await stat(markerPath)).mtimeMs;

    const freshDocs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
    const setSpy = vi.spyOn(freshDocs, 'set');
    await markHiddenCliSession(freshDocs, bootstrap);
    await markHiddenCliSession(freshDocs, bootstrap);

    expect(setSpy).not.toHaveBeenCalled();
    expect((await stat(markerPath)).mtimeMs).toBe(before);
  });

  it('swallows write failures and allows a later attempt to retry', async () => {
    const originalSet = docs.set.bind(docs);
    const setSpy = vi
      .spyOn(docs, 'set')
      .mockRejectedValueOnce(new Error('disk full'))
      .mockImplementationOnce(originalSet);

    await expect(markHiddenCliSession(docs, bootstrap)).resolves.toBeUndefined();
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(false);

    await markHiddenCliSession(docs, bootstrap);
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(await hasHiddenCliSessions(docs, bootstrap)).toBe(true);
  });
});
