import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import {
  createGitWorktree,
  fakeMcpServer,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  mergeKimiConfig,
  readMcpStarts,
  TestProcess,
  writeKimiConfig,
  type McpServerEntry,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, type FakeModel } from '@moonshot-ai/testkit/model';

const CWD_TOOL = { name: 'get_cwd', description: 'Returns the server process cwd', reply: { text: { cwd: true } } } as const;

export function cwdServer(name: string, startLog: string): McpServerEntry {
  return fakeMcpServer(name, { tools: [CWD_TOOL], startLog });
}

type Checkout = 'main' | 'worktree';
type Place = Checkout | 'src' | 'worktreeSrc';

interface PrintSession {
  readonly session: string;
  readonly cwd: Place;
  readonly environment?: 'local' | 'loopback';
  readonly environmentCwd?: Place;
  readonly relativePath?: true;
  readonly servers: Checkout;
}

export const PROJECT_SERVERS: Readonly<Record<Checkout, readonly string[]>> = { main: ['home', 'shared'], worktree: ['worktree'] };

export const SESSIONS: readonly PrintSession[] = [
  { session: 'in the main checkout', cwd: 'main', servers: 'main' },
  { session: 'in a subdirectory', cwd: 'src', servers: 'main' },
  { session: 'in a worktree', cwd: 'worktree', servers: 'worktree' },
  { session: 'in a subdirectory of a worktree', cwd: 'worktreeSrc', servers: 'worktree' },
  { session: 'on the local environment', cwd: 'src', environment: 'local', servers: 'main' },
  { session: 'pinned to a subdirectory', cwd: 'main', environment: 'local', environmentCwd: 'src', servers: 'main' },
  { session: 'pinned to a relative subdirectory', cwd: 'main', environment: 'local', environmentCwd: 'src', relativePath: true, servers: 'main' },
  { session: 'pinned to a worktree', cwd: 'main', environment: 'local', environmentCwd: 'worktree', servers: 'worktree' },
  { session: 'in a subdirectory, run remotely', cwd: 'src', environment: 'loopback', environmentCwd: 'worktree', servers: 'main' },
  { session: 'in a worktree, run remotely', cwd: 'worktree', environment: 'loopback', environmentCwd: 'main', servers: 'worktree' },
];

export async function preparePrint(model: FakeModel, testHome: TestHome) {
  await model.listen();
  const root = await realpath(testHome.root);
  const dirs: Readonly<Record<Place, string>> = {
    main: join(root, 'workspace'),
    src: join(root, 'workspace', 'src'),
    worktree: join(root, 'workspace-fix'),
    worktreeSrc: join(root, 'workspace-fix', 'src'),
  };
  const { entry, imports = [], env = {} } = kimiCliCommand();
  await writeKimiConfig(testHome.dataDir, mergeKimiConfig(fakeModelConfig(model), {
    extra: {
      environments: {
        loopback: {
          command: process.execPath,
          args: [...imports.flatMap((specifier) => ['--import', specifier]), entry, 'exec-server', '--listen', 'stdio'],
          env,
        },
      },
    },
  }));
  await createGitWorktree({ main: dirs.main, worktree: dirs.worktree });
  const startLog = join(testHome.root, 'mcp-starts.jsonl');
  const writeMcpJson = async (file: string, name: string) => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      mcpServers: { [name]: cwdServer(name, startLog) },
    }));
  };
  await writeMcpJson(join(testHome.dataDir, 'mcp.json'), 'user');
  await writeMcpJson(join(dirs.main, '.mcp.json'), 'shared');
  await writeMcpJson(join(dirs.main, '.kimi-code', 'mcp.json'), 'home');
  await writeMcpJson(join(dirs.worktree, '.kimi-code', 'mcp.json'), 'worktree');
  for (const subdir of [dirs.src, dirs.worktreeSrc]) await writeMcpJson(join(subdir, '.kimi-code', 'mcp.json'), 'planted');
  return {
    dirs,
    startLog,
    started: async () => (await readMcpStarts(startLog)).map((start) => `${start.server} ${start.cwd}`).toSorted(),
    start: ({ cwd, environment, environmentCwd, relativePath }: PrintSession, set: Readonly<Record<string, string | undefined>> = {}) =>
      TestProcess.start({
        label: 'kimi -p',
        command: kimiCliCommand(),
        args: [
          ...(environment === undefined ? [] : ['--environment', environment]),
          ...(environmentCwd === undefined
            ? []
            : ['--environment-cwd', relativePath ? relative(dirs[cwd], dirs[environmentCwd]) : dirs[environmentCwd]]),
          '-p',
          'hello',
        ],
        cwd: dirs[cwd],
        env: kimiCliEnv(testHome, set),
        logDir: testHome.root,
        fetchStubs: kimiServiceStubs(),
      }),
  };
}
