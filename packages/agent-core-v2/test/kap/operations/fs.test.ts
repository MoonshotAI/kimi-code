import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  bootstrap,
  createSession,
  KapError,
  listWorkspaceFiles,
  logSeed,
  openFileCommandFor,
  openInAppCommandFor,
  prepareSessionFsAction,
  resolveLoggingConfig,
  revealFileCommandFor,
  runSessionFsAction,
  searchWorkspaceFiles,
  shutdownApp,
  suggestFilesInRoots,
  suggestWorkspaceFiles,
  type FsSuggestStreamSink,
  type LaunchCommand,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope; readonly workspace: string };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    await mkdir(join(workspace, 'src'), { recursive: true });
    await mkdir(join(workspace, 'docs'), { recursive: true });
    await writeFile(join(workspace, 'src', 'main.ts'), 'export const answer = 42;\n');
    await writeFile(join(workspace, 'docs', 'guide.md'), '# Guide\n');
    await use({ core: app, workspace });
    await shutdownApp(app);
  },
});

const MISSING = 'wd_missing_000000000000';

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

test('a folder is listed and completed without a session, by workspace or by plain directory', async ({ kap: { core, workspace } }) => {
  const listed = await listWorkspaceFiles({ core }, { workspace });
  expect(listed.items.map((item) => [item.name, item.kind])).toEqual([
    ['docs', 'directory'],
    ['src', 'directory'],
  ]);

  const inside = await listWorkspaceFiles({ core }, { workspace, path: 'src' });
  expect(inside.items.map((item) => item.path)).toEqual(['src/main.ts']);

  const suggested = await suggestWorkspaceFiles({ core }, { workspace, query: 'main' });
  expect(suggested?.items.map((item) => item.path)).toContain('src/main.ts');
});

test('completion candidates are handed over as they are found when a sink asks for them', async ({ kap: { core, workspace } }) => {
  const phases: string[] = [];
  let last: readonly string[] = [];
  const sink: FsSuggestStreamSink = async (open) => {
    for await (const event of open(new AbortController().signal)) {
      phases.push(event.phase);
      last = event.response.items.map((item) => item.path);
    }
  };

  expect(await suggestWorkspaceFiles({ core }, { workspace, query: 'guide', stream: true }, sink)).toBeUndefined();
  expect(phases.at(-1)).toBe('final');
  expect(last).toContain('docs/guide.md');

  phases.length = 0;
  const whole = await suggestWorkspaceFiles({ core }, { workspace, query: 'guide' }, sink);
  expect(whole?.items.map((item) => item.path)).toContain('docs/guide.md');
  expect(phases).toEqual([]);

  const unasked = await suggestWorkspaceFiles({ core }, { workspace, query: 'guide', stream: true });
  expect(unasked?.items.map((item) => item.path)).toContain('docs/guide.md');
});

test('candidates across several roots are relative to the first one', async ({ kap: { core, workspace } }) => {
  const docs = join(workspace, 'docs');
  const src = join(workspace, 'src');

  const suggested = await suggestFilesInRoots({ core }, { roots: [docs, src], query: 'guide' });
  expect(suggested?.items.map((item) => item.path)).toContain('guide.md');
  const other = await suggestFilesInRoots({ core }, { roots: [docs, src], query: 'main' });
  expect(other?.items.map((item) => item.path)).toContain(join(src, 'main.ts'));

  const relative = await failure(suggestFilesInRoots({ core }, { roots: [docs, 'src'], query: 'x' }));
  expect([relative.code, relative.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'root must be an absolute path: src']);
  const none = await failure(suggestFilesInRoots({ core }, { roots: [], query: 'x' }));
  expect(none.code).toBe(ErrorCode.VALIDATION_FAILED);
  const absent = await failure(suggestFilesInRoots({ core }, { roots: [docs, join(workspace, 'absent')], query: 'x' }));
  expect([absent.code, absent.message]).toEqual([ErrorCode.FS_PATH_NOT_FOUND, `root not found: ${join(workspace, 'absent')}`]);
  const file = await failure(suggestFilesInRoots({ core }, { roots: [join(src, 'main.ts')], query: 'x' }));
  expect([file.code, file.message]).toEqual([ErrorCode.FS_PATH_NOT_FOUND, `root is not a directory: ${join(src, 'main.ts')}`]);
});

test('something that is neither a workspace nor a directory is refused', async ({ kap: { core, workspace } }) => {
  const calls = [
    (target: string) => listWorkspaceFiles({ core }, { workspace: target }),
    (target: string) => searchWorkspaceFiles({ core }, { workspace: target, query: 'main' }),
    (target: string) => suggestWorkspaceFiles({ core }, { workspace: target, query: 'main' }),
  ];
  for (const target of [MISSING, join(workspace, 'src', 'main.ts')]) {
    for (const call of calls) {
      const error = await failure(call(target));
      expect([error.code, error.message]).toEqual([ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${target} does not exist`]);
    }
  }

  const outside = await failure(listWorkspaceFiles({ core }, { workspace, path: '../elsewhere' }));
  expect(outside.code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);

  const tooMany = await failure(listWorkspaceFiles({ core }, { workspace: MISSING, limit: 0 }));
  expect(tooMany.code).toBe(ErrorCode.VALIDATION_FAILED);
  expect(tooMany.message.startsWith('limit: ')).toBe(true);
  expect(tooMany.details).toEqual([{ path: 'limit', message: tooMany.message.slice('limit: '.length) }]);
});

test("a session's files are inspected, read and created through its fs actions", async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const act = (action: string, body?: unknown) =>
    runSessionFsAction({ core }, { session_id: session.id, tail: `fs:${action}` }, body);

  expect(await act('stat', { path: 'src/main.ts' })).toMatchObject({ data: { path: 'src/main.ts', kind: 'file' } });
  expect(await act('read', { path: 'src/main.ts' })).toMatchObject({ data: { content: 'export const answer = 42;\n' } });
  expect(await act('stat_many', { paths: ['docs', 'absent'] })).toMatchObject({
    data: { entries: { docs: { kind: 'directory' }, absent: null } },
  });
  expect(await act('mkdir', { path: 'out' })).toMatchObject({ data: { path: 'out', kind: 'directory' } });
  expect((await readdir(workspace)).toSorted()).toEqual(['docs', 'out', 'src']);
  const listed = (await act('list')) as { readonly data: { readonly items: readonly { readonly name: string }[] } };
  expect(listed.data.items.map((item) => item.name)).toEqual(['docs', 'out', 'src']);
  expect(listed).not.toHaveProperty('details');
});

test('a request that cannot be served is refused with the reason', async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const act = (tail: string, body?: unknown, sessionId = session.id) =>
    failure(runSessionFsAction({ core }, { session_id: sessionId, tail }, body));

  for (const tail of ['fs:nope', 'archive', 'fs:']) {
    const unsupported = await act(tail);
    expect([unsupported.code, unsupported.message]).toEqual([ErrorCode.VALIDATION_FAILED, `unsupported action: ${tail}`]);
  }

  const incomplete = await act('fs:read', {});
  expect(incomplete.code).toBe(ErrorCode.VALIDATION_FAILED);
  expect(incomplete.message.startsWith('path: ')).toBe(true);
  expect(incomplete.details).toEqual([{ path: 'path', message: incomplete.message.slice('path: '.length) }]);

  expect((await act('fs:read', { path: 'absent.txt' })).code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  expect((await act('fs:read', { path: 'src' })).code).toBe(ErrorCode.FS_IS_DIRECTORY);
  expect((await act('fs:stat', { path: '../elsewhere' })).code).toBe(ErrorCode.FS_PATH_ESCAPES_SESSION);
  expect((await act('fs:mkdir', { path: 'docs' })).code).toBe(ErrorCode.FS_ALREADY_EXISTS);

  const unknown = await act('fs:stat', { path: 'src/main.ts' }, 'missing');
  expect([unknown.code, unknown.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session missing does not exist']);
});

test('the action name is checked before the session is looked up, and the session before the request', async ({ kap: { core } }) => {
  const unsupported = await failure(prepareSessionFsAction({ core }, { session_id: 'missing', tail: 'fs:nope' }));
  expect(unsupported.code).toBe(ErrorCode.VALIDATION_FAILED);

  const run = await prepareSessionFsAction({ core }, { session_id: 'missing', tail: 'fs:read' });
  expect((await failure(run({}))).code).toBe(ErrorCode.SESSION_NOT_FOUND);
});

test('open, reveal and open-in start the program through the host', async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const file = join(workspace, 'src', 'main.ts');
  const launched: LaunchCommand[] = [];
  const failures: unknown[] = [];
  const host = {
    launch: async (command: LaunchCommand) => {
      launched.push(command);
    },
    onOpenInFailure: (failed: unknown) => {
      failures.push(failed);
    },
  };
  const act = (action: string, body: unknown) =>
    runSessionFsAction({ core }, { session_id: session.id, tail: `fs:${action}` }, body, host);

  expect(await act('open', { path: 'src/main.ts', line: 7 })).toEqual({ data: { opened: true } });
  expect(await act('reveal', { path: 'src/main.ts' })).toEqual({ data: { revealed: true } });
  expect(await act('open-in', { app_id: 'vscode', path: 'src/main.ts', line: 7 })).toEqual({ data: { opened: true } });
  expect(await act('open-in', { app_id: 'finder', path: 'src' })).toEqual({ data: { opened: true } });
  expect(launched).toEqual([
    openFileCommandFor(file, 7),
    revealFileCommandFor(file),
    openInAppCommandFor('vscode', file, { line: 7, isDirectory: false }),
    openInAppCommandFor('finder', join(workspace, 'src'), { isDirectory: true }),
  ]);

  launched.length = 0;
  expect((await failure(act('open', { path: 'src/gone.ts' }))).code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
  expect(launched).toEqual([]);
  expect(failures).toEqual([]);
});

test('an app that will not start is named, and the host hears about it first', async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const failures: unknown[] = [];
  const cause = new Error('spawn code ENOENT');
  const host = {
    launch: () => Promise.reject(cause),
    onOpenInFailure: (failed: unknown) => {
      failures.push(failed);
    },
  };

  const refused = await failure(
    runSessionFsAction({ core }, { session_id: session.id, tail: 'fs:open-in' }, { app_id: 'vscode', path: 'src/main.ts' }, host),
  );
  expect([refused.code, refused.message]).toEqual([ErrorCode.INTERNAL_ERROR, 'failed to open in vscode: spawn code ENOENT']);
  expect(failures).toEqual([{ session_id: session.id, app_id: 'vscode', error: cause }]);

  const plain = runSessionFsAction({ core }, { session_id: session.id, tail: 'fs:open' }, { path: 'src/main.ts' }, host);
  await expect(plain).rejects.toBe(cause);
});
