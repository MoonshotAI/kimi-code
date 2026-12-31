import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createServerLogger } from '@moonshot-ai/kap-server';
import { removeDirectory, until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapClient } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, say, startFakeModel } from '@moonshot-ai/testkit/model';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.2.3', isPackaged: false, getAppPath: () => '/app', getPath: () => '/user-data', hasSingleInstanceLock: () => true },
  session: { defaultSession: { resolveProxy: async () => 'DIRECT' } },
}));
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../src/main/diagnostics/telemetry', () => ({
  wireDesktopTelemetry: async () => null,
}));
vi.mock('../../../src/engine/windows-bash-runtime', () => ({
  resolveWindowsBashEnv: async () => undefined,
  logWindowsBashSelection: async () => {},
  pruneUnusedWindowsBashRuntimes: async () => {},
}));
vi.mock('../../../src/main/browser/browser-agent-control', () => ({
  browserAgentControl: { enabled: () => false, onDidChange: () => () => undefined },
  browserSubagentControl: { enabled: () => false, onDidChange: () => () => undefined },
  setBrowserAgentControlPolicy: vi.fn(),
  setBrowserSubagentControlPolicy: vi.fn(),
}));

import { startDesktopServer } from '../../../src/main/server/embedded-server';
import { desktopServerSecret } from '../../../src/main/server/server-auth';

interface WireRecord {
  readonly type: string;
  readonly info?: { readonly taskId: string; readonly status: string };
}

async function wireOf(home: string, sessionId: string): Promise<readonly WireRecord[]> {
  const files = await readdir(join(home, 'sessions'), { recursive: true });
  const wire = files.find((file) => file.includes(sessionId) && file.endsWith(join('agents', 'main', 'wire.jsonl')));
  if (wire === undefined) return [];
  const text = await readFile(join(home, 'sessions', wire), 'utf8');
  return text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as WireRecord);
}

it('stops the engine before it kills child processes, so a command it kills is not reported to the model as a failure', async () => {
  vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'inline');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_SEARCH_WORKER', 'false');
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_PERSISTENCE_MINIDB_READMODEL', 'false');
  const root = await mkdtemp(join(tmpdir(), 'desktop-kill-children-'));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  await Promise.all([mkdir(home), mkdir(workspace)]);
  vi.stubEnv('KIMI_CODE_HOME', home);
  const model = await startFakeModel();
  let handle: Awaited<ReturnType<typeof startDesktopServer>> | undefined;
  try {
    await writeKimiConfig(home,{ ...fakeModelConfig(model), promptPrediction: { enabled: false } });
    handle = await startDesktopServer({ logger: createServerLogger({ level: 'silent' }) });
    const server = handle;
    const kap = new KapClient({ origin: () => server.origin, token: desktopServerSecret });
    model.script(bash({ command: 'sleep 300', description: 'Run the long build', run_in_background: true }), say('The build is running.'));
    const session = await kap.createSession({ cwd: workspace });
    await kap.prompt(session.id, 'Start the long build in the background.', { permissionMode: 'yolo' });
    await until('the turn to end with the build still running', async () => {
      const current = await kap.session(session.id);
      return current.activity === 'background' && current.last_turn_outcome === 'completed';
    });

    server.killChildProcessesSync();

    const ended = await until('the killed build to be recorded', async () =>
      (await wireOf(home, session.id)).find((record) => record.type === 'task.terminated'),
    );
    expect(ended.info?.status).toBe('killed');
    await server.close();
    handle = undefined;
    model.verify();
  } finally {
    await handle?.close();
    await model.close();
    await removeDirectory(root);
  }
}, 30_000);
