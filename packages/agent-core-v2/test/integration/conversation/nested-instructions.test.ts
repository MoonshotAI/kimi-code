import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deferred, removeDirectory, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, batch, edit, glob, grep, read, say, write, type ModelRequest, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { dirname, join, relative } from 'pathe';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostFileSystem, IAgentEnvironmentService, IAgentLoopService, ISessionInstructionsProvider } from '#/index';
import { Emitter } from '#/_base/event';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { fakeEnvironment, stubAgentEnvironment } from '../../environment/stubs';
import {
  agentService,
  createCommandRunner,
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  InMemoryWireRecordPersistence,
  MOCK_PROVIDER,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  sessionService,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

type Changes = Parameters<Parameters<ISessionInstructionsProvider['onDidChange']>[0]>[0];

const model = useTestkitModel();
let root: string;
let home: string;
let work: string;
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let changes: Emitter<Changes>;
let program: { readonly runs?: () => Promise<void>; readonly prints?: string };

/** Starts what `program` says, whatever the command is. */
const processRunner: ReturnType<typeof createCommandRunner> = {
  ...createCommandRunner(''),
  spawn: async (...args) => {
    const { runs, prints = '' } = program;
    const started = await createCommandRunner(prints).spawn(...args);
    return { ...started, wait: async () => { await runs?.(); return started.wait(); } };
  },
};

const at = (path: string) => join(work, path);

/** Writes files of the project. A path without content gets a line of text. */
async function put(...files: (string | readonly [path: string, content: string])[]): Promise<void> {
  for (const file of files) {
    const [path, content] = typeof file === 'string' ? [file, 'Some text.\n'] : file;
    await mkdir(dirname(at(path)), { recursive: true });
    await writeFile(at(path), content);
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nested-instructions-'));
  home = join(root, 'home');
  work = join(root, 'work');
  // Glob and Grep use the search program that Kimi Code installed in its home directory.
  await put([`../home/bin/${process.platform === 'win32' ? 'rg.exe' : 'rg'}`, '']);
  vi.stubEnv('KIMI_CODE_HOME', home);
  await mkdir(at('.git'), { recursive: true });
  await put('../home/AGENTS.md', 'AGENTS.md', 'index.ts');
  telemetry = [];
  program = {};
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await session.dispose();
  await removeDirectory(root);
});

function services(): TestAgentInput[] {
  const loaded = [join(home, 'AGENTS.md'), at('AGENTS.md')];
  changes = new Emitter();
  return [
    homeDirServices(home),
    hostEnvironmentServices(home),
    telemetryServices(recordingTelemetry(telemetry)),
    execEnvServices({ hostFs: new HostFileSystem(), processRunner }),
    // What a session loads when it starts. Unlike the usual one of these tests, this one also tells when a file changes.
    sessionService(ISessionInstructionsProvider, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      agentsMd: loaded.map((path) => `<!-- From: ${path} -->\nSome text.`).join('\n\n'),
      agentsMdWarning: undefined,
      agentsMdPaths: loaded,
      onDidChange: changes.event,
    }),
    { cwd: work, model: model() },
  ];
}

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(...services(), permissionModeServices('yolo'), ...inputs);
  // The instructions at the top of the project become part of the system prompt.
  await session.get(IAgentLoopService).bindProfile({ profile: 'agent', model: MOCK_PROVIDER.model });
}

const settled = () => session.get(IAgentLoopService).settled();
const NOTE = 'apply to paths accessed by your recent tool call';

/** The instructions this request points the model to, as paths in the project. */
function told(request: ModelRequest): string[] {
  expect(request.texts('tool').filter((text) => text.includes(NOTE))).toEqual([]);
  return request.remindersSinceReply.filter((text) => text.includes(NOTE))
    .flatMap((text) => [...text.matchAll(/^- (.+)$/gm)].map(([, path]) => relative(work, path!)));
}

/** Plays a turn and returns the instructions the model is pointed to after each of its steps. */
async function play(...steps: ScriptedStep[]): Promise<string[][]> {
  const sent = model().requests('main').length;
  model().script(...steps, say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: `Go on after ${sent}.` }] });
  await settled();
  const [first, ...later] = model().requests('main').slice(sent).map(told);
  expect(first).toEqual([]);
  return later;
}

const shown = () => telemetry.filter(({ event }) => event === 'agents_md_reminder_shown').map(({ properties }) => [properties?.['turn_id'], properties?.['tool_name'], properties?.['reminded_count']]);

/** The instructions of a package, as the model is pointed to them. */
const of = (name: string) => `packages/${name}/AGENTS.md`;
const inside = (name: string, file = 'src/index.ts') => at(`packages/${name}/${file}`);
const packages = (...names: string[]) => put(...names.flatMap((name) => [of(name), `packages/${name}/src/index.ts`]));

async function compact(): Promise<void> {
  model().lane('compaction').script(say('Summary.'));
  const compacted = session.once('compaction.completed');
  await session.rpc.beginCompaction({});
  await compacted;
}

it('the model is pointed to the instructions of a folder when it touches something in it', async () => {
  const names = ['read', 'missing', 'edit', 'write', 'glob', 'grep'];
  await packages(...names);
  await open();
  expect(await play(
    read(at('index.ts')), glob('**/*.ts'),
    read(inside('read')), read(inside('missing', 'none.ts')),
    edit({ path: inside('edit'), old_string: 'Some', new_string: 'Any' }), write({ path: inside('write', 'new/deep/index.ts'), content: 'x' }),
    glob({ pattern: '**/*.ts', path: at('packages/glob') }), grep({ pattern: 'Some', path: inside('grep') }),
  )).toEqual([[], [], ...names.map((name) => [of(name)])]);
  expect(shown()).toEqual(['Read', 'Read', 'Edit', 'Write', 'Glob', 'Grep'].map((name) => [0, name, 1]));
});

it('commands that list folders count as well, as long as it is clear which ones', async () => {
  const clear = [
    'ls packages/APP', 'ls "packages/APP"', 'ls packages/APP > out.txt', 'FOO=bar ls packages/APP', 'tree "WORK/packages/APP"', 'find packages/APP -name "*.ts"',
    'find -L packages/APP -name "*.ts"', 'find -H -P packages/APP -type f', 'find -- packages/APP -name size', 'ls -- packages/APP',
    'ls -w 80 packages/APP', 'ls --sort size packages/APP', 'ls --sort=size packages/APP', 'ls -L packages/APP', 'tree -L 2 packages/APP',
    'cd packages && ls APP', 'cd packages && cd APP && ls', 'cd packages/APP && find', 'cd packages/APP/src && ls ../../APP', 'cd $DIR && cd "WORK/packages" && ls APP',
    'cd /tmp | ls packages/APP', { command: 'git status', cwd: 'packages/APP' }, { command: 'ls "src', cwd: 'packages/APP' },
  ];
  const unclear = [
    'echo packages/APP', 'cat packages/APP | grep foo', 'ls $DIR/packages/APP', 'ls packages/APP/*.ts', `ls 'packages/APP/*.ts'`, 'ls packages/APP\\*', 'ls $(pwd)/packages/APP',
    'cd $DIR && ls packages/APP', 'cd ~/none && ls packages/APP', 'cd - && ls packages/APP', '/bin/ls packages/APP', './ls packages/APP', `cd packages/APP && ls '*.ts'`, 'ls packages/APP &&',
    'sudo ls packages/APP', '! ls packages/APP', '(cd packages && ls APP)', 'if [ -f x ]; then ls packages/APP; fi',
  ];
  // Each command has a package of its own. A size or a depth that looks like a folder is none.
  const commands = [...clear, ...unclear].map((command, index) => {
    const own = (text: string) => text.replaceAll('APP', `p${index}`).replace('WORK', work);
    return typeof command === 'string' ? { command: own(command) } : { command: command.command, cwd: own(command.cwd) };
  });
  await packages(...commands.map((_, index) => `p${index}`));
  await put('80/AGENTS.md', 'size/AGENTS.md', '2/AGENTS.md', '../home/notes/AGENTS.md');
  await open();
  const after = await play(...commands.map((args) => bash(args)), bash('cd && ls notes'));
  expect(after.map((paths, index) => [commands[index]?.command ?? 'home', paths])).toEqual([
    ...commands.map(({ command }, index) => [command, index < clear.length ? [of(`p${index}`)] : []]),
    ['home', ['../home/notes/AGENTS.md']],
  ]);
});

it('commands name folders in the way of Git Bash on Windows', async () => {
  await packages('app', 'web');
  // The files of drive C are those of the test folder.
  const files = new HostFileSystem();
  const drive = new Proxy(files, {
    get: (target, name: keyof HostFileSystem) => typeof target[name] !== 'function' ? target[name] : (...args: unknown[]) => (
      (target[name] as (...values: unknown[]) => unknown).call(target, ...args.map((arg) => typeof arg === 'string' ? arg.replace(/^C:/, root) : arg))
    ),
  });
  await open(hostEnvironmentServices(home, 'win32'), execEnvServices({ hostFs: drive, processRunner }), { cwd: 'C:/work' });
  model().script(bash('ls /cygdrive/c/work/packages/app'), bash({ command: 'git status', cwd: '/c/work/packages/web' }), say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  await settled();
  expect(model().requests('main').map((request) => request.remindersSinceReply.filter((text) => text.includes(NOTE)))).toEqual([
    [], [expect.stringContaining('- C:/work/packages/app/AGENTS.md\n')], [expect.stringContaining('- C:/work/packages/web/AGENTS.md\n')],
  ]);
});

it('in a remote environment the folders are those of its own working directory', async () => {
  await packages('app', 'web');
  let connected = true;
  const environment = Object.assign(fakeEnvironment('remote', '1', { host: { homeDir: home, shellPath: '/bin/bash' } }), { fs: new HostFileSystem(), process: processRunner });
  const bound = stubAgentEnvironment(environment, { workDir: work });
  const remote: IAgentEnvironmentService = {
    ...bound,
    acquire: (required) => {
      if (!connected) throw new Error('The remote environment is not connected.');
      return bound.acquire(required);
    },
  };
  await open(agentService(IAgentEnvironmentService, remote), { cwd: join(root, 'local') });
  expect(await play(bash('ls packages/app'))).toEqual([[of('app')]]);
  // The connection drops while the command runs, so nothing can be looked up.
  program = { runs: async () => { connected = false; } };
  expect(await play(bash('ls packages/web'))).toEqual([[]]);
  connected = true;
});

it('which files count as instructions, and for which folders', async () => {
  await put('both/AGENTS.md', 'both/.kimi-code/AGENTS.md', ['empty/AGENTS.md', ''], ['blank/AGENTS.md', '  \n\t \n']);
  await put('vendor/AGENTS.md', 'vendor/lib/.git/HEAD', 'vendor/lib/AGENTS.md', '../outside/AGENTS.md', '../outside/leaf/AGENTS.md');
  await put('../home/pkg/AGENTS.md', '../home/pkg/index.ts', '../target/AGENTS.md');
  await symlink(join(root, 'target'), at('link'), 'junction');
  await open();
  const folders = {
    [at('both')]: ['both/.kimi-code/AGENTS.md', 'both/AGENTS.md'],
    [at('empty')]: [],
    [at('blank')]: [],
    [at('vendor/lib')]: ['vendor/lib/AGENTS.md'],
    [join(root, 'outside/leaf')]: ['../outside/leaf/AGENTS.md'],
    [at('link')]: ['link/AGENTS.md'],
    '~/pkg': ['../home/pkg/AGENTS.md'],
    // The instructions of the user are part of the system prompt too.
    [home]: [],
  };
  const after = await play(...Object.keys(folders).map((folder) => read(`${folder}/index.ts`)));
  expect(after.map((paths) => paths.toSorted())).toEqual(Object.values(folders));
  expect(shown()[0]).toEqual([0, 'Read', 2]);
});

it('the model is pointed to the same instructions once, until that is no longer in the conversation', async () => {
  await packages('app', 'web');
  await open();
  expect(await play(read(inside('app')), read(inside('app', 'other.ts')), read(inside('web')))).toEqual([[of('app')], [], [of('web')]]);
  expect(await play(read(inside('app')))).toEqual([[]]);
  await compact();
  expect(await play(read(at('index.ts')), read(inside('app')), read(inside('app', 'other.ts')))).toEqual([[], [of('app')], []]);

  await session.rpc.clearContext({});
  model().expectCacheBreak('the conversation starts over', { at: 'history' });
  expect(await play(read(at('index.ts')), read(inside('app')))).toEqual([[], [of('app')]]);
  // Each file counts once in the telemetry, however often the model is pointed to it.
  expect(shown()).toEqual([[0, 'Read', 1], [0, 'Read', 1]]);
});

it('after an undo the model still learns about the instructions, and only once', async () => {
  await packages('app');
  await open();
  await play(read(at('index.ts')));
  expect(await play(read(inside('app')))).toEqual([[of('app')]]);
  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  model().expectCacheBreak('the turn was undone', { at: 'history' });
  model().script(read(inside('app')), say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Read it again.' }] });
  await settled();
  expect(model().requests('main').at(-1)!.texts('user').filter((text) => text.includes(NOTE))).toEqual([expect.stringContaining(at(of('app')))]);
});

it('reading or writing the instructions themselves is no reason to point to them', async () => {
  await packages('app', 'web', 'cli');
  await put('packages/new/index.ts', 'packages/late/index.ts');
  await open();
  const file = (name: string) => read(at(of(name)));
  expect(await play(
    file('app'), read(inside('app')),
    write({ path: at(of('new')), content: 'New rules.\n' }), read(inside('new')),
    batch(read(inside('web')), file('web')), batch(file('cli'), read(inside('cli'))), read(inside('cli', 'other.ts')),
    file('late'),
  )).toEqual([[], [of('app')], [], [of('new')], [], [], [of('cli')], []]);
  await put(of('late'));
  expect(await play(read(inside('late')))).toEqual([[of('late')]]);

  // A change that fails does not show the model what the file says.
  await packages('strict');
  expect(await play(edit({ path: at(of('strict')), old_string: 'No such rule.', new_string: 'Any.' }), read(inside('strict')))).toEqual([[of('strict')], []]);
});

it('calls of one message that touch the same folder point to its instructions once', async () => {
  await packages('app', 'web');
  await open();
  const same = read(inside('web'));
  expect(await play(batch(read(inside('app')), read(inside('app', 'other.ts'))), batch(same, same))).toEqual([[of('app')], [of('web')]]);
  expect(shown()).toEqual([[0, 'Read', 1], [0, 'Read', 1]]);
});

it('a long result keeps its length limit, and the instructions come after it', async () => {
  await packages('app');
  await open();
  program = { prints: 'x'.repeat(60_000) };
  expect(await play(bash('ls packages/app'))).toEqual([[of('app')]]);
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([expect.stringContaining('output_path: ')]);
});

it('instructions that appear or go while the model works count from the next time it touches the folder', async () => {
  await packages('app', 'web');
  await rm(at(of('app')));
  await open();
  const change = (path: string, action: Changes[number]['action']) => changes.fire([{ path: at(path), action, kind: 'file' }]);
  await put(of('app'));
  change(of('app'), 'created');
  expect(await play(read(at('index.ts')), read(inside('app')))).toEqual([[], [of('app')]]);
  await rm(at(of('app')));
  change(of('app'), 'deleted');
  await compact();
  expect(await play(read(inside('app')))).toEqual([[]]);

  // The model removes the file in the same message that reads its neighbor, right after the file was found.
  const found = shown().length + 1;
  program = { runs: async () => {
    await expect.poll(() => shown().length, { timeout: TIMEOUTS.wait }).toBe(found);
    await rm(at(of('web')));
    change(of('web'), 'deleted');
  } };
  expect(await play(batch(read(inside('web')), bash('rm packages/web/AGENTS.md')))).toEqual([[]]);
  await put('.kimi-code/AGENTS.md');
  expect(await play(read(at('index.ts')))).toEqual([['.kimi-code/AGENTS.md']]);
});

it('a call that never ran points to nothing', async () => {
  await packages('app', 'web');
  await open(permissionRulesServices([{ decision: 'deny', pattern: `Read(${at('packages/web/**')})`, scope: 'user' }]));
  expect(await play(read(inside('web')))).toEqual([[]]);
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([expect.stringContaining('denied')]);

  const started = deferred();
  const stopped = deferred();
  program = { runs: async () => { started.resolve(); await stopped.promise; } };
  model().script(batch(bash('sleep 60'), read(inside('app'))));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  await started.promise;
  await session.rpc.cancel({});
  stopped.resolve();
  await settled();
  program = {};
  expect(shown()).toEqual([]);
  expect(await play(read(inside('app')))).toEqual([[of('app')]]);
});

it('a subagent is pointed to the instructions on its own', async () => {
  await packages('app');
  await open();
  model().lane('subagent').script(read(inside('app')), say('Read it.'));
  expect(await play(read(inside('app')), subagent({ description: 'Read', prompt: 'Read the package.' }))).toEqual([[of('app')], []]);
  expect(model().requests('subagent').map(told)).toEqual([[], [of('app')]]);
});

it.each([
  ['saved today', (record: Record<string, unknown>) => record, [[], [of('app')]]],
  ['saved before sessions listed their instructions', ({ agentsMdPaths: _paths, ...record }: Record<string, unknown>) => (
    'agentsMdFiles' in record ? { ...record, agentsMdFiles: null, agentsMdHash: null } : record
  ), [['AGENTS.md'], [of('app')]]],
])('a reopened session %s knows which instructions it started with', async (_, older, expected) => {
  await packages('app');
  await open();
  expect(await play()).toEqual([]);
  const records = (await session.persistedWireRecords()).map((record) => older(record as never)) as never;
  await session.dispose();
  session = await openTestAgent(...services(), permissionModeServices('yolo'), { persistence: new InMemoryWireRecordPersistence(records), autoConfigure: false });
  await session.restorePersisted();
  expect(await play(read(at('index.ts')), read(inside('app')))).toEqual(expected);
});
