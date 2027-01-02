import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';

import type { TestHome } from '#/fixtures/home';

export const RELEASED_PACKAGE = '@moonshot-ai/kimi-code';
export const RELEASED_PROMPT = 'Remember this greeting.';
export const RELEASED_ANSWER = 'Hello from the released writer.';
export const RELEASED_WORKSPACE = 'old-workspace';
export const UNDONE_PROMPT = 'Take this question back.';
export const UNDONE_ANSWER = 'This answer was taken back.';
export const AFTER_UNDO_PROMPT = 'Ask something else instead.';
export const AFTER_UNDO_ANSWER = 'Here is half of the other answer.';
export const STEER_PROMPT = 'Make it shorter.';
export const STEERED_ANSWER = 'Here is the shorter answer.';
export const EVERYDAY_NOTE_PROMPT = 'Write a note and check the workspace.';
export const EVERYDAY_NOTE_ANSWER = 'The note is written.';
export const EVERYDAY_SKILL = 'tidy-up';
export const EVERYDAY_SKILL_ARGUMENTS = 'the whole note';
export const EVERYDAY_SKILL_ANSWER = 'The note is tidy.';
export const EVERYDAY_STOPPED_PROMPT = 'Tell me a long story.';
export const EVERYDAY_STOPPED_ANSWER = 'Once upon a time';
export const EVERYDAY_LAST_PROMPT = 'Say goodbye.';
export const EVERYDAY_LAST_ANSWER = 'Goodbye for now.';
export const EVERYDAY_TURNS = [
  { prompt: RELEASED_PROMPT, answer: RELEASED_ANSWER },
  { prompt: EVERYDAY_NOTE_PROMPT, answer: EVERYDAY_NOTE_ANSWER },
  { prompt: `/${EVERYDAY_SKILL} ${EVERYDAY_SKILL_ARGUMENTS}`, answer: EVERYDAY_SKILL_ANSWER },
  { prompt: AFTER_UNDO_PROMPT, answer: AFTER_UNDO_ANSWER },
  { prompt: STEER_PROMPT, answer: STEERED_ANSWER },
  { prompt: EVERYDAY_STOPPED_PROMPT, answer: EVERYDAY_STOPPED_ANSWER },
  { prompt: EVERYDAY_LAST_PROMPT, answer: EVERYDAY_LAST_ANSWER },
] as const;
export const RICH_FIRST_PROMPT = 'Read a.log.';
export const RICH_FINAL_ANSWER = 'The goal is complete.';
export const RICH_CONTINUE_PROMPT = 'Continue the released session.';
export const RICH_CONTINUE_ANSWER = 'The released session continues.';
export const TOOL_INTERACTIVE_FIRST_PROMPT = 'Run a background smoke task and wait for it.';
export const TOOL_INTERACTIVE_FIRST_ANSWER = 'The background task finished.';
export const TOOL_INTERACTIVE_APPROVAL_PROMPT = 'Run a command that needs manual approval.';
export const TOOL_INTERACTIVE_APPROVAL_ANSWER = 'The manually approved command finished.';
export const TOOL_INTERACTIVE_MID_PROMPT = 'Update notes, track todos and load the project skill.';
export const TOOL_INTERACTIVE_MID_ANSWER = 'Notes, todos and skill updated.';
export const TOOL_INTERACTIVE_PLAN_PROMPT = 'Draft a short plan and exit plan mode.';
export const TOOL_INTERACTIVE_PLAN_ANSWER = 'The plan review finished.';
export const TOOL_INTERACTIVE_LAST_PROMPT = 'Read the media file and check the workspace.';
export const TOOL_INTERACTIVE_LAST_ANSWER = 'The media and workspace checks are done.';
export const NEWER_RELEASE_SESSION_PROBLEM = 'This session requires a newer version of Kimi Code. Upgrade Kimi Code to the latest version to read this session.';

const CORPUS_ROOT = join(import.meta.dirname, '../../corpus');
const DATA_DIR = '{{DATA_DIR}}';
const WORKSPACE = '{{WORKSPACE}}';
const HOME = '{{HOME}}';
const DESCRIPTION_FILES = new Set(['README.md', 'manifest.json']);
const EXPECTED_DIR = 'expected/';
const RAW_ARGUMENTS = /"(?:argsRaw|arguments)":\s*"(?:[^"\\]|\\.)*"/g;
const PROJECT_LISTS = new Set(['projects.json', 'workspaces.json']);
const WORK_DIR_KEY = /^sessions\/(wd_[^/]+)\//;

export type CorpusRecipe = 'greeting' | 'rich' | 'interactive' | 'tools' | 'interactive-tools' | 'undo-and-steer' | 'everyday';

export interface CorpusManifest {
  readonly writer: string;
  readonly integrity: string;
  readonly sessionId: string;
  readonly recipe?: CorpusRecipe;
  readonly files: Readonly<Record<string, string>>;
}

export interface ReleasedCorpus {
  readonly version: string;
  readonly dir: string;
  readonly manifest: CorpusManifest;
}

export interface CapturedPaths {
  readonly dataDir: readonly string[];
  readonly workspace: readonly string[];
  readonly home: readonly string[];
}

export function corpusDirectory(version: string): string {
  return join(CORPUS_ROOT, `released-${version}`);
}

export async function releasedCorpora(): Promise<ReleasedCorpus[]> {
  const entries = await readdir(CORPUS_ROOT, { withFileTypes: true });
  const versions = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith('released-')).map((entry) => entry.name.slice('released-'.length));
  return Promise.all(versions.toSorted().map(async (version) => {
    const dir = corpusDirectory(version);
    return { version, dir, manifest: JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as CorpusManifest };
  }));
}

export async function releasedCorpus(version: string): Promise<ReleasedCorpus> {
  const corpora = await releasedCorpora();
  const corpus = corpora.find((entry) => entry.version === version);
  if (corpus === undefined) throw new Error(`No released corpus for version ${version}. Available versions: ${corpora.map((entry) => entry.version).join(', ') || 'none'}`);
  return corpus;
}

export async function latestRichCorpus(corpora?: readonly ReleasedCorpus[]): Promise<ReleasedCorpus> {
  const rich = (corpora ?? (await releasedCorpora())).filter((corpus) => recipeOf(corpus) === 'rich');
  const latest = rich.toSorted((a, b) => compareVersions(b.version, a.version))[0];
  if (latest === undefined) throw new Error('No rich released corpus is available');
  return latest;
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function recipeOf(corpus: ReleasedCorpus): CorpusRecipe {
  return corpus.manifest.recipe ?? 'greeting';
}

export function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export async function corpusProblems(corpus: ReleasedCorpus): Promise<string[]> {
  const { manifest } = corpus;
  const problems: string[] = [];
  if (manifest.writer !== `${RELEASED_PACKAGE}@${corpus.version}`) problems.push(`writer ${manifest.writer} does not match the directory version ${corpus.version}`);
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(manifest.integrity)) problems.push(`integrity ${manifest.integrity} is not an npm sha512 integrity`);
  if (!/^session_[0-9a-f-]+$/.test(manifest.sessionId)) problems.push(`session ID ${manifest.sessionId} is not a session directory name`);
  const present = (await filesUnder(corpus.dir)).filter((file) => !DESCRIPTION_FILES.has(file));
  for (const file of present) if (manifest.files[file] === undefined) problems.push(`${file} is not listed in the manifest`);
  for (const [file, digest] of Object.entries(manifest.files)) {
    if (!present.includes(file)) problems.push(`${file} is listed in the manifest but missing`);
    else if (sha256(await readFile(join(corpus.dir, file))) !== digest) problems.push(`${file} no longer matches its manifest digest`);
  }
  if (!(await filesUnder(corpus.dir)).includes('README.md')) problems.push('README.md is missing');
  return problems;
}

export async function installCorpus(corpus: ReleasedCorpus, home: TestHome): Promise<void> {
  for (const file of Object.keys(corpus.manifest.files).filter((name) => !name.startsWith(EXPECTED_DIR))) {
    const target = installedCorpusPath(corpus, file, home);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, isBinaryCorpusFile(file) ? await readFile(join(corpus.dir, file)) : await installedCorpusText(corpus, file, home));
  }
}

export function isBinaryCorpusFile(file: string): boolean {
  return ['blobs', 'media'].includes(file.split('/').at(-2) ?? '');
}

export function installedCorpusPath(corpus: ReleasedCorpus, file: string, home: TestHome): string {
  return join(home.dataDir, relocated(corpus, file, home));
}

export async function installedCorpusText(corpus: ReleasedCorpus, file: string, home: TestHome): Promise<string> {
  const template = await readFile(join(corpus.dir, file), 'utf8');
  const named = PROJECT_LISTS.has(file) ? template.replaceAll(nameField(RELEASED_WORKSPACE), () => nameField(basename(home.workspace))) : template;
  const text = relocated(corpus, named, home).replaceAll(RAW_ARGUMENTS, (field) => withPaths(field, home, (path) => jsonText(jsonText(path))));
  return withPaths(text, home, jsonText);
}

function withPaths(text: string, home: TestHome, escaped: (path: string) => string): string {
  return text
    .replaceAll(DATA_DIR, () => escaped(home.dataDir))
    .replaceAll(WORKSPACE, () => escaped(home.workspace))
    .replaceAll(HOME, () => escaped(home.home));
}

export interface NewerReleaseSession {
  readonly id: string;
  readonly title: string;
}

export async function installNewerReleaseSession(home: TestHome, title: string): Promise<NewerReleaseSession> {
  const written = Date.now() - 60_000;
  const metadata = { type: 'metadata', protocol_version: '99.0', created_at: written, min_protocol_version: '99.0' };
  const { id } = await installSession(home, { title, lastPrompt: title, written, records: [metadata] });
  return { id, title };
}

export interface InstalledSession {
  readonly id: string;
  readonly dir: string;
}

export interface SessionToInstall {
  readonly title: string;
  readonly lastPrompt: string;
  readonly written: number;
  readonly records: readonly object[];
}

/** Puts one session into an empty home, in the files the product keeps a session in. */
export async function installSession(home: TestHome, { title, lastPrompt, written, records }: SessionToInstall): Promise<InstalledSession> {
  const id = `session_${randomUUID()}`;
  const project = workDirKeyOf(home.workspace);
  const dir = join(home.dataDir, 'sessions', project, id);
  const agentDir = join(dir, 'agents', 'main');
  await mkdir(agentDir, { recursive: true });
  const state = {
    id,
    version: 2,
    cwd: home.workspace,
    archived: false,
    agents: { main: { homedir: agentDir, type: 'main' } },
    custom: {},
    title,
    titleKind: 'replaceable',
    isCustomTitle: false,
    createdAt: written,
    updatedAt: written,
    lastPrompt,
    lastTurnReason: 'completed',
  };
  const opened = new Date(written).toISOString();
  const projects = {
    schema_version: 2,
    projects: { [project]: { root: home.workspace, name: basename(home.workspace), kind: 'implicit', created_at: opened, last_opened_at: opened } },
    deleted_project_ids: [],
    idempotency_keys: {},
  };
  const indexed = { sessionId: id, sessionDir: dir, workDir: home.workspace };
  await Promise.all([
    writeFile(join(home.dataDir, 'projects.json'), JSON.stringify(projects)),
    writeFile(join(home.dataDir, 'session_index.jsonl'), `${JSON.stringify(indexed)}\n`),
    writeFile(join(dir, 'state.json'), `${JSON.stringify(state)}\n`),
    writeFile(join(agentDir, 'wire.jsonl'), records.map((record) => `${JSON.stringify(record)}\n`).join('')),
  ]);
  return { id, dir };
}

function relocated(corpus: ReleasedCorpus, text: string, home: TestHome): string {
  const captured = capturedWorkDirKey(corpus);
  return captured === undefined ? text : text.replaceAll(captured, workDirKeyOf(home.workspace));
}

function capturedWorkDirKey(corpus: ReleasedCorpus): string | undefined {
  const keys = new Set(Object.keys(corpus.manifest.files).flatMap((file) => WORK_DIR_KEY.exec(file)?.[1] ?? []));
  if (keys.size > 1) throw new Error(`The released corpus ${corpus.version} keeps sessions under more than one workspace folder: ${[...keys].join(', ')}`);
  return [...keys][0];
}

function workDirKeyOf(workDir: string): string {
  const normalized = workDir.replaceAll('\\', '/').replace(/\/+$/, '');
  const slug = (normalized.split('/').pop() ?? normalized)
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
    .replaceAll(/^-+|-+$/g, '');
  const name = slug === '' || slug === '.' || slug === '..' ? 'workspace' : slug;
  return `wd_${name}_${createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`;
}

export function templateOf(content: string, paths: CapturedPaths): string {
  const replacements = [
    ...paths.dataDir.map((path) => [jsonText(path), DATA_DIR] as const),
    ...paths.workspace.map((path) => [jsonText(path), WORKSPACE] as const),
    ...paths.home.map((path) => [jsonText(path), HOME] as const),
  ].toSorted(([a], [b]) => b.length - a.length);
  return replacements.reduce((text, [path, placeholder]) => text.replaceAll(path, placeholder), content);
}

function nameField(name: string): string {
  return `"name":${JSON.stringify(name)}`;
}

function jsonText(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/')).toSorted();
}
