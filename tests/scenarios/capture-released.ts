import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

import {
  corpusDirectory,
  createTestHome,
  isBinaryCorpusFile,
  RELEASED_PACKAGE,
  RELEASED_PROMPT,
  RELEASED_WORKSPACE,
  sha256,
  templateOf,
  type CapturedPaths,
  type CorpusManifest,
} from '@moonshot-ai/testkit/fixtures';
import { createFakeModel } from '@moonshot-ai/testkit/model';

import { contextOf } from './support/released-corpus';
import { describeStep, firstSentForms, RICH_STEPS, writeInteractiveSession, writeRichSession, writerTurns, writeToolSession } from './support/released-writer';

const SESSION_FOLDERS_LEFT_OUT = new Set(['logs', 'presence']);

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${result.stderr}`);
  return result.stdout;
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/')).toSorted();
}

function templated(content: string, paths: CapturedPaths, machinePaths: readonly string[], name: string): string {
  const template = templateOf(content, paths);
  const leaked = machinePaths.filter((path) => template.includes(path));
  if (leaked.length > 0) throw new Error(`${name} still contains ${leaked.join(', ')} from this machine after templating`);
  return template;
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, interactive: { type: 'boolean', default: false }, tools: { type: 'boolean', default: false } } });
const [version] = positionals;
if (version === undefined || positionals.length !== 1 || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Usage: pnpm qa:capture-released <released version> [--interactive | --tools] [--out <directory>]');
}
if (values.interactive && values.tools) throw new Error('--interactive and --tools are two recipes; pick one');
const recipe = values.interactive ? 'interactive' : values.tools ? 'tools' : 'rich';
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

  const writer = { interactive: writeInteractiveSession, tools: writeToolSession, rich: writeRichSession }[recipe];
  const { session, workspace } = await writer({ spec, entry, work, model });

  const sessionDir = `sessions/${session.workspaceKey}/${session.id}`;
  const sessionFiles = (await filesUnder(join(work.dataDir, sessionDir))).filter((file) => !file.split('/').some((part) => SESSION_FOLDERS_LEFT_OUT.has(part)));
  const retained = [...['projects.json', 'workspaces.json', 'session_index.jsonl'].filter((file) => existsSync(join(work.dataDir, file))), ...sessionFiles.map((file) => `${sessionDir}/${file}`)];
  const paths: CapturedPaths = {
    dataDir: [...new Set([work.dataDir, await realpath(work.dataDir)])],
    workspace: [...new Set([workspace, await realpath(workspace)])],
    home: [...new Set([work.home, await realpath(work.home)])],
  };
  const captureName = basename(work.root);
  const machinePaths = [captureName, encodeURIComponent(captureName), homedir()];
  const captured = new Map<string, string | Uint8Array>();
  for (const file of retained) {
    const content = await readFile(join(work.dataDir, file));
    captured.set(file, isBinaryCorpusFile(file) ? content : templated(content.toString('utf8'), paths, machinePaths, file));
  }
  if (recipe === 'rich') {
    const lastSent = contextOf(model.requests('main').at(-1)!.view.messages);
    captured.set('expected/first-sent.json', templated(`${JSON.stringify(firstSentForms(model.requests('main')), null, 2)}\n`, paths, machinePaths, 'expected/first-sent.json'));
    captured.set('expected/last-sent.json', templated(`${JSON.stringify(lastSent, null, 2)}\n`, paths, machinePaths, 'expected/last-sent.json'));

    captured.set('expected/turns.json', templated(`${JSON.stringify(await writerTurns(entry, work, session), null, 2)}\n`, paths, machinePaths, 'expected/turns.json'));
  }

  const files: Record<string, string> = {};
  for (const [file, template] of captured) {
    await mkdir(dirname(join(target, file)), { recursive: true });
    await writeFile(join(target, file), template);
    files[file] = sha256(template);
  }
  const manifest: CorpusManifest = { writer: spec, integrity: registered, sessionId: session.id, recipe, files };
  await writeFile(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(target, 'README.md'), [
    '# Released conversation fixture',
    '',
    `The npm distribution of ${spec} wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.`,
    '',
    ...(recipe === 'tools' ? [
      `\`pnpm qa:capture-released ${version} --tools\` installed the release without install scripts and started its web server (\`kimi web\`) in an isolated test home with a loopback provider. A client created the session, sent '${RELEASED_PROMPT}' and gave the session the same text as its title, all through the REST API of the release; the server then shut down normally. The title and the last prompt are what the session lists show.`,
      '',
      'In its one turn the model called TodoList with an empty argument string and ReadMediaFile on a 1200×900 PNG, then answered. Files under `blobs/` and `media/` are the bytes the release wrote; no path in them is replaced.',
      '',
    ] : recipe === 'interactive' ? [
      `\`pnpm qa:capture-released ${version} --interactive\` installed the release without install scripts and started its KAP server in an isolated test home with a loopback provider.`,
      '',
      'The server created a titled session, completed one user turn, and shut down normally. Its persisted state includes the title and last prompt used by session lists, and the wire retains the original question and reply.',
      '',
    ] : [
      `\`pnpm qa:capture-released ${version}\` installed the package without install scripts and drove its dist/main.mjs in an \`${RELEASED_WORKSPACE}\` workspace, with a temporary HOME, a separate KIMI_CODE_HOME, TZ=UTC and a loopback testkit provider. The first \`-p\` run created the session; every later step used the same session:`,
      '',
      ...RICH_STEPS.map(describeStep),
      '',
      'The provider read a small log, the session was compacted, and then the provider wrote and edited a file, ran a command, updated the todo list, rejected one request with HTTP 401, ran a subagent and completed a goal. The whole session directory except presence files and diagnostic logs was kept, with the project registry and session index.',
      '',
      `\`expected/last-sent.json\` holds the messages, without the system prompt, of the last main request ${spec} sent, exactly as sent: by then ${spec} had restored everything before the goal from disk. \`expected/first-sent.json\` holds the same messages, each in the first form ${spec} sent it, matched by tool call id, by the ids of its calls, or by identical text. The two differ where ${spec} sent a restored message differently from how it first sent it. \`expected/turns.json\` holds the turns ${spec} itself returned from its KAP server for this session. Tests require every message the current version sends for this history to match one of the two forms, and its turns to match \`expected/turns.json\`.`,
      '',
    ]),
    'The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.',
    '',
  ].join('\n'));
  process.stdout.write(`Captured ${spec} into ${target}\n`);
} finally {
  await model.close();
  await work.remove();
}
