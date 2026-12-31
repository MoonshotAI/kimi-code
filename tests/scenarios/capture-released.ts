import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';

import {
  AFTER_UNDO_PROMPT,
  corpusDirectory,
  createTestHome,
  EVERYDAY_LAST_PROMPT,
  EVERYDAY_NOTE_PROMPT,
  EVERYDAY_SKILL,
  EVERYDAY_SKILL_ARGUMENTS,
  EVERYDAY_STOPPED_PROMPT,
  isBinaryCorpusFile,
  RELEASED_PACKAGE,
  RELEASED_PROMPT,
  RELEASED_WORKSPACE,
  sha256,
  templateOf,
  TOOL_INTERACTIVE_APPROVAL_ANSWER,
  TOOL_INTERACTIVE_APPROVAL_PROMPT,
  TOOL_INTERACTIVE_FIRST_ANSWER,
  TOOL_INTERACTIVE_FIRST_PROMPT,
  TOOL_INTERACTIVE_LAST_ANSWER,
  TOOL_INTERACTIVE_LAST_PROMPT,
  TOOL_INTERACTIVE_MID_ANSWER,
  TOOL_INTERACTIVE_MID_PROMPT,
  TOOL_INTERACTIVE_PLAN_ANSWER,
  TOOL_INTERACTIVE_PLAN_PROMPT,
  STEER_PROMPT,
  UNDONE_PROMPT,
  type CapturedPaths,
  type CorpusManifest,
  type CorpusRecipe,
} from '@moonshot-ai/testkit/fixtures';
import { createFakeModel } from '@moonshot-ai/testkit/model';

import { contextOf } from './support/released-corpus';
import { describeStep, firstSentForms, RICH_STEPS, writeEverydaySession, writeInteractiveSession, writeRichSession, writeToolInteractiveSession, writerTurns, writeToolSession, writeUndoAndSteerSession } from './support/released-writer';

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

const { positionals, values } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, interactive: { type: 'boolean', default: false }, tools: { type: 'boolean', default: false }, 'interactive-tools': { type: 'boolean', default: false }, 'undo-and-steer': { type: 'boolean', default: false }, everyday: { type: 'boolean', default: false } } });
const [version] = positionals;
if (version === undefined || positionals.length !== 1 || !/^\d+\.\d+\.\d+$/.test(version) || [values.interactive, values.tools, values['interactive-tools'], values['undo-and-steer'], values.everyday].filter(Boolean).length > 1) {
  throw new Error('Usage: pnpm qa:capture-released <released version> [--interactive | --tools | --interactive-tools | --undo-and-steer | --everyday] [--out <directory>]');
}
const recipe: CorpusRecipe = values['interactive-tools'] ? 'interactive-tools' : values.interactive ? 'interactive' : values.tools ? 'tools' : values['undo-and-steer'] ? 'undo-and-steer' : values.everyday ? 'everyday' : 'rich';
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

  const writer = { interactive: writeInteractiveSession, tools: writeToolSession, rich: writeRichSession, 'interactive-tools': writeToolInteractiveSession, 'undo-and-steer': writeUndoAndSteerSession, everyday: writeEverydaySession }[recipe];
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
  if (recipe === 'rich' || recipe === 'interactive-tools' || recipe === 'undo-and-steer' || recipe === 'everyday') {
    const lastSent = contextOf(model.requests('main').at(-1)!.view.messages);
    captured.set('expected/first-sent.json', templated(`${JSON.stringify(firstSentForms(model.requests('main')), null, 2)}\n`, paths, machinePaths, 'expected/first-sent.json'));
    captured.set('expected/last-sent.json', templated(`${JSON.stringify(lastSent, null, 2)}\n`, paths, machinePaths, 'expected/last-sent.json'));
  }
  if (recipe === 'rich' || recipe === 'interactive-tools' || recipe === 'everyday') {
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
    ...(recipe === 'interactive-tools' ? [
      `\`pnpm qa:capture-released ${version} --interactive-tools\` installed the package without install scripts and drove its dist/main.mjs in an \`${RELEASED_WORKSPACE}\` workspace with a temporary HOME, a separate KIMI_CODE_HOME, TZ=UTC and a loopback testkit provider and a loopback HTML server, running user prompts through its KAP server on the same session:`,
      '',
      `- Prompt 1 "${TOOL_INTERACTIVE_FIRST_PROMPT}" -> ${TOOL_INTERACTIVE_FIRST_ANSWER} (background Bash sleep 30 stopped with TaskStop, background Bash printing legacy-task-payload-4242 with disable_timeout, WaitFor with timeout 30 and task_id, TaskOutput with task_id only, TaskList)`,
      `- Prompt 2 "${TOOL_INTERACTIVE_APPROVAL_PROMPT}" -> ${TOOL_INTERACTIVE_APPROVAL_ANSWER} (sent with permissionMode manual and approved through /interactions; Bash with timeout 30)`,
      `- Prompt 3 "${TOOL_INTERACTIVE_MID_PROMPT}" -> ${TOOL_INTERACTIVE_MID_ANSWER} (Write, Read, Edit on notes.txt, Grep, Glob, TodoList, Skill compat-skill from .agents/skills, CronCreate followed by CronDelete so no scheduled job remains)`,
      `- Between prompts the writer set plan_mode through POST /profile and ran "${TOOL_INTERACTIVE_PLAN_PROMPT}" -> ${TOOL_INTERACTIVE_PLAN_ANSWER} (plan Write and ExitPlanMode approved through /interactions), then restored plan_mode false and permission_mode yolo.`,
      `- Last prompt "${TOOL_INTERACTIVE_LAST_PROMPT}" -> ${TOOL_INTERACTIVE_LAST_ANSWER} (ReadMediaFile pixel.png with full_resolution true, foreground Bash ls with timeout 45 and disable_timeout false, FetchURL on the loopback HTML server, Agent subagent, AskUserQuestion answered through /interactions, GetGoal).`,
      '',
      `The writer ran its KAP server with image_in capability so media tools were available, used /interactions to answer every approval and question without leaving pending prompts, set the session title via POST /profile, and kept no background command or cron job running at shutdown. expected/last-sent.json and expected/first-sent.json record the model context of the last main request as ${spec} sent it, and expected/turns.json holds the turns its KAP server returned.`,
      '',
    ] : recipe === 'undo-and-steer' ? [
      `\`pnpm qa:capture-released ${version} --undo-and-steer\` installed the release without install scripts and started its web server (\`kimi web\`) in an isolated test home with a loopback provider. A client drove one session through the REST API of the release:`,
      '',
      `- It sent '${RELEASED_PROMPT}' and '${UNDONE_PROMPT}', and took the second exchange back with \`POST /api/v1/sessions/{id}:undo\`.`,
      `- It sent '${AFTER_UNDO_PROMPT}' and, while the answer was still coming in, steered '${STEER_PROMPT}' into the turn. The model finished the first answer and then answered the steered message.`,
      '- It gave the session a title, and the server shut down normally.',
      '',
      `Releases up to 0.42.0 record the undo as a \`context.undo\` line of its own; 0.43.0 writes \`agent.switched\` in front of it. 0.43.0 also writes \`turn.steer\` before the end of the step that the message waited for. \`expected/last-sent.json\` and \`expected/first-sent.json\` hold the model context of the last request as ${spec} sent it: without the exchange that was taken back, and with the first answer in front of the steered message.`,
      '',
    ] : recipe === 'everyday' ? [
      `\`pnpm qa:capture-released ${version} --everyday\` installed the release without install scripts and started its KAP server in an \`${RELEASED_WORKSPACE}\` workspace of an isolated test home, with a loopback provider and the permission mode \`yolo\`. A client drove one session the way people use it on an ordinary day:`,
      '',
      `- '${RELEASED_PROMPT}', answered without tools.`,
      `- '${EVERYDAY_NOTE_PROMPT}', answered with Write and Bash in one step, Edit in the next, and a last message.`,
      `- '${UNDONE_PROMPT}', taken back with \`:undo\` after its answer.`,
      `- The skill \`${EVERYDAY_SKILL}\` with the arguments '${EVERYDAY_SKILL_ARGUMENTS}'.`,
      `- '${AFTER_UNDO_PROMPT}', with '${STEER_PROMPT}' steered in while the answer was still coming in.`,
      `- '${EVERYDAY_STOPPED_PROMPT}', stopped after the first words of the answer.`,
      `- '${EVERYDAY_LAST_PROMPT}', answered. The session then got a title and the server shut down normally.`,
      '',
      `\`expected/last-sent.json\` and \`expected/first-sent.json\` hold the model context of the last request as ${spec} sent it; the messages in front of a prompt are what the release sent before that prompt. \`expected/turns.json\` holds the turns ${spec} itself returned from its KAP server.`,
      '',
    ] : recipe === 'tools' ? [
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
