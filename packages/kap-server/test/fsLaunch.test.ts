import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { launchDetached, openFileCommandFor, openInAppCommandFor, revealFileCommandFor } from '../src/lib/fileLaunch';
import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

vi.mock('../src/lib/fileLaunch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/fileLaunch')>()),
  launchDetached: vi.fn(),
}));

interface Envelope {
  code: number;
  msg: string;
  data: unknown;
}

describe('opening workspace files outside the app', () => {
  let home: string;
  let work: string;
  let server: RunningServer;
  let sessionId: string;

  async function post(path: string, body: unknown): Promise<Envelope> {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/${path}`, {
      method: 'POST',
      headers: authHeaders(server, { 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    });
    return (await response.json()) as Envelope;
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-fs-launch-home-'));
    work = await realpath(await mkdtemp(join(tmpdir(), 'kimi-fs-launch-work-')));
    await mkdir(join(work, 'src'));
    await writeFile(join(work, 'src', 'main.ts'), 'export {};\n');
    vi.stubEnv('KIMI_CODE_HOME', home);
    server = await startServer({ hostIdentity: TEST_HOST_IDENTITY, host: '127.0.0.1', port: 0, homeDir: home, logLevel: 'silent' });
    const created = await post('sessions', { metadata: { cwd: work } });
    if (created.code !== 0) throw new Error(`could not create a session: ${created.msg}`);
    sessionId = (created.data as { id: string }).id;
  });

  afterAll(async () => {
    await server.close();
    await removeDirectory(home);
    await removeDirectory(work);
  });

  beforeEach(() => {
    vi.stubEnv('KIMI_CODE_EDITOR', 'code');
    vi.mocked(launchDetached).mockReset().mockResolvedValue();
  });

  const file = () => join(work, 'src', 'main.ts');

  it.each([
    { action: 'open', body: { path: 'src/main.ts', line: 7 }, data: { opened: true }, command: () => openFileCommandFor(file(), 7) },
    { action: 'reveal', body: { path: 'src/main.ts' }, data: { revealed: true }, command: () => revealFileCommandFor(file()) },
    {
      action: 'open-in',
      body: { app_id: 'vscode', path: 'src/main.ts', line: 7 },
      data: { opened: true },
      command: () => openInAppCommandFor('vscode', file(), { line: 7, isDirectory: false }),
    },
    {
      action: 'open-in',
      body: { app_id: 'finder', path: 'src' },
      data: { opened: true },
      command: () => openInAppCommandFor('finder', join(work, 'src'), { isDirectory: true }),
    },
  ])('fs:$action launches the file the user picked: $body', async ({ action, body, data, command }) => {
    expect(await post(`sessions/${sessionId}/fs:${action}`, body)).toMatchObject({ code: 0, data });

    expect(launchDetached).toHaveBeenCalledExactlyOnceWith(command());
  });

  it.each(['open', 'reveal', 'open-in'])('fs:%s launches nothing for a file that is not there', async (action) => {
    const response = await post(`sessions/${sessionId}/fs:${action}`, { app_id: 'vscode', path: 'src/gone.ts' });

    expect(response.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);
    expect(launchDetached).not.toHaveBeenCalled();
  });

  it('names the app that could not be started', async () => {
    vi.mocked(launchDetached).mockRejectedValue(new Error('spawn code ENOENT'));

    const response = await post(`sessions/${sessionId}/fs:open-in`, { app_id: 'vscode', path: 'src/main.ts' });

    expect(response).toMatchObject({ code: ErrorCode.INTERNAL_ERROR, msg: 'failed to open in vscode: spawn code ENOENT' });
  });
});
