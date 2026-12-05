import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { createTestHome, kimiCliEnv, kimiServiceStubs, TestProcess, TIMEOUTS, until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import {
  agent,
  batch,
  bash,
  createFakeModel,
  edit,
  fakeModelConfig,
  httpError,
  read,
  say,
  todoList,
  updateGoal,
  write,
  type FakeModel,
  type ModelRequest,
} from '@moonshot-ai/testkit/model';

import {
  contextOf,
  corpusDirectory,
  RELEASED_PACKAGE,
  RELEASED_WORKSPACE,
  RICH_FINAL_ANSWER,
  sha256,
  templateOf,
  type CapturedPaths,
  type ContextMessage,
  type CorpusManifest,
} from './support/released-corpus';

type RichStep = { readonly prompt: string; readonly exitCode: number } | { readonly compact: true };

const RICH_STEPS: readonly RichStep[] = [
  { prompt: 'Read a.log.', exitCode: 0 },
  { compact: true },
  { prompt: 'Write a note, check the workspace, edit the note and track the work.', exitCode: 0 },
  { prompt: 'Try the provider again.', exitCode: 1 },
  { prompt: 'Ask a helper to summarise the note.', exitCode: 0 },
  { prompt: '/goal Review the note.', exitCode: 0 },
];

const SESSION_FOLDERS_LEFT_OUT = new Set(['logs', 'presence']);
const SUBAGENT_PROMPT = 'Summarise notes.txt.';
const COMPACTION_INSTRUCTION = 'You are about to run out of context.';

interface CapturedSession {
  readonly workspaceKey: string;
  readonly id: string;
}

function writerEnv(work: TestHome): { readonly TZ: string; readonly TMPDIR: string } {
  return { TZ: 'UTC', TMPDIR: join(work.root, 'tmp') };
}

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr}`);
  return result.stdout;
}

async function onlyEntry(dir: string, matches: (name: string) => boolean): Promise<string> {
  const names = (await readdir(dir)).filter(matches);
  if (names.length !== 1) throw new Error(`Expected exactly one matching entry in ${dir}, found ${names.length}: ${names.join(', ')}`);
  return names[0]!;
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/')).toSorted();
}

function scriptRichSession(model: FakeModel): void {
  model.route('released-subagent', (request) => request.metadata?.agentRole === 'subagent' || request.firstUserText === SUBAGENT_PROMPT)
    .script(say('The note has one edited line.'));
  model.route('released-compaction', (request) => request.metadata?.stepReason === 'compact' || request.userTextsSinceReply.some((text) => text.includes(COMPACTION_INSTRUCTION)))
    .script(say('Summary: a.log was read.'));
  model.script(
    read('a.log'),
    say('Read the log.'),
    batch(write({ path: 'notes.txt', content: 'first line\n' }), bash('ls')),
    edit({ path: 'notes.txt', old_string: 'first line', new_string: 'edited line' }),
    todoList([{ title: 'Write the note', status: 'done' }, { title: 'Check the workspace', status: 'done' }]),
    say('The note is written and edited.'),
    httpError(401, { message: 'invalid test credentials' }),
    agent({ prompt: SUBAGENT_PROMPT, description: 'Summarise the note' }),
    say('The helper says the note has one edited line.'),
    batch(say('Reviewing the note.'), updateGoal('complete')),
    say(RICH_FINAL_ANSWER),
  );
}

async function runPrint(spec: string, entry: string, work: TestHome, workspace: string, args: readonly string[], exitCode: number): Promise<void> {
  const cli = TestProcess.start({
    label: `${spec} ${args.join(' ')}`,
    command: { entry },
    args,
    cwd: workspace,
    env: kimiCliEnv(work, writerEnv(work)),
    logDir: work.root,
    fetchStubs: kimiServiceStubs(),
  });
  const timer = setTimeout(() => void cli.forceKill(), TIMEOUTS.server);
  const exit = await cli.closed.finally(() => clearTimeout(timer));
  const blocked = await cli.networkViolations();
  if (blocked.length > 0) throw new Error(`${spec} tried to reach non-loopback addresses: ${blocked.join(', ')}`);
  if (exit.code !== exitCode) throw new Error(`${spec} exited with ${String(exit.code)} instead of ${exitCode}\n${cli.describe()}`);
}

async function wireTypes(work: TestHome, session: CapturedSession): Promise<string[]> {
  const wire = await readFile(join(work.dataDir, 'sessions', session.workspaceKey, session.id, 'agents', 'main', 'wire.jsonl'), 'utf8');
  return wire.trimEnd().split('\n').map((line) => (JSON.parse(line) as { type: string }).type);
}

async function compactThroughKap(entry: string, work: TestHome, session: CapturedSession): Promise<void> {
  const server = await KapProcess.start({ home: work, command: { entry }, env: writerEnv(work) });
  try {
    await server.compact(session.id);
    await until('the writer completes the manual compaction', async () => (await wireTypes(work, session)).includes('full_compaction.complete'));
  } finally {
    await server.close();
  }
}

function messageKey(message: ContextMessage): string {
  if (message.role === 'tool') return `tool ${message.callId ?? ''}`;
  if (message.calls !== undefined) return `${message.role} calls ${message.calls.map((call) => call.id).toSorted().join(' ')}`;
  return `${message.role} ${message.text}`;
}

function firstSentForms(requests: readonly ModelRequest[]): ContextMessage[] {
  const firstSent = new Map<string, ContextMessage>();
  for (const request of requests) {
    for (const message of contextOf(request.view.messages)) if (!firstSent.has(messageKey(message))) firstSent.set(messageKey(message), message);
  }
  return contextOf(requests.at(-1)!.view.messages).map((message) => firstSent.get(messageKey(message))!);
}

function templated(content: string, paths: CapturedPaths, machinePaths: readonly string[], name: string): string {
  const template = templateOf(content, paths);
  const leaked = machinePaths.filter((path) => template.includes(path));
  if (leaked.length > 0) throw new Error(`${name} still contains ${leaked.join(', ')} from this machine after templating`);
  return template;
}

function describeStep(step: RichStep): string {
  return 'compact' in step
    ? '- `POST /api/v1/sessions/{id}:compact` on its own KAP server (`kimi web`), waiting until the compaction completed'
    : `- \`kimi -S {id} -p '${step.prompt}'\` (exit code ${step.exitCode})`;
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
const [version] = positionals;
if (version === undefined || positionals.length !== 1 || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Usage: pnpm qa:capture-released <released version> [--out <directory>]');
}
if (process.env['CI'] !== undefined && process.env['CI'] !== '') throw new Error('Capture released corpora locally; CI only reads them');
if (process.platform === 'win32') throw new Error('Capture released corpora on macOS or Linux; templating only knows POSIX paths');
const target = values.out ?? corpusDirectory(version);
if (existsSync(target)) throw new Error(`${target} already exists; a released corpus is never rewritten`);

const work = await createTestHome('capture-released');
const model = createFakeModel({ checkPromptCache: false });
try {
  const spec = `${RELEASED_PACKAGE}@${version}`;
  const [packed] = JSON.parse(run('npm', ['pack', spec, '--json', '--pack-destination', work.root], work.root)) as { filename: string; integrity: string }[];
  const registered = JSON.parse(run('npm', ['view', spec, 'dist.integrity', '--json'], work.root)) as string;
  if (packed === undefined || packed.integrity !== registered) throw new Error(`The packed ${spec} does not match the registry integrity ${registered}`);
  run('npm', ['install', '--prefix', join(work.root, 'install'), '--ignore-scripts', '--no-audit', '--no-fund', join(work.root, packed.filename)], work.root);
  const entry = join(work.root, 'install', 'node_modules', ...RELEASED_PACKAGE.split('/'), 'dist', 'main.mjs');

  await model.listen();
  scriptRichSession(model);
  await writeKimiConfig(work.dataDir, fakeModelConfig(model, { type: 'openai' }));
  const workspace = join(work.root, RELEASED_WORKSPACE);
  await mkdir(workspace);
  await mkdir(writerEnv(work).TMPDIR);
  await writeFile(join(workspace, 'a.log'), `${Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n')}\n`);

  const sessions = join(work.dataDir, 'sessions');
  let session: CapturedSession | undefined;
  for (const step of RICH_STEPS) {
    if ('compact' in step) {
      if (session === undefined) throw new Error('The rich recipe compacts before any session exists');
      await compactThroughKap(entry, work, session);
      continue;
    }
    await runPrint(spec, entry, work, workspace, [...(session === undefined ? [] : ['-S', session.id]), '-p', step.prompt], step.exitCode);
    if (session === undefined) {
      const workspaceKey = await onlyEntry(sessions, (name) => name.startsWith(`wd_${RELEASED_WORKSPACE}_`));
      session = { workspaceKey, id: await onlyEntry(join(sessions, workspaceKey), (name) => name.startsWith('session_')) };
    }
  }
  if (session === undefined) throw new Error(`${spec} did not write a session`);
  model.verify();
  if (model.requests('released-subagent').length !== 1) throw new Error(`${spec} sent ${model.requests('released-subagent').length} subagent requests instead of one`);
  const applied = (await wireTypes(work, session)).filter((type) => type === 'context.apply_compaction').length;
  if (applied !== 1) throw new Error(`${spec} applied ${applied} compactions instead of one`);

  const sessionDir = `sessions/${session.workspaceKey}/${session.id}`;
  const sessionFiles = (await filesUnder(join(work.dataDir, sessionDir))).filter((file) => !file.split('/').some((part) => SESSION_FOLDERS_LEFT_OUT.has(part)));
  const retained = ['projects.json', 'session_index.jsonl', ...sessionFiles.map((file) => `${sessionDir}/${file}`)];
  const paths: CapturedPaths = {
    dataDir: [...new Set([work.dataDir, await realpath(work.dataDir)])],
    workspace: [...new Set([workspace, await realpath(workspace)])],
    home: [...new Set([work.home, await realpath(work.home)])],
  };
  const captureName = basename(work.root);
  const machinePaths = [captureName, encodeURIComponent(captureName), homedir()];
  const captured = new Map<string, string>();
  for (const file of retained) captured.set(file, templated(await readFile(join(work.dataDir, file), 'utf8'), paths, machinePaths, file));
  const lastSent = contextOf(model.requests('main').at(-1)!.view.messages);
  captured.set('expected/first-sent.json', templated(`${JSON.stringify(firstSentForms(model.requests('main')), null, 2)}\n`, paths, machinePaths, 'expected/first-sent.json'));
  captured.set('expected/last-sent.json', templated(`${JSON.stringify(lastSent, null, 2)}\n`, paths, machinePaths, 'expected/last-sent.json'));

  const server = await KapProcess.start({ home: work, command: { entry }, env: writerEnv(work) });
  try {
    captured.set('expected/turns.json', templated(`${JSON.stringify(await server.turns(session.id), null, 2)}\n`, paths, machinePaths, 'expected/turns.json'));
  } finally {
    await server.close();
  }

  const files: Record<string, string> = {};
  for (const [file, template] of captured) {
    await mkdir(dirname(join(target, file)), { recursive: true });
    await writeFile(join(target, file), template);
    files[file] = sha256(template);
  }
  const manifest: CorpusManifest = { writer: spec, integrity: registered, sessionId: session.id, recipe: 'rich', files };
  await writeFile(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(target, 'README.md'), [
    '# Released conversation fixture',
    '',
    `The npm distribution of ${spec} wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.`,
    '',
    `\`pnpm qa:capture-released ${version}\` installed the package without install scripts and drove its dist/main.mjs in an \`${RELEASED_WORKSPACE}\` workspace, with a temporary HOME, a separate KIMI_CODE_HOME, TZ=UTC and a loopback testkit provider. The first \`-p\` run created the session; every later step used the same session:`,
    '',
    ...RICH_STEPS.map(describeStep),
    '',
    'The provider read a small log, the session was compacted, and then the provider wrote and edited a file, ran a command, updated the todo list, rejected one request with HTTP 401, ran a subagent and completed a goal. The whole session directory except presence files and diagnostic logs was kept, with the project registry and session index.',
    '',
    `\`expected/last-sent.json\` holds the messages, without the system prompt, of the last main request ${spec} sent, exactly as sent: by then ${spec} had restored everything before the goal from disk. \`expected/first-sent.json\` holds the same messages, each in the first form ${spec} sent it, matched by tool call id, by the ids of its calls, or by identical text. The two differ where ${spec} sent a restored message differently from how it first sent it. \`expected/turns.json\` holds the turns ${spec} itself returned from its KAP server for this session. Tests require every message the current version sends for this history to match one of the two forms, and its turns to match \`expected/turns.json\`.`,
    '',
    'The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.',
    '',
  ].join('\n'));
  process.stdout.write(`Captured ${spec} into ${target}\n`);
} finally {
  await model.close();
  await work.remove();
}
