import { execFileSync } from 'node:child_process';
import { Error2, ErrorCodes, IEnvironmentService, ISessionContext, ISessionManager, IProjectInstanceManager, ProjectFsService, getLiveSessionById } from '@moonshot-ai/agent-core-v2';
import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { IProjectPermissionRulesService } from '@moonshot-ai/agent-core-v2/features/permission/agent/permissionRules/projectPermissionRules';
import { IProjectPersistence } from '@moonshot-ai/agent-core-v2/app/project/projectPersistence';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, sep } from 'node:path';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostFsService';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { FakeEnvironment } from '@moonshot-ai/agent-core-v2/environment/fakeEnvironment';
import type { EnvironmentCapability } from '@moonshot-ai/agent-core-v2/environment/environment';
import { createGitRepository, createGitWorktree, gitOutput, programStandIn, removeDirectory, shortPathOf, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { ErrorCode } from '../src/protocol/error-codes';
import { sendMappedError } from '../src/routes/fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { authHeaders } from './helpers/auth';
import { fakeModelCatalog } from './helpers/fakeModelCatalog';
import { settleSessionIndexReadModel } from './helpers/readModel';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
  details?: unknown;
}

interface FsEntryWire {
  path: string;
  name: string;
  kind: string;
  size?: number;
  modified_at: string;
  etag?: string;
  mime?: string;
  is_directory?: boolean;
}

const ACCESS_DENIED = process.platform === 'win32' ? 'EPERM' : 'EACCES';

async function denyAccess(path: string): Promise<() => Promise<void>> {
  if (process.platform !== 'win32') {
    const { mode } = await stat(path);
    await chmod(path, 0o000);
    return () => chmod(path, mode);
  }
  const user = execFileSync('whoami', { encoding: 'utf8' }).trim();
  execFileSync('icacls', [path, '/deny', `${user}:(RX)`]);
  return async () => {
    execFileSync('icacls', [path, '/remove:d', user]);
  };
}

const directoryLinkTypes = process.platform === 'win32' ? (['dir', 'junction'] as const) : (['dir'] as const);

describe('server-v2 /api/v1 fs routes', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let work: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-home-'));
    vi.stubEnv('KIMI_CODE_HOME', home);
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds: [[IProviderCatalogService, fakeModelCatalog()]],
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(async () => {
    vi.stubEnv('KIMI_CODE_HOME', home);
    work = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-work-'));
  });

  afterEach(async () => {
    if (work !== undefined) {
      await removeDirectory(work);
      work = undefined;
    }
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeDirectory(home);
      home = undefined;
    }
  });

  function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  async function createWorkspaceSession(root: string, additionalDirs: string[]): Promise<string> {
    const workspaceRes = await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ root, additional_dirs: additionalDirs }),
    } as never);
    const workspace = (await workspaceRes.json()) as Envelope<{ id: string }>;
    expect(workspace.code).toBe(0);
    const sessionRes = await fetch(`${base}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ workspace_id: workspace.data.id }),
    } as never);
    const session = (await sessionRes.json()) as Envelope<{ id: string }>;
    expect(session.code).toBe(0);
    return session.data.id;
  }

  async function createSession(): Promise<string> {
    const res = await fetch(`${base}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ metadata: { cwd: work as string } }),
    } as never);
    const body = (await res.json()) as Envelope<{ id: string }>;
    expect(body.code).toBe(0);
    return body.data.id;
  }

  async function postFs<T>(id: string, action: string, body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}/api/v1/sessions/${id}/fs:${action}`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  it('serves fs actions from a local session workspace', async () => {
    await writeFile(join(work!, 'a.txt'), 'hello');
    const id = await createSession();
    const res = await fetch(`${base}/api/v1/sessions/${id}/fs:stat`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ path: 'a.txt' }),
    } as never);
    const body = (await res.json()) as Envelope<FsEntryWire>;
    expect(body.code).toBe(0);
    expect(body.data.name).toBe('a.txt');
  });

  it('fs:stat returns a file entry with the protocol shape', async () => {
    await writeFile(join(work!, 'a.txt'), 'hello');
    const id = await createSession();
    const body = await postFs<FsEntryWire>(id, 'stat', { path: 'a.txt' });
    expect(body.code).toBe(0);
    expect(body.data.name).toBe('a.txt');
    expect(body.data.kind).toBe('file');
    expect(body.data.size).toBe(5);
    expect(typeof body.data.modified_at).toBe('string');
    expect(typeof body.data.etag).toBe('string');
  });

  it('fs:stat maps a missing path to FS_PATH_NOT_FOUND', async () => {
    const id = await createSession();
    const body = await postFs<null>(id, 'stat', { path: 'nope.txt' });
    expect(body.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  });

  it('fs:read returns utf-8 content', async () => {
    await writeFile(join(work!, 'a.txt'), 'hello world');
    const id = await createSession();
    const body = await postFs<{ content: string; encoding: string; size: number }>(
      id,
      'read',
      { path: 'a.txt' },
    );
    expect(body.code).toBe(0);
    expect(body.data.content).toBe('hello world');
    expect(body.data.encoding).toBe('utf-8');
    expect(body.data.size).toBe(11);
  });

  it.each([
    {
      name: 'keeps a plain ASCII filename compatible',
      posixOnly: false,
      filename: 'plain report.pdf',
      directory: 'docs',
      mime: 'application/pdf',
      fallback: 'plain report.pdf',
      encoded: undefined,
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]),
    },
    {
      name: 'downloads a Unicode PDF from a Unicode directory',
      posixOnly: false,
      filename: '报告 （终版） 😀.pdf',
      directory: '分析数据/归档',
      mime: 'application/pdf',
      fallback: '__ ____ __.pdf',
      encoded: encodeURIComponent('报告 （终版） 😀.pdf'),
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]),
    },
    {
      name: 'downloads a Unicode PNG with full-width punctuation and an emoji',
      posixOnly: false,
      filename: '趋势图 （全角） 😀.png',
      directory: '分析数据/stat',
      mime: 'image/png',
      fallback: '___ ____ __.png',
      encoded: encodeURIComponent('趋势图 （全角） 😀.png'),
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
    {
      name: 'escapes quotes and backslashes',
      posixOnly: true,
      filename: 'quote"back\\slash.png',
      directory: 'docs',
      mime: 'image/png',
      fallback: 'quote\\"back\\\\slash.png',
      encoded: 'quote%22back%5Cslash.png',
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
    {
      name: 'removes CR and LF from the plain filename parameter',
      posixOnly: true,
      filename: 'line\r\nbreak.pdf',
      directory: 'docs',
      mime: 'application/pdf',
      fallback: 'line__break.pdf',
      encoded: 'line%0D%0Abreak.pdf',
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]),
    },
  ].filter(({ posixOnly }) => !posixOnly || process.platform !== 'win32'))('$name', async ({ filename, directory, mime, fallback, encoded, bytes }) => {
    const relative = `${directory}/${filename}`;
    await mkdir(join(work!, directory), { recursive: true });
    await writeFile(join(work!, relative), bytes);
    const id = await createSession();
    const path = relative.split('/').map(encodeURIComponent).join('/');
    const response = await fetch(`${base}/api/v1/sessions/${id}/fs/${path}:download?allow_external_symlinks=true`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(mime);
    const disposition = response.headers.get('content-disposition') ?? '';
    const filenameStar = encoded === undefined ? '' : `; filename*=UTF-8''${encoded}`;
    expect(disposition).toBe(`attachment; filename="${fallback}"${filenameStar}`);
    expect(disposition).toMatch(/^[\u0020-\u007E]+$/);
    expect(disposition).not.toContain('\r');
    expect(disposition).not.toContain('\n');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it('returns HTTP errors instead of file content for failed downloads', async () => {
    const id = await createSession();
    const missing = await fetch(`${base}/api/v1/sessions/${id}/fs/missing.png:download`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    const missingBody = (await missing.json()) as Envelope<null>;
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/json');
    expect(missingBody.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);

    const directory = await fetch(`${base}/api/v1/sessions/${id}/fs/:download`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    const directoryBody = (await directory.json()) as Envelope<null>;
    expect(directory.status).toBe(400);
    expect(directoryBody.code).toBe(ErrorCode.VALIDATION_FAILED);

    const invalidQuery = await fetch(`${base}/api/v1/sessions/${id}/fs/missing.png:download?allow_external_symlinks=invalid`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    const invalidQueryBody = (await invalidQuery.json()) as Envelope<null>;
    expect(invalidQuery.status).toBe(400);
    expect(invalidQueryBody.code).toBe(ErrorCode.VALIDATION_FAILED);

    const missingSession = await fetch(`${base}/api/v1/sessions/s_missing/fs/missing.png:download`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    const missingSessionBody = (await missingSession.json()) as Envelope<null>;
    expect(missingSession.status).toBe(404);
    expect(missingSessionBody.code).toBe(ErrorCode.SESSION_NOT_FOUND);

    let status = 0;
    let body: Envelope<null> | undefined;
    sendMappedError({
      code(value: number) {
        status = value;
        return this;
      },
      send(payload: unknown) {
        body = payload as Envelope<null>;
      },
    } as never, { id: 'req_config' }, new Error2(ErrorCodes.CONFIG_INVALID, 'invalid workspace config'), true);
    expect(status).toBe(400);
    expect(body?.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('serves fs actions and downloads from the environment the session was created on', async () => {
    await writeFile(join(work!, 'selected.txt'), 'local');
    const remote = await realpath(await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-remote-')));
    await writeFile(join(remote, 'selected.txt'), 'remote');
    const provider = await server!.core.accessor.get(IEnvironmentService).addProvider({
      id: 'remote-session-provider',
      attach: async (host) => {
        const environment = Object.assign(
          new FakeEnvironment(
            { environmentId: 'remote-session', generation: 'remote-generation' },
            { capabilities: ['fs', 'process'], pathClass: process.platform === 'win32' ? 'win32' : 'posix' },
          ),
          { fs: new HostFileSystem(), process: new HostProcessService() },
        );
        const registration = host.registerEnvironment(environment);
        return { dispose: () => registration.remove() };
      },
    });
    try {
      const handle = await (server as RunningServer).core.accessor.get(ISessionManager).create({
        workDir: work as string,
        environmentId: 'remote-session',
        environmentCwd: remote,
      });
      const sessionId = handle.accessor.get(ISessionContext).sessionId;
      const body = await postFs<{ content: string }>(sessionId, 'read', { path: 'selected.txt' });
      expect(body.code).toBe(0);
      expect(body.data.content).toBe('remote');
      const download = await fetch(`${base}/api/v1/sessions/${sessionId}/fs/selected.txt:download`, {
        headers: authHeaders(server as RunningServer),
      } as never);
      expect(await download.text()).toBe('remote');
      const opened = await postFs<null>(sessionId, 'reveal', { path: 'selected.txt' });
      expect(opened.code).not.toBe(0);
    } finally {
      await provider.dispose();
      await rm(remote, { recursive: true, force: true });
    }
  });

  it('fs:read maps a directory to FS_IS_DIRECTORY', async () => {
    const id = await createSession();
    const body = await postFs<null>(id, 'read', { path: '.' });
    expect(body.code).toBe(ErrorCode.FS_IS_DIRECTORY);
  });

  it('fs:read maps a permission-denied host error to FS_PERMISSION_DENIED', async () => {
    if (process.getuid?.() === 0) return;
    const file = join(work!, 'locked.txt');
    await writeFile(file, 'secret');
    const allowAccess = await denyAccess(file);
    try {
      await expect(readFile(file)).rejects.toMatchObject({ code: ACCESS_DENIED });
      const id = await createSession();
      const body = await postFs<null>(id, 'read', { path: 'locked.txt' });
      expect(body.code).toBe(ErrorCode.FS_PERMISSION_DENIED);
    } finally {
      await allowAccess();
    }
  });

  it('fs:list returns items', async () => {
    await writeFile(join(work!, 'a.txt'), '');
    await writeFile(join(work!, 'b.txt'), '');
    const id = await createSession();
    const body = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {});
    expect(body.code).toBe(0);
    const names = body.data.items.map((i) => i.name).toSorted();
    expect(names).toEqual(['a.txt', 'b.txt']);
    expect(body.data.truncated).toBe(false);
  });

  it.each(directoryLinkTypes)('fs:list expands in-workspace symlink directories and keeps outside links closed (%s link)', async (type) => {
    await mkdir(join(work!, 'real/nested'), { recursive: true });
    await writeFile(join(work!, 'real/nested/inside.txt'), '');
    await symlink(join(work!, 'real'), join(work!, 'link'), type);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-outside-'));
    await writeFile(join(outside, 'secret.txt'), '');
    await symlink(outside, join(work!, 'outside-link'), type);
    try {
      const id = await createSession();
      const recursive = await postFs<{
        items: FsEntryWire[];
        truncated: boolean;
        children_by_path?: Record<string, FsEntryWire[]>;
      }>(id, 'list', { depth: 2 });
      expect(recursive.code).toBe(0);
      expect(recursive.data.items.find((i) => i.path === 'link')).toMatchObject({
        kind: 'symlink',
        is_directory: true,
      });
      expect(recursive.data.children_by_path?.['link']?.map((i) => i.name)).toContain('nested');
      expect(
        recursive.data.items.find((i) => i.path === 'outside-link')?.is_directory,
      ).toBeUndefined();

      const direct = await postFs<{ items: FsEntryWire[] }>(id, 'list', { path: 'link' });
      expect(direct.code).toBe(0);
      expect(direct.data.items.map((i) => i.name)).toEqual(['nested']);

      const escaped = await postFs<null>(id, 'list', { path: 'outside-link' });
      expect(escaped.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);

      const allowed = await postFs<{
        items: FsEntryWire[];
        children_by_path?: Record<string, FsEntryWire[]>;
      }>(id, 'list', { depth: 2, allow_external_symlinks: true });
      expect(allowed.code).toBe(0);
      expect(allowed.data.items.find((i) => i.path === 'outside-link')).toMatchObject({
        kind: 'symlink',
        is_directory: true,
      });
      expect(allowed.data.children_by_path?.['outside-link']?.map((i) => i.name)).toEqual([
        'secret.txt',
      ]);

      const allowedDirect = await postFs<{ items: FsEntryWire[] }>(id, 'list', {
        path: 'outside-link',
        allow_external_symlinks: true,
      });
      expect(allowedDirect.data.items.map((i) => i.name)).toEqual(['secret.txt']);

      const allowedRead = await postFs<{ content: string }>(id, 'read', {
        path: 'outside-link/secret.txt',
        allow_external_symlinks: true,
      });
      expect(allowedRead.code).toBe(0);
      expect(allowedRead.data.content).toBe('');

      const allowedDownload = await fetch(
        `${base}/api/v1/sessions/${id}/fs/outside-link/secret.txt:download?allow_external_symlinks=true`,
        { headers: authHeaders(server as RunningServer) } as never,
      );
      expect(allowedDownload.status).toBe(200);
      expect(await allowedDownload.text()).toBe('');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('fs:list keeps gitignored paths hidden unless allowed via allow_ignored_globs', async () => {
    await writeFile(join(work!, '.gitignore'), 'ignored-dir/\n.tmp/\n');
    await mkdir(join(work!, 'ignored-dir'));
    await mkdir(join(work!, '.tmp'));
    await writeFile(join(work!, '.tmp/keep.txt'), '');
    await writeFile(join(work!, 'visible.txt'), '');
    const id = await createSession();

    const filtered = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {});
    const filteredNames = filtered.data.items.map((i) => i.name);
    expect(filteredNames).not.toContain('ignored-dir');
    expect(filteredNames).not.toContain('.tmp');
    expect(filteredNames).toContain('visible.txt');

    const allowed = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      show_hidden: true,
      allow_ignored_globs: ['ignored-dir', '.tmp', '.tmp/**'],
    });
    const allowedNames = allowed.data.items.map((i) => i.name);
    expect(allowedNames).toContain('ignored-dir');
    expect(allowedNames).toContain('.tmp');
    expect(allowedNames).toContain('visible.txt');

    const children = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      path: '.tmp',
      show_hidden: true,
      allow_ignored_globs: ['.tmp', '.tmp/**'],
    });
    expect(children.data.items.map((i) => i.name)).toContain('keep.txt');
  });

  it('fs:list traverses ignored ancestor directories of allowed matches', async () => {
    await writeFile(join(work!, '.gitignore'), 'ignored-dir/\n');
    await mkdir(join(work!, 'ignored-dir/nested'), { recursive: true });
    await writeFile(join(work!, 'ignored-dir/nested/keep.txt'), '');
    await writeFile(join(work!, 'ignored-dir/drop.txt'), '');
    await writeFile(join(work!, 'visible.txt'), '');
    const id = await createSession();
    const globs = ['ignored-dir/nested/keep.txt'];

    const root = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      allow_ignored_globs: globs,
    });
    const rootNames = root.data.items.map((i) => i.name);
    expect(rootNames).toContain('ignored-dir');
    expect(rootNames).toContain('visible.txt');

    const mid = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      path: 'ignored-dir',
      allow_ignored_globs: globs,
    });
    expect(mid.data.items.map((i) => i.name)).toEqual(['nested']);

    const leaf = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      path: 'ignored-dir/nested',
      allow_ignored_globs: globs,
    });
    expect(leaf.data.items.map((i) => i.name)).toEqual(['keep.txt']);

    const recursive = await postFs<{
      items: FsEntryWire[];
      truncated: boolean;
      children_by_path?: Record<string, FsEntryWire[]>;
    }>(id, 'list', { depth: 3, allow_ignored_globs: globs });
    const descendants = Object.values(recursive.data.children_by_path ?? {})
      .flat()
      .map((i) => i.path);
    expect(descendants).toContain('ignored-dir/nested');
    expect(descendants).toContain('ignored-dir/nested/keep.txt');
    expect(descendants).not.toContain('ignored-dir/drop.txt');
  });

  it('fs:list does not surface a non-directory prefix of an allowed glob', async () => {
    await writeFile(join(work!, '.gitignore'), 'data.bin\n');
    await writeFile(join(work!, 'data.bin'), '');
    const id = await createSession();

    const body = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      allow_ignored_globs: ['data.bin/keep.txt'],
    });
    expect(body.data.items.map((i) => i.name)).not.toContain('data.bin');
  });

  it('fs:list traverses ignored ancestors across wildcard glob segments', async () => {
    await writeFile(join(work!, '.gitignore'), 'ignored-a/\nignored-b/\nignored-dir/\nother-dir/\n');
    await mkdir(join(work!, 'ignored-a'), { recursive: true });
    await mkdir(join(work!, 'ignored-b'), { recursive: true });
    await mkdir(join(work!, 'ignored-dir/sub'), { recursive: true });
    await mkdir(join(work!, 'other-dir'), { recursive: true });
    await writeFile(join(work!, 'ignored-a/keep.txt'), '');
    await writeFile(join(work!, 'ignored-b/drop.txt'), '');
    await writeFile(join(work!, 'ignored-dir/sub/keep.txt'), '');
    await writeFile(join(work!, 'ignored-dir/sub/notkeep.txt'), '');
    await writeFile(join(work!, 'ignored-dir/drop.txt'), '');
    await writeFile(join(work!, 'other-dir/drop.txt'), '');
    const id = await createSession();

    const wildcard = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      allow_ignored_globs: ['ignored-*/keep.txt'],
    });
    const wildcardNames = wildcard.data.items.map((i) => i.name);
    expect(wildcardNames).toContain('ignored-a');
    expect(wildcardNames).not.toContain('ignored-b');
    expect(wildcardNames).not.toContain('other-dir');

    const mid = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      path: 'ignored-dir',
      allow_ignored_globs: ['ignored-dir/**/keep.txt'],
    });
    expect(mid.data.items.map((i) => i.name)).toEqual(['sub']);

    const leaf = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      path: 'ignored-dir/sub',
      allow_ignored_globs: ['ignored-dir/**/keep.txt'],
    });
    expect(leaf.data.items.map((i) => i.name)).toEqual(['keep.txt']);

    const brace = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      allow_ignored_globs: ['{ignored-a/keep.txt,other}'],
    });
    const braceNames = brace.data.items.map((i) => i.name);
    expect(braceNames).toContain('ignored-a');
    expect(braceNames).not.toContain('ignored-b');
  });

  it('fs:list tolerates empty glob patterns', async () => {
    await writeFile(join(work!, 'a.txt'), '');
    const id = await createSession();
    const body = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', {
      exclude_globs: [''],
      allow_ignored_globs: [''],
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.name)).toContain('a.txt');
  });

  it('fs:mkdir creates a directory and rejects duplicates', async () => {
    const id = await createSession();
    const created = await postFs<FsEntryWire>(id, 'mkdir', { path: 'sub' });
    expect(created.code).toBe(0);
    expect(created.data.kind).toBe('directory');

    const dup = await postFs<null>(id, 'mkdir', { path: 'sub' });
    expect(dup.code).toBe(ErrorCode.FS_ALREADY_EXISTS);
  });

  it('fs:stat_many returns null for missing paths', async () => {
    await writeFile(join(work!, 'a.txt'), 'hi');
    const id = await createSession();
    const body = await postFs<{ entries: Record<string, FsEntryWire | null> }>(
      id,
      'stat_many',
      { paths: ['a.txt', 'missing.txt'] },
    );
    expect(body.code).toBe(0);
    expect(body.data.entries['a.txt']?.kind).toBe('file');
    expect(body.data.entries['missing.txt']).toBeNull();
  });

  it('fs:search groups ignored files after ordinary matches by default and when requested', async () => {
    await writeFile(join(work!, '.gitignore'), 'alpha-ignored.ts\n');
    await writeFile(join(work!, 'alpha.ts'), '');
    await writeFile(join(work!, 'alpha-ignored.ts'), '');
    await writeFile(join(work!, 'beta.ts'), '');
    const id = await createSession();
    const included = await postFs<{ items: { path: string }[]; truncated: boolean }>(
      id,
      'search',
      { query: 'alpha' },
    );
    expect(included.code).toBe(0);
    expect(included.data.items.map((i) => i.path)).toEqual(['alpha.ts', 'alpha-ignored.ts']);

    const explicitlyIncluded = await postFs<{ items: { path: string }[]; truncated: boolean }>(
      id,
      'search',
      { query: 'alpha', follow_gitignore: false },
    );
    expect(explicitlyIncluded.code).toBe(0);
    expect(explicitlyIncluded.data.items.map((i) => i.path)).toEqual(['alpha.ts', 'alpha-ignored.ts']);

    const filtered = await postFs<{ items: { path: string }[]; truncated: boolean }>(
      id,
      'search',
      { query: 'alpha', follow_gitignore: true },
    );
    expect(filtered.code).toBe(0);
    expect(filtered.data.items.map((i) => i.path)).toEqual(['alpha.ts']);
  });

  it('fs:search resolves a registered workspace id when no session exists', async () => {
    await writeFile(join(work!, 'gamma.ts'), '');
    const res = await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ root: work }),
    } as never);
    const created = (await res.json()) as Envelope<{ id: string }>;
    expect(created.code).toBe(0);
    const body = await postFs<{ items: { path: string }[]; truncated: boolean }>(
      created.data.id,
      'search',
      { query: 'gamma' },
    );
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('gamma.ts');
  });

  it('fs:search resolves an unregistered workspace root path', async () => {
    await writeFile(join(work!, 'delta.ts'), '');
    const body = await postFs<{ items: { path: string }[]; truncated: boolean }>(
      encodeURIComponent(work!),
      'search',
      { query: 'delta' },
    );
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('delta.ts');
  });

  it('fs:search still maps an unknown ref to SESSION_NOT_FOUND', async () => {
    const body = await postFs<null>('does-not-exist', 'search', { query: 'x' });
    expect(body.code).toBe(ErrorCode.SESSION_NOT_FOUND);
  });

  it('searches without starting an rg or fd that lies in the project folder', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-started-'));
    onTestFinished(() => removeDirectory(outside));
    const started = join(outside, 'started.txt');
    for (const name of ['rg', 'fd', 'fdfind']) {
      await programStandIn(work!, name, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(started)}, '${name}\\n');`);
    }
    await writeFile(join(work!, 'notes.txt'), 'a needle here');
    const id = await createSession();

    const found = await postFs<{ files: Array<{ path: string }> }>(id, 'grep', { pattern: 'needle here' });
    const suggestion = await fetch(`${base}/api/v1/fs:suggest`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ roots: [work], query: 'notes' }),
    } as never);
    const suggested = (await suggestion.json()) as Envelope<{ items: Array<{ path: string }> }>;

    expect(found.data.files.map((file) => file.path)).toEqual(['notes.txt']);
    expect(suggested.data.items.map((item) => item.path)).toContain('notes.txt');
    await expect(readFile(started, 'utf8')).rejects.toThrow('ENOENT');
  }, 60_000);

  it('fs:grep finds matching lines', async () => {
    await writeFile(join(work!, 'a.txt'), 'hello world\nfoo bar\n');
    const id = await createSession();
    const body = await postFs<{ files: { path: string; matches: unknown[] }[] }>(
      id,
      'grep',
      { pattern: 'hello' },
    );
    expect(body.code).toBe(0);
    expect(body.data.files.length).toBeGreaterThanOrEqual(1);
  });

  it('fs:git_status maps a non-git workspace to FS_GIT_UNAVAILABLE', async () => {
    const id = await createSession();
    const body = await postFs<null>(id, 'git_status', {});
    expect(body.code).toBe(ErrorCode.FS_GIT_UNAVAILABLE);
    expect(body.details).toEqual({ reason: 'not_a_repository' });
  });

  it('fs:git_status keeps the code and names the reason when git cannot read the repository', async () => {
    git(work!, 'init', '-b', 'main');
    await writeFile(join(work!, 'a.txt'), 'one\n');
    git(work!, 'add', '-A');
    await writeFile(join(work!, '.git', 'index'), 'broken');
    const id = await createSession();
    const body = await postFs<null>(id, 'git_status', {});
    expect(body.code).toBe(ErrorCode.FS_GIT_UNAVAILABLE);
    expect(body.details).toEqual({ reason: 'git_failed' });
  });

  it.runIf(process.platform === 'win32')('fs:git_status runs the installed Git in a folder that holds its own git.exe', async () => {
    git(work!, 'init', '-b', 'main');
    await copyFile(join(process.env['SystemRoot']!, 'System32', 'hostname.exe'), join(work!, 'git.exe'));
    const id = await createWorkspaceSession(work!, []);

    const status = await postFs<{ branch: string; entries: Record<string, string> }>(id, 'git_status', { root: work, include_untracked: true });

    expect(status.code).toBe(0);
    expect(status.data.branch).toBe('main');
    expect(status.data.entries).toEqual({ 'git.exe': 'untracked' });
  }, 20000);

  it('fs:git_status selects and scopes an additional root', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      for (const [cwd, name] of [[work!, 'main.txt'], [extra, 'extra.txt']] as const) {
        git(cwd, 'init', '-b', 'main');
        git(cwd, 'config', 'user.email', 'test@example.com');
        git(cwd, 'config', 'user.name', 'Test');
        await writeFile(join(cwd, name), 'one\n');
        git(cwd, 'add', '-A');
        git(cwd, 'commit', '-m', 'init');
        await writeFile(join(cwd, name), 'one\ntwo\n');
      }
      const id = await createWorkspaceSession(work!, [extra]);

      const primary = await postFs<{ branch: string; entries: Record<string, string>; additions: number }>(id, 'git_status', { root: work });
      const additional = await postFs<{ branch: string; entries: Record<string, string>; additions: number }>(id, 'git_status', { root: extra, include_pull_request: false });
      const pullRequest = await postFs<null>(id, 'pull_request', { root: extra });
      const batch = await postFs<{ results: Record<string, { entries: Record<string, string> }> }>(id, 'git_status:batch', { roots: [work, extra], include_pull_request: false });
      const prBatch = await postFs<{ results: Record<string, null> }>(id, 'pull_request:batch', { roots: [work, extra] });
      const additionalDiff = await postFs<{ path: string; diff: string }>(id, 'diff', { root: extra, path: 'extra.txt' });
      const fileRoot = await postFs<null>(id, 'git_status', { root: 'main.txt' });
      const outside = await postFs<null>(id, 'git_status', { root: tmpdir() });

      expect(primary.code).toBe(0);
      expect(primary.data.entries).toEqual({ 'main.txt': 'modified' });
      expect(primary.data.additions).toBe(1);
      expect(additional.code).toBe(0);
      expect(additional.data.branch).toBe('main');
      expect(additional.data.entries).toEqual({ 'extra.txt': 'modified' });
      expect(additional.data.additions).toBe(1);
      expect(pullRequest.code).toBe(0);
      expect(pullRequest.data).toBeNull();
      expect(batch.code).toBe(0);
      expect(batch.data.results[work!]?.entries).toEqual({ 'main.txt': 'modified' });
      expect(batch.data.results[extra]?.entries).toEqual({ 'extra.txt': 'modified' });
      expect(prBatch.code).toBe(0);
      expect(prBatch.data.results).toEqual({ [work!]: null, [extra]: null });
      expect(additionalDiff.code).toBe(0);
      expect(additionalDiff.data.path).toBe('extra.txt');
      expect(additionalDiff.data.diff).toContain('+two');
      expect(fileRoot.code).toBe(ErrorCode.FS_GIT_UNAVAILABLE);
      expect(outside.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  }, 20000);

  it('fs:git_status reports the head, untracked additions and the pull request lookup outcome', async () => {
    const fakeBin = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fake-gh-'));
    const filename = process.platform === 'win32' ? 'gh.cmd' : 'gh';
    const script = process.platform === 'win32'
      ? '@echo off\r\necho no pull requests found for branch "main" >&2\r\nexit /b 1\r\n'
      : `#!/bin/sh\necho 'no pull requests found for branch "main"' >&2\nexit 1\n`;
    await writeFile(join(fakeBin, filename), script, {
      mode: 0o755,
    });
    vi.stubEnv('PATH', `${fakeBin}${delimiter}${process.env['PATH'] ?? ''}`);
    onTestFinished(async () => {
      await rm(fakeBin, { recursive: true, force: true });
    });
    await createGitRepository(work!, { files: { 'main.txt': 'one\n' } });
    await writeFile(join(work!, 'fresh.txt'), 'one\ntwo\n');
    const id = await createSession();

    const status = await postFs<{
      head?: string;
      detached?: boolean;
      upstream?: string;
      additions: number;
      pullRequest: null;
      pull_request_status?: string;
      stats_error?: string;
    }>(id, 'git_status', { include_untracked: true });
    const tracked = await postFs<{ additions: number }>(id, 'git_status', {});
    const batch = await postFs<{ results: Record<string, { additions: number }> }>(id, 'git_status:batch', {
      roots: [work],
      include_untracked: true,
    });
    const pullRequest = await postFs<null>(id, 'pull_request', {});
    const prBatch = await postFs<{
      results: Record<string, null>;
      statuses: Record<string, { pull_request_status: string }>;
    }>(id, 'pull_request:batch', { roots: [work] });

    expect(status.code).toBe(0);
    expect(status.data.head).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work! }).toString().trim().slice(0, 7));
    expect(status.data.detached).toBe(false);
    expect(status.data.upstream).toBeUndefined();
    expect(status.data.additions).toBe(2);
    expect(tracked.data.additions).toBe(0);
    expect(batch.data.results[work!]?.additions).toBe(2);
    expect(status.data.stats_error).toBeUndefined();
    expect(status.data.pullRequest).toBeNull();
    expect(status.data.pull_request_status).toBe('none');
    expect(pullRequest.code).toBe(0);
    expect(pullRequest.data).toBeNull();
    expect(pullRequest.details).toEqual({ pull_request_status: status.data.pull_request_status });
    expect(prBatch.data.results).toEqual({ [work!]: null });
    expect(prBatch.data.statuses).toEqual({
      [work!]: { pull_request_status: status.data.pull_request_status },
    });
  }, 20000);

  it('serves read-only changes review details, revision file lists and scoped diffs on demand', async () => {
    await createGitRepository(work!, { files: { 'a.txt': 'one\ntwo\nthree\n' } });
    git(work!, 'branch', 'base-ref');
    git(work!, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(work!, 'a.txt'), 'one\nTWO\nthree\n');
    git(work!, 'add', 'a.txt');
    gitOutput(work!, 'commit', '-m', 'feat: second');
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work! }).toString().trim();

    await writeFile(join(work!, 'a.txt'), 'one\nTWO\nthree\nstaged\n');
    git(work!, 'add', 'a.txt');
    await writeFile(join(work!, 'a.txt'), 'one\nTWO\nthree\nstaged\nunstaged\n');
    const id = await createSession();

    const plain = await postFs<Record<string, unknown>>(id, 'git_status', { include_pull_request: false });
    expect(plain.code).toBe(0);
    expect(plain.data).not.toHaveProperty('files');
    expect(plain.data).not.toHaveProperty('commits');
    expect(plain.data).not.toHaveProperty('refs');
    expect(plain.data).not.toHaveProperty('operation');
    expect(plain.data).not.toHaveProperty('revision');

    const detailed = await postFs<{
      branch: string;
      files?: Array<{ path: string; index_status: string; worktree_status: string; staged_stats?: { additions: number; deletions: number }; unstaged_stats?: { additions: number; deletions: number } }>;
      operation?: unknown;
      commits?: Array<{ sha: string; short_sha: string; subject: string }>;
      refs?: Array<{ name: string; full_name: string; kind: string }>;
    }>(id, 'git_status', {
      include_pull_request: false,
      include_file_details: true,
      include_repo_operation: true,
      commit_limit: 5,
      include_refs: true,
    });
    expect(detailed.code).toBe(0);
    expect(detailed.data.branch).toBe('feature');
    expect(detailed.data.operation).toBeNull();
    expect(detailed.data.files).toEqual([
      {
        path: 'a.txt',
        index_status: 'modified',
        worktree_status: 'modified',
        staged_stats: { additions: 1, deletions: 0 },
        unstaged_stats: { additions: 1, deletions: 0 },
        uncommitted_stats: { additions: 2, deletions: 0 },
      },
    ]);
    expect(detailed.data.commits?.[0]).toMatchObject({ sha: headSha, subject: 'feat: second' });
    expect(detailed.data.refs?.map((ref) => ref.name).toSorted()).toEqual(['base-ref', 'feature', 'main']);

    const commitRevision = await postFs<{
      revision?: { files: Array<{ path: string; index_status: string }>; commit?: { sha: string; subject: string } };
    }>(id, 'git_status', { revision: { scope: 'commit', ref: headSha } });
    expect(commitRevision.code).toBe(0);
    expect(commitRevision.data.revision?.commit).toMatchObject({ sha: headSha, subject: 'feat: second' });
    expect(commitRevision.data.revision?.files).toMatchObject([{ path: 'a.txt', index_status: 'modified' }]);

    const branchRevision = await postFs<{
      revision?: { merge_base?: string; base?: string; files: Array<{ path: string }> };
    }>(id, 'git_status', { revision: { scope: 'branch', base: 'base-ref' } });
    expect(branchRevision.code).toBe(0);
    expect(branchRevision.data.revision?.merge_base).toBe(
      execFileSync('git', ['rev-parse', 'base-ref'], { cwd: work! }).toString().trim(),
    );
    expect(branchRevision.data.revision?.files.map((file) => file.path)).toEqual(['a.txt']);

    const stagedDiff = await postFs<{ diff: string }>(id, 'diff', { path: 'a.txt', scope: 'staged' });
    const unstagedDiff = await postFs<{ diff: string }>(id, 'diff', { path: 'a.txt', scope: 'unstaged' });
    const commitDiff = await postFs<{ diff: string }>(id, 'diff', { path: 'a.txt', scope: 'commit', ref: headSha });
    const branchDiff = await postFs<{ diff: string }>(id, 'diff', { path: 'a.txt', scope: 'branch', base: 'base-ref' });

    expect(stagedDiff.data.diff).toContain('+staged');
    expect(stagedDiff.data.diff).not.toContain('+unstaged');
    expect(unstagedDiff.data.diff).toContain('+unstaged');
    expect(unstagedDiff.data.diff).not.toContain('+staged');
    expect(commitDiff.data.diff).toContain('+TWO');
    expect(commitDiff.data.diff).not.toContain('+staged');
    expect(branchDiff.data.diff).toContain('+TWO');
    expect(branchDiff.data.diff).toContain('+unstaged');
  }, 20000);

  it('tells a directory that no longer exists apart from one that is not a repository', async () => {
    const id = await createSession();
    await mkdir(join(work!, 'plain'));

    const gone = await postFs<null>(id, 'git_status', { root: 'gone' });
    const plain = await postFs<null>(id, 'git_status', { root: 'plain' });
    const batch = await postFs<{ errors: Record<string, { code: number }> }>(id, 'git_status:batch', {
      roots: ['gone', 'plain'],
    });

    expect(gone.code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
    expect(plain.code).toBe(ErrorCode.FS_GIT_UNAVAILABLE);
    expect(batch.data.errors['gone']?.code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
    expect(batch.data.errors['plain']?.code).toBe(ErrorCode.FS_GIT_UNAVAILABLE);

    await rm(work!, { recursive: true, force: true });
    const rootGone = await postFs<null>(id, 'git_status', {});
    const rootGoneBatch = await postFs<{ errors: Record<string, { code: number }> }>(id, 'git_status:batch', {
      roots: [work],
    });
    expect(rootGone.code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
    expect(rootGoneBatch.data.errors[work!]?.code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
  });

  it('serves project additional dirs but not the main checkout to a session pinned in a worktree', async () => {
    const lab = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-worktree-'));
    try {
      const main = join(lab, 'app');
      const worktree = join(lab, 'app-fix');
      const extra = join(lab, 'shared');
      const files = { 'tracked.txt': 'one\n' };
      await createGitWorktree({ main, worktree }, { files });
      await createGitRepository(extra, { files });
      await writeFile(join(extra, 'tracked.txt'), 'one\ntwo\n');
      const headers = authHeaders(server as RunningServer, { 'content-type': 'application/json' });
      const first = (await (await fetch(`${base}/api/v1/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ cwd: main }),
      } as never)).json()) as Envelope<{ workspace_id: string }>;
      expect(first.code).toBe(0);
      const workspaceId = first.data.workspace_id;
      const patched = (await (await fetch(`${base}/api/v1/workspaces/${workspaceId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ additional_dirs: [extra] }),
      } as never)).json()) as Envelope<unknown>;
      expect(patched.code).toBe(0);
      const pinned = (await (await fetch(`${base}/api/v1/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace_id: workspaceId, workspace_root: worktree }),
      } as never)).json()) as Envelope<{ id: string }>;
      expect(pinned.code).toBe(0);
      const id = pinned.data.id;

      const extraList = await postFs<{ items: FsEntryWire[] }>(id, 'list', { path: extra });
      const extraStatus = await postFs<{ results: Record<string, { entries: Record<string, string> }> }>(
        id,
        'git_status:batch',
        { roots: [extra], include_pull_request: false },
      );
      const mainList = await postFs<null>(id, 'list', { path: main });
      const mainStatus = await postFs<{ results: Record<string, unknown>; errors: Record<string, { code: number }> }>(
        id,
        'git_status:batch',
        { roots: [main], include_pull_request: false },
      );
      const ownList = await postFs<{ items: FsEntryWire[] }>(id, 'list', {});

      expect(extraList.code).toBe(0);
      expect(extraList.data.items.map((entry) => entry.name)).toContain('tracked.txt');
      expect(extraStatus.code).toBe(0);
      expect(extraStatus.data.results[extra]?.entries).toEqual({ 'tracked.txt': 'modified' });
      expect(mainList.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect(mainStatus.data.results).toEqual({});
      expect(mainStatus.data.errors[main]?.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect(ownList.code).toBe(0);
      expect(ownList.data.items.map((entry) => entry.name)).toContain('tracked.txt');
    } finally {
      await rm(lab, { recursive: true, force: true });
    }
  }, 20000);

  it('reads and writes project permission rules in the checkout of the session working directory', async () => {
    const lab = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-rules-'));
    try {
      const main = join(lab, 'app');
      const worktree = join(lab, 'app-fix');
      const other = join(lab, 'other');
      const shared = join(other, 'shared');
      const files = { 'tracked.txt': 'one\n' };
      await createGitWorktree({ main, worktree }, { files });
      await createGitRepository(other, { files });
      await mkdir(shared, { recursive: true });
      for (const [root, pattern] of [[main, 'Bash(main)'], [worktree, 'Bash(worktree)'], [other, 'Bash(other)']] as const) {
        await mkdir(join(root, '.kimi-code'), { recursive: true });
        await writeFile(
          join(root, '.kimi-code', 'local.toml'),
          `[permission]\nrules = [{ decision = "deny", pattern = "${pattern}" }]\n`,
        );
      }
      const headers = authHeaders(server as RunningServer, { 'content-type': 'application/json' });
      const post = async <T>(path: string, body: unknown, method = 'POST'): Promise<Envelope<T>> =>
        (await (await fetch(`${base}/api/v1${path}`, { method, headers, body: JSON.stringify(body) } as never)).json()) as Envelope<T>;
      const first = await post<{ workspace_id: string }>('/sessions', { cwd: main });
      const workspaceId = first.data.workspace_id;
      expect((await post(`/workspaces/${workspaceId}`, { additional_dirs: [shared] }, 'PATCH')).code).toBe(0);
      expect((await post(`/workspaces/${workspaceId}/trust`, {})).code).toBe(0);
      const rulesOf = async (id: string) => {
        const rules = getLiveSessionById((server as RunningServer).core.accessor, id)!
          .accessor.get(IProjectPermissionRulesService);
        await rules.ready;
        return rules;
      };
      const createInWorkspace = async (body: Record<string, unknown>) => {
        const created = await post<{ id: string }>('/sessions', { workspace_id: workspaceId, ...body });
        expect(created.code).toBe(0);
        return created.data.id;
      };
      const createPinned = async (pinnedDir: string) => {
        const handle = await (server as RunningServer).core.accessor.get(ISessionManager).create({
          workspaceId,
          workDir: main,
          environmentId: 'local',
          environmentCwd: pinnedDir,
        });
        return handle.accessor.get(ISessionContext).sessionId;
      };

      expect((await rulesOf(await createInWorkspace({}))).rules.map((rule) => rule.pattern)).toEqual(['Bash(main)']);
      expect(
        (await rulesOf(await createInWorkspace({ workspace_root: worktree }))).rules.map((rule) => rule.pattern),
      ).toEqual(['Bash(worktree)']);
      expect(
        (await rulesOf(await createPinned(other))).rules.map((rule) => rule.pattern),
      ).toEqual(['Bash(other)']);
      const sharedRules = await rulesOf(await createPinned(shared));
      expect(sharedRules.rules.map((rule) => rule.pattern)).toEqual(['Bash(other)']);

      await sharedRules.appendRules([{ decision: 'allow', scope: 'project', pattern: 'Read' }]);
      expect(sharedRules.rules.map((rule) => rule.pattern)).toEqual(['Bash(other)', 'Read']);
      expect(await readFile(join(other, '.kimi-code', 'local.toml'), 'utf8')).toContain('Read');
      expect(await readFile(join(main, '.kimi-code', 'local.toml'), 'utf8')).not.toContain('Read');

      const worktreeProject = await post<{ id: string }>('/workspaces', { root: worktree });
      expect((await post(`/workspaces/${worktreeProject.data.id}/trust`, {})).code).toBe(0);
      expect(
        (await rulesOf(await createInWorkspace({ workspace_id: worktreeProject.data.id, workspace_root: main }))).rules
          .map((rule) => rule.pattern),
      ).toEqual(['Bash(main)']);
    } finally {
      await rm(lab, { recursive: true, force: true });
    }
  }, 30000);

  it('rejects an unknown action with VALIDATION_FAILED', async () => {
    const id = await createSession();
    const body = await postFs<null>(id, 'bogus', {});
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it.each([
    { action: 'list', body: { depth: 0 }, path: 'depth' },
    { action: 'list', body: { limit: 1001 }, path: 'limit' },
    { action: 'read', body: {}, path: 'path' },
    { action: 'read', body: { path: 'a.txt', length: 10_485_761 }, path: 'length' },
    { action: 'list_many', body: { paths: [] }, path: 'paths' },
    { action: 'stat', body: { path: '' }, path: 'path' },
    { action: 'stat_many', body: { paths: ['a.txt', ''] }, path: 'paths.1' },
    { action: 'mkdir', body: { path: 'new', recursive: 'yes' }, path: 'recursive' },
    { action: 'search', body: { query: 'a', limit: 0 }, path: 'limit' },
    { action: 'grep', body: { pattern: '' }, path: 'pattern' },
    { action: 'git_status', body: { root: '' }, path: 'root' },
    { action: 'git_status:batch', body: { roots: Array.from({ length: 33 }, (_, index) => `r${index}`) }, path: 'roots' },
    { action: 'pull_request', body: { root: 1 }, path: 'root' },
    { action: 'pull_request:batch', body: {}, path: 'roots' },
    { action: 'diff', body: {}, path: 'path' },
    { action: 'open', body: {}, path: 'path' },
    { action: 'open-in', body: { path: 'a.txt', app_id: 'no-such-app' }, path: 'app_id' },
    { action: 'reveal', body: { path: '' }, path: 'path' },
  ])('fs:$action names the field that a client sent wrong ($path)', async ({ action, body, path }) => {
    await writeFile(join(work!, 'a.txt'), 'hello');
    const id = await createSession();
    const rejected = await postFs<null>(id, action, body);
    expect(rejected.code).toBe(ErrorCode.VALIDATION_FAILED);
    expect(rejected.data).toBeNull();
    expect(rejected.msg).toMatch(new RegExp(`^${path}: .+`));
    expect(rejected.details).toEqual([expect.objectContaining({ path })]);
    expect(await readdir(work!)).toEqual(['a.txt']);
  });

  it('fs:list_many lists every requested directory and reports the ones it could not list', async () => {
    await mkdir(join(work!, 'one'));
    await mkdir(join(work!, 'two'));
    await writeFile(join(work!, 'one', 'a.txt'), 'a');
    await writeFile(join(work!, 'one', 'b.txt'), 'b');
    await writeFile(join(work!, 'two', 'c.txt'), 'c');
    const id = await createSession();
    const listed = await postFs<{
      results: Record<string, FsEntryWire[]>;
      truncated_paths?: string[];
      partial_errors?: Record<string, { code: number; msg: string }>;
    }>(id, 'list_many', { paths: ['one', 'two', 'gone'], limit: 1 });
    expect(listed.code).toBe(0);
    expect(Object.fromEntries(Object.entries(listed.data.results).map(([path, items]) => [path, items.map((item) => item.path)]))).toEqual({
      one: ['one/a.txt'],
      two: ['two/c.txt'],
    });
    expect(listed.data.truncated_paths).toEqual(['one']);
    expect(Object.entries(listed.data.partial_errors ?? {}).map(([path, error]) => [path, error.code])).toEqual([
      ['gone', ErrorCode.FS_PATH_NOT_FOUND],
    ]);
    expect((await postFs<null>(id, 'list_many', { paths: ['one', '../outside'] })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
  });

  it('fs:list returns names in the requested order and says when more entries were left out', async () => {
    for (const name of ['b.txt', 'a.txt', 'c.txt']) await writeFile(join(work!, name), name);
    await mkdir(join(work!, 'z-dir'));
    const id = await createSession();
    const names = async (body: object) => {
      const listed = await postFs<{ items: FsEntryWire[]; truncated: boolean }>(id, 'list', body);
      expect(listed.code).toBe(0);
      return { names: listed.data.items.map((item) => item.name), truncated: listed.data.truncated };
    };
    expect(await names({})).toEqual({ names: ['z-dir', 'a.txt', 'b.txt', 'c.txt'], truncated: false });
    expect(await names({ sort: 'name_asc' })).toEqual({ names: ['a.txt', 'b.txt', 'c.txt', 'z-dir'], truncated: false });
    expect(await names({ sort: 'name_desc', limit: 2 })).toEqual({ names: ['z-dir', 'c.txt'], truncated: true });
  });

  it('fs:read refuses a file above the size limit and binary content asked for as text', async () => {
    await writeFile(join(work!, 'huge.log'), Buffer.alloc(10 * 1024 * 1024 + 1, 'a'));
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
    await writeFile(join(work!, 'image.png'), image);
    const id = await createSession();
    const huge = await postFs<null>(id, 'read', { path: 'huge.log' });
    expect(huge.code).toBe(ErrorCode.FS_TOO_LARGE);
    expect(huge.msg).toContain('huge.log');
    expect((await postFs<null>(id, 'read', { path: 'image.png', encoding: 'utf-8' })).code).toBe(ErrorCode.FS_IS_BINARY);
    const auto = await postFs<{ content: string; encoding: string; is_binary: boolean }>(id, 'read', { path: 'image.png' });
    expect(auto.data).toMatchObject({ encoding: 'base64', is_binary: true, content: image.toString('base64') });
  });

  it('fs:mkdir refuses a directory whose parent does not exist unless parents are requested', async () => {
    const id = await createSession();
    expect((await postFs<null>(id, 'mkdir', { path: 'missing/child' })).code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
    expect(await readdir(work!)).toEqual([]);
    const made = await postFs<FsEntryWire>(id, 'mkdir', { path: 'missing/child', recursive: true });
    expect(made.data).toMatchObject({ path: 'missing/child', kind: 'directory' });
    expect((await stat(join(work!, 'missing', 'child'))).isDirectory()).toBe(true);
  });

  it('resumes an interrupted download and skips a file the client already has', async () => {
    await writeFile(join(work!, 'data.bin'), '0123456789');
    const id = await createSession();
    const url = `${base}/api/v1/sessions/${id}/fs/data.bin:download`;
    const download = (headers: Record<string, string>) =>
      fetch(url, { headers: authHeaders(server as RunningServer, headers) } as never);

    const full = await download({});
    expect(full.status).toBe(200);
    expect(full.headers.get('content-length')).toBe('10');
    expect(await full.text()).toBe('0123456789');
    const etag = full.headers.get('etag')!;
    expect(etag).not.toBe('');

    for (const [range, contentRange, text] of [
      ['bytes=4-', 'bytes 4-9/10', '456789'],
      ['bytes=2-3', 'bytes 2-3/10', '23'],
      ['bytes=-3', 'bytes 7-9/10', '789'],
      ['bytes=8-99', 'bytes 8-9/10', '89'],
    ] as const) {
      const part = await download({ range });
      expect(part.status, range).toBe(206);
      expect(part.headers.get('content-range'), range).toBe(contentRange);
      expect(part.headers.get('content-length'), range).toBe(String(text.length));
      expect(await part.text(), range).toBe(text);
    }

    const cached = await download({ 'if-none-match': etag });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('etag')).toBe(etag);
    expect(await cached.text()).toBe('');

    await writeFile(join(work!, 'data.bin'), 'changed content');
    const changed = await download({ 'if-none-match': etag });
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe('changed content');
  });

  it('answers a file link without the download action with an error instead of the file', async () => {
    await writeFile(join(work!, 'a.txt'), 'hello');
    const id = await createSession();
    const res = await fetch(`${base}/api/v1/sessions/${id}/fs/a.txt`, { headers: authHeaders(server as RunningServer) } as never);
    expect(res.status).toBe(400);
    expect(((await res.json()) as Envelope<null>).code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it.each([
    [ErrorCodes.FS_TOO_MANY_RESULTS, ErrorCode.FS_TOO_MANY_RESULTS],
    [ErrorCodes.FS_GREP_TIMEOUT, ErrorCode.FS_GREP_TIMEOUT],
    [ErrorCodes.OS_FS_NOT_FOUND, ErrorCode.FS_PATH_NOT_FOUND],
    [ErrorCodes.OS_FS_NOT_DIRECTORY, ErrorCode.FS_PATH_NOT_FOUND],
    [ErrorCodes.OS_FS_IS_DIRECTORY, ErrorCode.FS_IS_DIRECTORY],
    [ErrorCodes.OS_FS_ALREADY_EXISTS, ErrorCode.FS_ALREADY_EXISTS],
    [ErrorCodes.WIRE_VERSION_TOO_LOW, ErrorCode.WIRE_VERSION_TOO_LOW],
    [ErrorCodes.INTERNAL, ErrorCode.INTERNAL_ERROR],
  ])('reports %s from the file service as protocol code %i', async (thrown, code) => {
    const id = await createSession();
    const failing = vi.spyOn(ProjectFsService.prototype, 'stat').mockRejectedValue(new Error2(thrown, 'the file service failed'));
    onTestFinished(() => failing.mockRestore());
    const body = await postFs<null>(id, 'stat', { path: 'a.txt' });
    expect({ code: body.code, msg: body.msg, data: body.data }).toEqual({ code, msg: 'the file service failed', data: null });
  });

  it('maps an unknown session to SESSION_NOT_FOUND', async () => {
    const body = await postFs<null>('does-not-exist', 'stat', { path: 'a.txt' });
    expect(body.code).toBe(ErrorCode.SESSION_NOT_FOUND);
  });

  it('rejects a path that escapes the workspace', async () => {
    const id = await createSession();
    const body = await postFs<null>(id, 'stat', { path: '../etc/passwd' });
    expect(body.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
  });

  it.each(directoryLinkTypes)('rejects reads, writes and downloads that escape the workspace through a symlink (%s link)', async (type) => {
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-outside-'));
    try {
      await writeFile(join(outside, 'secret.txt'), 'top-secret');
      await symlink(outside, join(work!, 'docs'), type);
      const id = await createSession();

      const body = await postFs<null>(id, 'read', { path: 'docs/secret.txt' });
      expect(body.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await postFs<null>(id, 'stat', { path: 'docs/secret.txt' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await postFs<null>(id, 'list', { path: 'docs' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await postFs<null>(id, 'mkdir', { path: 'docs/not-created/new' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect(await readdir(outside)).toEqual(['secret.txt']);

      const res = await fetch(`${base}/api/v1/sessions/${id}/fs/docs/secret.txt:download`, {
        headers: authHeaders(server as RunningServer),
      } as never);
      const downloadBody = (await res.json()) as Envelope<null>;
      expect(downloadBody.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('serves fs actions when the session cwd itself goes through a symlink', async () => {
    const link = join(tmpdir(), `kimi-server-v2-fs-cwd-link-${process.pid}`);
    await symlink(work!, link, 'dir');
    try {
      const res = await fetch(`${base}/api/v1/sessions`, {
        method: 'POST',
        headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
        body: JSON.stringify({ metadata: { cwd: link } }),
      } as never);
      const body = (await res.json()) as Envelope<{ id: string }>;
      expect(body.code).toBe(0);

      await writeFile(join(work!, 'via-link.txt'), 'through-link');
      const read = await postFs<{ content: string }>(body.data.id, 'read', {
        path: 'via-link.txt',
      });
      expect(read.code).toBe(0);
      expect(read.data.content).toBe('through-link');
    } finally {
      await rm(link, { force: true });
    }
  });

  it.runIf(process.platform === 'win32')('serves a workspace whose root is spelled with 8.3 short names and keeps escapes closed', async () => {
    const root = shortPathOf(work!);
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-outside-'));
    try {
      await writeFile(join(work!, 'a.txt'), 'hello');
      await writeFile(join(outside, 'secret.txt'), 'top-secret');
      await symlink(outside, join(work!, 'docs'), 'junction');
      const id = await createWorkspaceSession(root, []);

      const relative = await postFs<{ content: string }>(id, 'read', { path: 'a.txt' });
      expect(relative.code).toBe(0);
      expect(relative.data.content).toBe('hello');
      const absolute = await postFs<{ content: string }>(id, 'read', { path: join(root, 'a.txt') });
      expect(absolute.code).toBe(0);
      expect(absolute.data.content).toBe('hello');
      const made = await postFs<FsEntryWire>(id, 'mkdir', { path: 'made' });
      expect(made.code).toBe(0);
      expect(made.data.kind).toBe('directory');
      expect((await stat(join(work!, 'made'))).isDirectory()).toBe(true);
      const listed = await postFs<{ items: FsEntryWire[] }>(id, 'list', {});
      expect(listed.code).toBe(0);
      expect(listed.data.items.map((item) => item.name).toSorted()).toEqual(['a.txt', 'docs', 'made']);
      const download = await fetch(`${base}/api/v1/sessions/${id}/fs/a.txt:download`, {
        headers: authHeaders(server as RunningServer),
      } as never);
      expect(download.status).toBe(200);
      expect(await download.text()).toBe('hello');

      expect((await postFs<null>(id, 'read', { path: join(outside, 'secret.txt') })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await postFs<null>(id, 'read', { path: 'docs/secret.txt' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect((await postFs<null>(id, 'mkdir', { path: 'docs/not-created' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      const escapedDownload = await fetch(`${base}/api/v1/sessions/${id}/fs/docs/secret.txt:download`, {
        headers: authHeaders(server as RunningServer),
      } as never);
      expect(((await escapedDownload.json()) as Envelope<null>).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect(await readdir(outside)).toEqual(['secret.txt']);
    } finally {
      await removeDirectory(outside);
    }
  });

  async function postWorkspaceList<T>(body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}/api/v1/workspace/fs:list`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  it('workspace fs:list expands symlink directories without a session', async () => {
    await mkdir(join(work!, 'real/nested'), { recursive: true });
    await writeFile(join(work!, 'real/nested/inside.txt'), '');
    await symlink(join(work!, 'real'), join(work!, 'link'));

    const root = await postWorkspaceList<{
      items: FsEntryWire[];
      truncated: boolean;
      children_by_path?: Record<string, FsEntryWire[]>;
    }>({ workspace: work, depth: 2 });
    expect(root.code).toBe(0);
    expect(root.data.items.find((i) => i.path === 'link')).toMatchObject({
      kind: 'symlink',
      is_directory: true,
    });
    expect(root.data.children_by_path?.['link']?.map((i) => i.name)).toContain('nested');

    const children = await postWorkspaceList<{ items: FsEntryWire[] }>({
      workspace: work,
      path: 'link',
    });
    expect(children.code).toBe(0);
    expect(children.data.items.map((i) => i.name)).toEqual(['nested']);

    const missing = await postWorkspaceList<null>({
      workspace: work,
      path: 'does-not-exist',
    });
    expect(missing.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  });

  it('workspace fs:list maps permission errors to FS_PERMISSION_DENIED', async () => {
    if (process.getuid?.() === 0) return;
    const blocked = join(work!, 'blocked');
    await mkdir(blocked);
    const allowAccess = await denyAccess(blocked);
    try {
      await expect(readdir(blocked)).rejects.toMatchObject({ code: ACCESS_DENIED });
      const body = await postWorkspaceList<null>({ workspace: blocked });
      expect(body.code).toBe(ErrorCode.FS_PERMISSION_DENIED);
    } finally {
      await allowAccess();
    }
  });

  it('workspace fs:list can open external symlink directories when enabled', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-workspace-outside-'));
    await writeFile(join(outside, 'secret.txt'), '');
    await symlink(outside, join(work!, 'outside-link'));
    try {
      const root = await postWorkspaceList<{
        items: FsEntryWire[];
        children_by_path?: Record<string, FsEntryWire[]>;
      }>({ workspace: work, depth: 2, allow_external_symlinks: true });
      expect(root.code).toBe(0);
      expect(root.data.items.find((i) => i.path === 'outside-link')).toMatchObject({
        kind: 'symlink',
        is_directory: true,
      });
      expect(root.data.children_by_path?.['outside-link']?.map((i) => i.name)).toEqual([
        'secret.txt',
      ]);

      const children = await postWorkspaceList<{ items: FsEntryWire[] }>({
        workspace: work,
        path: 'outside-link',
        allow_external_symlinks: true,
      });
      expect(children.code).toBe(0);
      expect(children.data.items.map((i) => i.name)).toEqual(['secret.txt']);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  interface RegisteredWorkspaceWire {
    id: string;
    root: string;
    additional_dirs: string[];
  }

  async function createRegisteredWorkspace(additionalDirs: readonly string[] = []): Promise<RegisteredWorkspaceWire> {
    const res = await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ root: work, additional_dirs: [...additionalDirs] }),
    } as never);
    const body = (await res.json()) as Envelope<RegisteredWorkspaceWire>;
    expect(body.code).toBe(0);
    return body.data;
  }

  async function updateRegisteredWorkspaceDirs(id: string, additionalDirs: readonly string[]): Promise<void> {
    const res = await fetch(`${base}/api/v1/workspaces/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ additional_dirs: [...additionalDirs] }),
    } as never);
    const body = (await res.json()) as Envelope<RegisteredWorkspaceWire>;
    expect(body.code).toBe(0);
  }

  async function postWorkspaceSearch<T>(body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}/api/v1/workspace/fs:search`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  it('workspace fs:search finds files by registered workspace id', async () => {
    await writeFile(join(work!, 'epsilon.ts'), '');
    const res = await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ root: work }),
    } as never);
    const created = (await res.json()) as Envelope<{ id: string }>;
    expect(created.code).toBe(0);

    const body = await postWorkspaceSearch<{ items: { path: string }[]; truncated: boolean }>({
      workspace: created.data.id,
      query: 'epsilon',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('epsilon.ts');
  });

  it('workspace fs:search finds files by absolute root path', async () => {
    await writeFile(join(work!, 'zeta.ts'), '');
    const body = await postWorkspaceSearch<{ items: { path: string }[]; truncated: boolean }>({
      workspace: work,
      query: 'zeta',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('zeta.ts');
  });

  it('workspace fs:search lists top-level entries for an empty query', async () => {
    await writeFile(join(work!, 'eta.ts'), '');
    const body = await postWorkspaceSearch<{ items: { path: string }[]; truncated: boolean }>({
      workspace: work,
      query: '',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('eta.ts');
  });

  it('workspace fs:search serves the local workspace', async () => {
    await writeFile(join(work!, 'theta.ts'), '');
    const res = await fetch(`${base}/api/v1/workspace/fs:search`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ workspace: work, query: 'theta' }),
    } as never);
    const body = (await res.json()) as Envelope<{ items: { path: string }[]; truncated: boolean }>;
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('theta.ts');
  });

  it('workspace fs:search maps an unknown ref to WORKSPACE_NOT_FOUND', async () => {
    const body = await postWorkspaceSearch<null>({ workspace: 'does-not-exist', query: 'x' });
    expect(body.code).toBe(ErrorCode.WORKSPACE_NOT_FOUND);
  });

  it('workspace fs:search rejects a missing workspace field with VALIDATION_FAILED', async () => {
    const body = await postWorkspaceSearch<null>({ query: 'x' });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  interface SuggestItemWire {
    path: string;
    name: string;
    kind: string;
    score: number;
    match_positions: number[];
  }

  async function postWorkspaceSuggest<T>(body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}/api/v1/workspace/fs:suggest`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  it('workspace fs:suggest searches registered source folders with root-specific paths', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(work!, 'primary-only.ts'), '');
      await writeFile(join(work!, 'shared.ts'), 'primary');
      await writeFile(join(extra, 'secondary-only.ts'), '');
      await writeFile(join(extra, 'shared.ts'), 'secondary');
      await writeFile(join(extra, '.gitignore'), 'ignored-shared.ts\n');
      await writeFile(join(extra, 'ignored-shared.ts'), 'ignored');
      const workspace = await createRegisteredWorkspace([extra]);
      const extraShared = join(extra, 'shared.ts').split(sep).join('/');
      const extraSecondary = join(extra, 'secondary-only.ts').split(sep).join('/');
      const extraIgnored = join(extra, 'ignored-shared.ts').split(sep).join('/');

      const shared = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'shared',
      });
      expect(shared.code).toBe(0);
      expect(shared.data.items.map((item) => item.path)).toHaveLength(3);
      expect(shared.data.items.map((item) => item.path)).toEqual(
        expect.arrayContaining(['shared.ts', extraShared]),
      );
      expect(shared.data.items.at(-1)?.path).toBe(extraIgnored);

      const withIgnored = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'shared',
        follow_gitignore: false,
      });
      expect(withIgnored.code).toBe(0);
      expect(withIgnored.data.items.map((item) => item.path)).toHaveLength(3);
      expect(withIgnored.data.items.at(-1)?.path).toBe(extraIgnored);

      const secondary = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'secondary-only',
      });
      expect(secondary.code).toBe(0);
      expect(secondary.data.items.map((item) => item.path)).toEqual([extraSecondary]);

      const empty = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: '',
      });
      expect(empty.code).toBe(0);
      expect(empty.data.items.map((item) => item.path)).toEqual(
        expect.arrayContaining(['primary-only.ts', 'shared.ts', extraSecondary, extraShared]),
      );
    } finally {
      await removeDirectory(extra);
    }
  });

  it('workspace fs:search searches registered source folders including cold session refs', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(work!, 'shared.ts'), 'primary');
      await writeFile(join(extra, 'shared.ts'), 'secondary');
      await writeFile(join(extra, 'secondary-only.ts'), '');
      const workspace = await createRegisteredWorkspace([extra]);
      const extraShared = join(extra, 'shared.ts').split(sep).join('/');
      const extraSecondary = join(extra, 'secondary-only.ts').split(sep).join('/');

      const shared = await postWorkspaceSearch<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'shared',
      });
      expect(shared.code).toBe(0);
      expect(shared.data.items.map((item) => item.path)).toHaveLength(2);
      expect(shared.data.items.map((item) => item.path)).toEqual(
        expect.arrayContaining(['shared.ts', extraShared]),
      );

      const empty = await postWorkspaceSearch<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: '',
      });
      expect(empty.code).toBe(0);
      expect(empty.data.items.map((item) => item.path)).toEqual(
        expect.arrayContaining(['shared.ts', extraShared, extraSecondary]),
      );

      const cold = await postFs<{ items: SuggestItemWire[] }>(workspace.id, 'search', {
        query: 'secondary-only',
      });
      expect(cold.code).toBe(0);
      expect(cold.data.items.map((item) => item.path)).toEqual([extraSecondary]);
    } finally {
      await removeDirectory(extra);
    }
  });

  it('workspace fs routes use the latest registered source folders after materialization', async () => {
    const removed = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-removed-'));
    const added = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-added-'));
    try {
      await writeFile(join(removed, 'removed-only.ts'), '');
      await writeFile(join(added, 'added-only.ts'), '');
      const workspace = await createRegisteredWorkspace([removed]);
      const removedPath = join(removed, 'removed-only.ts').split(sep).join('/');
      const addedPath = join(added, 'added-only.ts').split(sep).join('/');

      const initial = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'removed-only',
      });
      expect(initial.code).toBe(0);
      expect(initial.data.items.map((item) => item.path)).toEqual([removedPath]);

      await updateRegisteredWorkspaceDirs(workspace.id, [removed, added]);
      const withAdded = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'added-only',
      });
      expect(withAdded.code).toBe(0);
      expect(withAdded.data.items.map((item) => item.path)).toEqual([addedPath]);

      await updateRegisteredWorkspaceDirs(workspace.id, [added]);
      const afterRemoval = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: workspace.id,
        query: 'removed-only',
      });
      expect(afterRemoval.code).toBe(0);
      expect(afterRemoval.data.items).toEqual([]);
    } finally {
      await Promise.all([
        removeDirectory(removed),
        removeDirectory(added),
      ]);
    }
  });

  it('workspace fs:list respects registered source folder boundaries', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    const outside = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-outside-'));
    try {
      await writeFile(join(work!, 'primary.ts'), '');
      await writeFile(join(extra, 'secondary.ts'), '');
      await writeFile(join(outside, 'outside.ts'), '');
      const workspace = await createRegisteredWorkspace([extra]);

      const primary = await postWorkspaceList<{ items: FsEntryWire[] }>({
        workspace: workspace.id,
        path: '.',
      });
      expect(primary.code).toBe(0);
      expect(primary.data.items.map((item) => item.path)).toEqual(['primary.ts']);

      const additional = await postWorkspaceList<{ items: FsEntryWire[] }>({
        workspace: workspace.id,
        path: extra,
      });
      expect(additional.code).toBe(0);
      expect(additional.data.items.map((item) => item.path)).toEqual(['secondary.ts']);

      const rejected = await postWorkspaceList<null>({
        workspace: workspace.id,
        path: outside,
      });
      expect(rejected.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
    } finally {
      await Promise.all([
        removeDirectory(extra),
        removeDirectory(outside),
      ]);
    }
  });

  it('workspace fs:suggest finds files by registered workspace id', async () => {
    await writeFile(join(work!, 'epsilon.ts'), '');
    const res = await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ root: work }),
    } as never);
    const created = (await res.json()) as Envelope<{ id: string }>;
    expect(created.code).toBe(0);

    const body = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: created.data.id,
      query: 'epsilon',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('epsilon.ts');

    const previewItem = { path: 'preview.ts', name: 'preview.ts', kind: 'file' as const, score: 1, match_positions: [] };
    const finalItem = { path: 'epsilon.ts', name: 'epsilon.ts', kind: 'file' as const, score: 1, match_positions: [0] };
    const streamSpy = vi.spyOn(ProjectFsService.prototype, 'suggestStream');
    try {
      streamSpy.mockImplementation(async function* () {
        yield { phase: 'preview' as const, response: { items: [previewItem], truncated: true } };
        yield { phase: 'preview' as const, response: { items: [finalItem, previewItem], truncated: true } };
        yield { phase: 'final' as const, response: { items: [finalItem], truncated: false } };
      });
      const origin = 'http://127.0.0.1:5174';
      const streamed = await fetch(`${base}/api/v1/workspace/fs:suggest`, {
        method: 'POST',
        headers: authHeaders(server as RunningServer, { 'content-type': 'application/json', origin }),
        body: JSON.stringify({ workspace: created.data.id, query: 'epsilon', stream: true }),
      } as never);
      expect(streamed.headers.get('content-type')).toContain('application/x-ndjson');
      expect(streamed.headers.get('access-control-allow-origin')).toBe(origin);
      const events = (await streamed.text()).trim().split('\n').map((line) => JSON.parse(line) as Envelope<{ phase: string; items: { path: string }[]; truncated: boolean }>);
      expect(events.map((event) => event.data.phase)).toEqual(['preview', 'preview', 'final']);
      expect(events[0]?.data.items.map((item) => item.path)).toEqual(['preview.ts']);
      expect(events[0]?.data.truncated).toBe(true);
      expect(events[1]?.data.items.map((item) => item.path)).toEqual(['epsilon.ts', 'preview.ts']);
      expect(events[1]?.data.truncated).toBe(true);
      expect(events[2]?.data.items.map((item) => item.path)).toEqual(['epsilon.ts']);
      expect(events[2]?.data.truncated).toBe(false);

      streamSpy.mockImplementation(async function* () {
        yield { phase: 'preview' as const, response: { items: [previewItem], truncated: true } };
        throw new Error('engine blew up mid-stream');
      });
      const failed = await fetch(`${base}/api/v1/workspace/fs:suggest`, {
        method: 'POST',
        headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
        body: JSON.stringify({ workspace: created.data.id, query: 'epsilon', stream: true }),
      } as never);
      const failedEvents = (await failed.text()).trim().split('\n').map((line) => JSON.parse(line) as Envelope<{ phase: string; error?: { code: number; message: string } }>);
      expect(failedEvents.map((event) => event.data.phase)).toEqual(['preview', 'error']);
      expect(failedEvents[1]?.data.error?.message).toBe('engine blew up mid-stream');

      let engineSignal: AbortSignal | undefined;
      streamSpy.mockImplementation(async function* (_request, signal) {
        yield { phase: 'preview' as const, response: { items: [previewItem], truncated: true } };
        engineSignal = signal;
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      });
      const controller = new AbortController();
      const pending = await fetch(`${base}/api/v1/workspace/fs:suggest`, {
        method: 'POST',
        headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
        body: JSON.stringify({ workspace: created.data.id, query: 'epsilon', stream: true }),
        signal: controller.signal,
      } as never);
      const reader = pending.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      controller.abort();
      await reader.cancel().catch(() => {});
      await vi.waitFor(() => {
        expect(engineSignal?.aborted).toBe(true);
      });
    } finally {
      streamSpy.mockRestore();
    }
  });

  it('workspace fs routes keep additional dirs scoped to the requested registered workspace', async () => {
    const shared = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-shared-'));
    const firstOnly = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-first-'));
    const secondOnly = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-second-'));
    try {
      await writeFile(join(shared, 'shared-file.ts'), '');
      await writeFile(join(firstOnly, 'first-only.ts'), '');
      await writeFile(join(secondOnly, 'second-only.ts'), '');
      const create = async (additionalDirs: string[]): Promise<string> => {
        const res = await fetch(`${base}/api/v1/workspaces`, {
          method: 'POST',
          headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
          body: JSON.stringify({ root: work, additional_dirs: additionalDirs }),
        } as never);
        const created = (await res.json()) as Envelope<{ id: string }>;
        expect(created.code).toBe(0);
        return created.data.id;
      };
      const first = await create([shared, firstOnly]);
      const second = await create([shared, secondOnly]);

      const listed = await postWorkspaceList<{ items: FsEntryWire[] }>({ workspace: first, path: shared });
      expect(listed.code).toBe(0);
      expect(listed.data.items.map((item) => item.name)).toContain('shared-file.ts');

      const firstSearch = await postWorkspaceSearch<{ items: { path: string }[] }>({
        workspace: first,
        query: 'only',
      });
      const secondSearch = await postWorkspaceSearch<{ items: { path: string }[] }>({
        workspace: second,
        query: 'only',
      });
      expect(firstSearch.code).toBe(0);
      expect(secondSearch.code).toBe(0);
      expect(firstSearch.data.items.some((item) => item.path.endsWith('first-only.ts'))).toBe(true);
      expect(firstSearch.data.items.some((item) => item.path.endsWith('second-only.ts'))).toBe(false);
      expect(secondSearch.data.items.some((item) => item.path.endsWith('second-only.ts'))).toBe(true);
      expect(secondSearch.data.items.some((item) => item.path.endsWith('first-only.ts'))).toBe(false);

      const suggested = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
        workspace: second,
        query: 'shared-file',
      });
      expect(suggested.code).toBe(0);
      expect(suggested.data.items.some((item) => item.path.endsWith('shared-file.ts'))).toBe(true);

      const res = await fetch(`${base}/api/v1/workspaces`, {
        headers: authHeaders(server as RunningServer),
      } as never);
      const workspaces = (await res.json()) as Envelope<{
        items: { id: string; root: string; additional_dirs: string[] }[];
      }>;
      expect(workspaces.data.items.some((item) => [shared, firstOnly, secondOnly].map(slashPathOf).includes(item.root))).toBe(false);
    } finally {
      await rm(shared, { recursive: true, force: true });
      await rm(firstOnly, { recursive: true, force: true });
      await rm(secondOnly, { recursive: true, force: true });
    }
  });

  it('workspace fs:suggest finds files by absolute root path', async () => {
    await writeFile(join(work!, 'zeta.ts'), '');
    const body = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: work,
      query: 'zeta',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('zeta.ts');
  });

  it('workspace fs:suggest lists top-level entries for an empty query', async () => {
    await writeFile(join(work!, 'eta.ts'), '');
    const body = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: work,
      query: '',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('eta.ts');
  });

  it('workspace fs:suggest matches path segments and returns scored items', async () => {
    await mkdir(join(work!, 'apps'));
    await mkdir(join(work!, 'apps', 'desktop'));
    await writeFile(join(work!, 'apps', 'desktop', 'package.json'), '{}');
    const body = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: work,
      query: 'apps/de',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.length).toBeGreaterThan(0);
    expect(body.data.items[0]?.path).toBe('apps/desktop');
    expect(body.data.items[0]?.kind).toBe('directory');
    for (const item of body.data.items) {
      expect(item.score).toBeGreaterThan(0);
      expect(item.score).toBeLessThanOrEqual(1);
      expect(Array.isArray(item.match_positions)).toBe(true);
    }
  });

  it('workspace fs:suggest matches mixed-case queries and ranks exact-case matches first within the same tier', async () => {
    for (const name of [
      'addUser.ts',
      'AddUserService.java',
      'UserController.java',
      'UserAccount.ts',
      'userAccountHelper.ts',
    ]) {
      await writeFile(join(work!, name), '');
    }

    const add = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: 'Add',
    });
    expect(add.code).toBe(0);
    const addPaths = add.data.items.map((item) => item.path);
    expect(addPaths).toContain('addUser.ts');
    expect(addPaths).toContain('AddUserService.java');
    expect(addPaths.indexOf('AddUserService.java')).toBeLessThan(addPaths.indexOf('addUser.ts'));

    const upper = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: 'User',
    });
    const upperPaths = upper.data.items.map((item) => item.path);
    expect(upperPaths).toContain('UserAccount.ts');
    expect(upperPaths).toContain('userAccountHelper.ts');
    expect(upperPaths.indexOf('UserAccount.ts')).toBeLessThan(upperPaths.indexOf('userAccountHelper.ts'));

    const lower = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: 'user',
    });
    const lowerPaths = lower.data.items.map((item) => item.path);
    expect(lowerPaths.indexOf('userAccountHelper.ts')).toBeLessThan(lowerPaths.indexOf('UserAccount.ts'));
  });

  it('workspace fs:suggest returns an empty list when a path-form query has no match', async () => {
    const body = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: work,
      query: 'zzz/qqq',
    });
    expect(body.code).toBe(0);
    expect(body.data.items).toEqual([]);
    expect(body.data.truncated).toBe(false);
  });

  it('workspace fs:suggest applies uniform hidden semantics across fd and fallback', async () => {
    await writeFile(join(work!, '.theta.ts'), '');
    const hidden = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: 'theta',
    });
    expect(hidden.code).toBe(0);
    expect(hidden.data.items).toEqual([]);

    const shown = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: 'theta',
      show_hidden: true,
    });
    expect(shown.code).toBe(0);
    expect(shown.data.items.map((i) => i.path)).toContain('.theta.ts');

    const dotQuery = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({
      workspace: work,
      query: '.theta',
    });
    expect(dotQuery.code).toBe(0);
    expect(dotQuery.data.items.map((i) => i.path)).toEqual(['.theta.ts']);
  });

  it('workspace fs:suggest serves the local workspace', async () => {
    await writeFile(join(work!, 'iota.ts'), '');
    const res = await fetch(`${base}/api/v1/workspace/fs:suggest`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify({ workspace: work, query: 'iota' }),
    } as never);
    const body = (await res.json()) as Envelope<{ items: SuggestItemWire[]; truncated: boolean }>;
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('iota.ts');
  });

  it('workspace fs:suggest maps an unknown ref to WORKSPACE_NOT_FOUND', async () => {
    const body = await postWorkspaceSuggest<null>({ workspace: 'does-not-exist', query: 'x' });
    expect(body.code).toBe(ErrorCode.WORKSPACE_NOT_FOUND);
  });

  it('workspace fs:suggest rejects a missing workspace field with VALIDATION_FAILED', async () => {
    const body = await postWorkspaceSuggest<null>({ query: 'x' });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('workspace fs:suggest rejects a missing query field with VALIDATION_FAILED', async () => {
    const body = await postWorkspaceSuggest<null>({ workspace: work });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  async function postRootSuggest<T>(body: unknown): Promise<Envelope<T>> {
    const res = await fetch(`${base}/api/v1/fs:suggest`, {
      method: 'POST',
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    } as never);
    return (await res.json()) as Envelope<T>;
  }

  async function listWorkspaces(): Promise<{ id: string; root: string }[]> {
    const res = await fetch(`${base}/api/v1/workspaces`, {
      headers: authHeaders(server as RunningServer),
    } as never);
    const body = (await res.json()) as Envelope<{ items: { id: string; root: string }[] }>;
    expect(body.code).toBe(0);
    return body.data.items;
  }

  it('workspace fs routes serve a path ref without registering a project or opening a project instance', async () => {
    await mkdir(join(work!, '.kimi-code'), { recursive: true });
    await writeFile(
      join(work!, '.kimi-code', 'mcp.json'),
      JSON.stringify({ mcpServers: { local: { command: 'node', args: ['-e', ''] } } }),
    );
    await writeFile(join(work!, 'lambda.ts'), '');
    const headers = authHeaders(server as RunningServer, { 'content-type': 'application/json' });
    const managed = (await (await fetch(`${base}/api/v1/workspaces`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ root: work }),
    } as never)).json()) as Envelope<{ id: string }>;
    expect(managed.code).toBe(0);
    const trusted = (await (await fetch(`${base}/api/v1/workspaces/${managed.data.id}/trust`, {
      method: 'POST',
      headers,
      body: '{}',
    } as never)).json()) as Envelope<unknown>;
    expect(trusted.code).toBe(0);
    const before = await listWorkspaces();
    const instances = server!.core.accessor.get(IProjectInstanceManager);
    const openBefore = instances.list().map((instance) => instance.id);

    const listed = await postWorkspaceList<{ items: FsEntryWire[] }>({ workspace: work });
    const searched = await postWorkspaceSearch<{ items: { path: string }[] }>({ workspace: work, query: 'lambda' });
    const suggested = await postWorkspaceSuggest<{ items: SuggestItemWire[] }>({ workspace: work, query: 'lambda' });
    const sessionSearch = await postFs<{ items: { path: string }[] }>(encodeURIComponent(work!), 'search', { query: 'lambda' });

    expect(listed.code).toBe(0);
    expect(listed.data.items.map((item) => item.name)).toContain('lambda.ts');
    expect(searched.data.items.map((item) => item.path)).toContain('lambda.ts');
    expect(suggested.data.items.map((item) => item.path)).toContain('lambda.ts');
    expect(sessionSearch.data.items.map((item) => item.path)).toContain('lambda.ts');
    expect(await listWorkspaces()).toEqual(before);
    expect(instances.list().map((instance) => instance.id)).toEqual(openBefore);
  });

  it('workspace fs routes keep the additional dirs of the implicit project whose primary is the path ref', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-path-ref-extra-'));
    try {
      await writeFile(join(extra, 'extra-file.ts'), '');
      await mkdir(join(work!, 'nested'));
      const headers = authHeaders(server as RunningServer, { 'content-type': 'application/json' });
      const created = (await (await fetch(`${base}/api/v1/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ cwd: work }),
      } as never)).json()) as Envelope<{ workspace_id: string }>;
      expect(created.code).toBe(0);
      const patched = (await (await fetch(`${base}/api/v1/workspaces/${created.data.workspace_id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ additional_dirs: [extra] }),
      } as never)).json()) as Envelope<unknown>;
      expect(patched.code).toBe(0);
      await settleSessionIndexReadModel(server as RunningServer);
      const before = await listWorkspaces();

      const fromPrimary = await postWorkspaceList<{ items: FsEntryWire[] }>({ workspace: work, path: extra });
      const fromSubdir = await postWorkspaceList<null>({ workspace: join(work!, 'nested'), path: extra });

      expect(fromPrimary.code).toBe(0);
      expect(fromPrimary.data.items.map((item) => item.name)).toEqual(['extra-file.ts']);
      expect(fromSubdir.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
      expect(await listWorkspaces()).toEqual(before);
    } finally {
      await rm(extra, { recursive: true, force: true });
    }
  });

  it('workspace fs routes keep the additional dirs of a worktree whose own implicit project holds no sessions', async () => {
    const lab = await realpath(await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-path-ref-worktree-')));
    try {
      const { worktree } = await createGitWorktree({ main: join(lab, 'app'), worktree: join(lab, 'app-fix') });
      const extra = join(lab, 'shared');
      await mkdir(extra);
      await writeFile(join(extra, 'extra-file.ts'), '');
      await server!.core.accessor.get(IProjectPersistence).update((catalog) => ({
        ...catalog,
        workspaces: [
          ...catalog.workspaces,
          { id: encodeWorkDirKey(worktree), root: worktree, name: 'app-fix', kind: 'implicit', additionalDirs: [extra], createdAt: 0, lastOpenedAt: 0 },
        ],
      }));

      const listed = await postWorkspaceList<{ items: FsEntryWire[] }>({ workspace: worktree, path: extra });

      expect(listed.code).toBe(0);
      expect(listed.data.items.map((item) => item.name)).toEqual(['extra-file.ts']);
    } finally {
      await rm(lab, { recursive: true, force: true });
    }
  });

  it('workspace fs routes keep the errors of a path ref that is a file or does not exist', async () => {
    await writeFile(join(work!, 'plain.txt'), '');
    const before = await listWorkspaces();

    const file = await postWorkspaceList<null>({ workspace: join(work!, 'plain.txt') });
    const missing = await postWorkspaceList<null>({ workspace: join(work!, 'missing') });

    expect(file.code).toBe(ErrorCode.WORKSPACE_NOT_FOUND);
    expect(missing.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
    expect(await listWorkspaces()).toEqual(before);
  });

  it('reports a missing path ref under a symlinked directory as not found', async () => {
    await mkdir(join(work!, 'real'));
    await symlink(join(work!, 'real'), join(work!, 'link'), 'dir');

    const missing = await postWorkspaceList<null>({ workspace: join(work!, 'link', 'missing') });

    expect(missing.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  });

  it('fs:suggest serves an unregistered root without touching the workspace catalog', async () => {
    await writeFile(join(work!, 'kappa.ts'), '');
    const body = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      roots: [work],
      query: 'kappa',
    });
    expect(body.code).toBe(0);
    expect(body.data.items.map((i) => i.path)).toContain('kappa.ts');

    const workAliases = new Set([work!, await realpath(work!)].map(slashPathOf));
    expect((await listWorkspaces()).some((w) => workAliases.has(w.root))).toBe(false);
    expect(
      server!.core.accessor
        .get(IProjectInstanceManager)
        .list()
        .some((w) => workAliases.has(w.root)),
    ).toBe(false);

    const again = await postRootSuggest<{ items: SuggestItemWire[] }>({
      roots: [work],
      query: 'kappa',
    });
    expect(again.code).toBe(0);
    expect((await listWorkspaces()).some((w) => workAliases.has(w.root))).toBe(false);
  });

  it('fs:suggest matches the workspace route for the same single root', async () => {
    await mkdir(join(work!, 'apps'));
    await mkdir(join(work!, 'apps', 'desktop'));
    await writeFile(join(work!, 'apps', 'desktop', 'package.json'), '{}');
    await writeFile(join(work!, 'README.md'), '');
    const viaWorkspace = await postWorkspaceSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      workspace: work,
      query: 'apps/de',
    });
    const viaRoots = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
      roots: [work],
      query: 'apps/de',
    });
    expect(viaWorkspace.code).toBe(0);
    expect(viaRoots.code).toBe(0);
    expect(viaRoots.data).toEqual(viaWorkspace.data);
  });

  it('fs:suggest merges candidates across roots with relative paths for the primary root only', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(work!, 'shared-name.ts'), '');
      await mkdir(join(extra, 'lib'));
      await writeFile(join(extra, 'lib', 'util.ts'), '');
      const body = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
        roots: [work, extra],
        query: 'util',
      });
      expect(body.code).toBe(0);
      expect(body.data.items.map((i) => i.path)).toContain(join(extra, 'lib', 'util.ts').split(sep).join('/'));
      const shared = await postRootSuggest<{ items: SuggestItemWire[] }>({
        roots: [work, extra],
        query: 'shared',
      });
      expect(shared.data.items.map((i) => i.path)).toContain('shared-name.ts');
    } finally {
      await removeDirectory(extra);
    }
  });

  it('fs:suggest lists top-level entries of every root for an empty query', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(work!, 'top-work.ts'), '');
      await writeFile(join(extra, 'top-extra.ts'), '');
      const body = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
        roots: [work, extra],
        query: '',
      });
      expect(body.code).toBe(0);
      const paths = body.data.items.map((i) => i.path);
      expect(paths).toContain('top-work.ts');
      expect(paths).toContain(join(extra, 'top-extra.ts').split(sep).join('/'));
    } finally {
      await removeDirectory(extra);
    }
  });

  it('fs:suggest deduplicates overlapping roots', async () => {
    await mkdir(join(work!, 'sub'));
    await writeFile(join(work!, 'sub', 'dup.ts'), '');
    await writeFile(join(work!, 'top.ts'), '');
    const nested = await postRootSuggest<{ items: SuggestItemWire[] }>({
      roots: [work, join(work!, 'sub')],
      query: 'dup',
    });
    expect(nested.code).toBe(0);
    expect(nested.data.items.filter((i) => i.path === join('sub', 'dup.ts').split(sep).join('/'))).toHaveLength(1);

    const reversed = await postRootSuggest<{ items: SuggestItemWire[] }>({
      roots: [join(work!, 'sub'), work],
      query: 'dup',
    });
    expect(reversed.code).toBe(0);
    expect(reversed.data.items.filter((i) => i.path === 'dup.ts')).toHaveLength(1);
    const top = await postRootSuggest<{ items: SuggestItemWire[] }>({
      roots: [join(work!, 'sub'), work],
      query: 'top',
    });
    expect(top.data.items.map((i) => i.path)).toContain(join(work!, 'top.ts').split(sep).join('/'));
  });

  it('fs:suggest applies the limit to the merged ranking across roots', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(work!, 'a1.ts'), '');
      await writeFile(join(extra, 'a2.ts'), '');
      await writeFile(join(extra, 'a3.ts'), '');
      const body = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
        roots: [work, extra],
        query: 'a',
        limit: 2,
      });
      expect(body.code).toBe(0);
      expect(body.data.items).toHaveLength(2);
      expect(body.data.truncated).toBe(true);
    } finally {
      await removeDirectory(extra);
    }
  });

  it('fs:suggest includes ignored files by default and honors explicit filtering on each root', async () => {
    const extra = await mkdtemp(join(tmpdir(), 'kimi-server-v2-fs-extra-'));
    try {
      await writeFile(join(extra, '.gitignore'), 'ignored-extra.ts\n.tmp/**\n');
      await writeFile(join(extra, 'ignored-extra.ts'), '');
      await writeFile(join(extra, 'ignored-visible.ts'), '');
      await mkdir(join(extra, '.tmp'));
      await writeFile(join(extra, '.tmp', 'ignored.ts'), '');
      for (let i = 0; i < 25; i++) await writeFile(join(extra, `weak-${i}.tmp.ts`), '');
      git(extra, 'init');
      const included = await postRootSuggest<{ items: SuggestItemWire[] }>({
        roots: [extra],
        query: 'ignored',
      });
      expect(included.code).toBe(0);
      expect(included.data.items.map((i) => i.path)).toEqual(['ignored-visible.ts', 'ignored-extra.ts']);
      const explicitlyIncluded = await postRootSuggest<{ items: SuggestItemWire[] }>({
        roots: [extra],
        query: 'ignored',
        follow_gitignore: false,
      });
      expect(explicitlyIncluded.code).toBe(0);
      expect(explicitlyIncluded.data.items.map((i) => i.path)).toEqual(['ignored-visible.ts', 'ignored-extra.ts']);
      const shownHidden = await postRootSuggest<{ items: SuggestItemWire[] }>({
        roots: [extra],
        query: 'ignored',
        show_hidden: true,
      });
      expect(shownHidden.code).toBe(0);
      expect(shownHidden.data.items.map((i) => i.path)).toEqual(['ignored-visible.ts', 'ignored-extra.ts', '.tmp/ignored.ts']);
      const filtered = await postRootSuggest<{ items: SuggestItemWire[] }>({
        roots: [extra],
        query: 'ignored',
        follow_gitignore: true,
      });
      expect(filtered.code).toBe(0);
      expect(filtered.data.items.map((i) => i.path)).toEqual(['ignored-visible.ts']);

      const exact = await postRootSuggest<{ items: SuggestItemWire[]; truncated: boolean }>({
        roots: [extra],
        query: '.tmp',
        limit: 1,
      });
      expect(exact.code).toBe(0);
      expect(exact.data.items.map((i) => i.path)).toEqual(['.tmp']);
      expect(exact.data.truncated).toBe(true);
    } finally {
      await removeDirectory(extra);
    }
  });

  it('fs:suggest maps a missing root to FS_PATH_NOT_FOUND', async () => {
    const body = await postRootSuggest<null>({
      roots: [join(work!, 'no-such-dir')],
      query: 'x',
    });
    expect(body.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  });

  it('fs:suggest maps a non-directory root to FS_PATH_NOT_FOUND', async () => {
    await writeFile(join(work!, 'a-file.ts'), '');
    const body = await postRootSuggest<null>({ roots: [join(work!, 'a-file.ts')], query: 'x' });
    expect(body.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  });

  it('fs:suggest rejects a relative root with VALIDATION_FAILED', async () => {
    const body = await postRootSuggest<null>({ roots: ['relative/path'], query: 'x' });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('fs:suggest rejects a missing roots field with VALIDATION_FAILED', async () => {
    const body = await postRootSuggest<null>({ query: 'x' });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('fs:suggest rejects more than 32 roots with VALIDATION_FAILED', async () => {
    const roots = Array.from({ length: 33 }, (_, i) => join(work!, `root-${i}`));
    const body = await postRootSuggest<null>({ roots, query: 'x' });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('fs:suggest rejects a missing query field with VALIDATION_FAILED', async () => {
    const body = await postRootSuggest<null>({ roots: [work] });
    expect(body.code).toBe(ErrorCode.VALIDATION_FAILED);
  });
});
