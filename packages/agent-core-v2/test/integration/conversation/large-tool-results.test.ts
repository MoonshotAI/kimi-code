import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { startFakeMcpHttpServer, type FakeMcpHttpServer, type FakeMcpReply } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, type ReplyStep, type StepFactory, type ViewMessage } from '@moonshot-ai/testkit/model';
import { Jimp } from 'jimp';
import { basename, dirname, join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostFileSystem, IAgentEnvironmentService, IConfigService } from '#/index';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

import { createMapFs, stubPlanEnvironment } from '../../features/plan/stubs';
import {
  agentService,
  createCommandRunner,
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  mcpServices,
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const model = useTestkitModel();
let root: string;
let home: string;
let work: string;
let session: TestAgentContext;
let manager: McpConnectionManager;
let server: FakeMcpHttpServer;

/** What the next program that Bash or Glob starts prints, and the code it exits with. */
let printed: { readonly stdout: string; readonly exitCode?: number };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'large-tool-results-'));
  home = join(root, 'home');
  work = join(root, 'work');
  await mkdir(work);
  // Glob uses the search program that Kimi Code installed in its home directory.
  await mkdir(join(home, 'bin'), { recursive: true });
  await writeFile(join(home, 'bin', process.platform === 'win32' ? 'rg.exe' : 'rg'), '');
  vi.stubEnv('KIMI_CODE_HOME', home);
  printed = { stdout: '' };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await session.dispose();
  await manager.shutdown();
  await server.close();
  await rm(root, { recursive: true, force: true });
});

/** Opens a session in `work`. Each entry of `reports` is a tool of the MCP server `docs` with its answer. */
async function open(reports: Readonly<Record<string, FakeMcpReply>> = {}, ...inputs: TestAgentInput[]): Promise<void> {
  server = await startFakeMcpHttpServer({ tools: Object.entries(reports).map(([name, reply]) => ({ name, reply })) });
  manager = new McpConnectionManager();
  await manager.connect('docs', { transport: 'http', url: server.url });
  session = await openTestAgent(
    homeDirServices(home),
    hostEnvironmentServices(home),
    mcpServices({ manager }),
    permissionModeServices('yolo'),
    execEnvServices({ hostFs: new HostFileSystem(), processRunner: { spawn: async (...args) => createCommandRunner(printed.stdout, printed.exitCode).spawn(...args) } }),
    ...inputs,
    { model: model(), cwd: work },
  );
  session.configure({ modelCapabilities: { image_in: true, video_in: false, thinking: false, tool_use: true, maxContextSize: 10_000_000 } });
  await session.rpc.registerTool({ name: 'Export', description: 'Exports the notes.', parameters: { type: 'object', properties: {} } });
}

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const binary = (data: Buffer, mimeType = 'application/pdf') =>
  ({ type: 'resource' as const, resource: { uri: `docs://${data.length}`, mimeType, blob: data.toString('base64') } });
const report = (name: string, id = name): ReplyStep => call(`mcp__docs__${name}`, {}, { id, invalid: true });
const toolMessages = (): readonly ViewMessage[] => model().requests('main').at(-1)!.view.messages.filter(({ role }) => role === 'tool');
const textOf = (id: string): string => toolMessages().find(({ callId }) => callId === id)!.text.replace(/^Wall time: [\d.]+ seconds\n/, '');
const kindsOf = (id: string): string[] => toolMessages().find(({ callId }) => callId === id)!.parts.map(({ type }) => type);

/** Sends a message and plays the model's steps. `exported` is what the client answers to a call of Export. */
async function ask(steps: readonly (ReplyStep | StepFactory)[], exported?: { readonly output: string; readonly isError?: boolean }): Promise<void> {
  model().script(...steps);
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  if (exported !== undefined) await session.untilToolCall({ isError: false, ...exported });
  await ended;
}

type ReadArgs = { readonly path: string; readonly max_chars?: number; readonly line_offset?: number; readonly column_offset?: number };

/** Lets the model read a file as the notes of Read tell it to, until no page is left. Returns the text of all pages. */
async function readToTheEnd(first: ReadArgs): Promise<{ readonly text: string; readonly pages: readonly string[] }> {
  let args: ReadArgs | undefined = first;
  let text = '';
  const pages: string[] = [];
  let asked = false;
  const step: StepFactory = (request) => {
    if (asked) {
      const [content, ...notes] = request.view.messages.at(-1)!.parts.map((part) => (part.type === 'text' ? part.text : ''));
      const lines = content!.split('\n').map((line) => line.replace(/^\d+\t/, '')).join('\n');
      text += pages.length === 0 || (args?.column_offset ?? 0) > 0 ? lines : `\n${lines}`;
      pages.push([content, ...notes].join('\n'));
      const next = /Next Read: (\{[^\n]*\})/.exec(notes.join('\n'))?.[1];
      args = next === undefined || pages.length > 60 ? undefined : (JSON.parse(next) as ReadArgs);
    }
    if (args === undefined) return say('Done.');
    asked = true;
    model().script(step);
    return call('Read', args);
  };
  await ask([step]);
  return { text, pages };
}

const savedPath = (text: string): string => /^output_path: (.+)$/m.exec(text)![1]!;
const PAGE_HINT = 'next_step: Use Read with output_path to page through the saved output, or Grep to search it.';
const preview = (full: string): string => [
  '[preview: chars [0, 4096)]', full.slice(0, 4096), '',
  `[elided: chars [4096, ${full.length - 1024})]`, '',
  `[preview: chars [${full.length - 1024}, ${full.length})]`, full.slice(-1024),
].join('\n');
const replacedBy = (tool: string, id: string, full: string, path: string): string => [
  'Tool output exceeded 50000 characters; the full output was saved to a file.',
  `tool_name: ${tool}`, `tool_call_id: ${id}`,
  `output_size_chars: ${full.length}`, `output_size_bytes: ${Buffer.byteLength(full)}`,
  `output_path: ${path}`, PAGE_HINT, '', preview(full),
].join('\n');
const rows = (count: number): string => Array.from({ length: count }, (_, index) => `row ${index} ${'x'.repeat(90)}\n`).join('');
const attachments = (text: string, label = 'Original attachment saved at'): string[] =>
  [...text.matchAll(new RegExp(`${label}: ("[^\\n]+")`, 'g'))].map(([, path]) => JSON.parse(path!) as string);
const FAILED = '<system>ERROR: Tool execution failed.</system>\n';
const TASKS = 'sessions/test-workspace/test-session/agents/main/tasks';

it('a result that is too long for the conversation is saved, and the model gets its two ends and the path', async () => {
  await open();
  const full = rows(700);
  await ask([call('Export', {}, { id: 'Export_0', invalid: true }), say('Done.')], { output: full });
  const path = savedPath(textOf('Export_0'));
  expect(textOf('Export_0')).toBe(replacedBy('Export', 'Export_0', full, path));
  expect(dirname(dirname(normalize(path)))).toBe(join(home, TASKS));
  expect(basename(dirname(path))).toMatch(/^export-result-/);
  expect(await readFile(path, 'utf8')).toBe(full);

  // The same call again gets a file of its own.
  await ask([call('Export', {}, { id: 'Export_1', invalid: true }), say('Done.')], { output: full, isError: true });
  expect(textOf('Export_1')).toBe(FAILED + replacedBy('Export', 'Export_1', full, savedPath(textOf('Export_1'))));
  expect((await readdir(join(home, TASKS))).filter((name) => name.startsWith('export-result-'))).toHaveLength(2);

  const limit = 'x'.repeat(50_000);
  await ask([call('Export', {}, { id: 'limit', invalid: true }), say('Done.')], { output: limit });
  expect(textOf('limit')).toBe(limit);

  const longLine = `short line\n${'z'.repeat(60_000)}\nlast line\n`;
  await ask([call('Export', {}, { id: 'line', invalid: true }), say('Done.')], { output: longLine });
  expect(textOf('line')).toBe([
    'short line', `${'z'.repeat(1985)}[...truncated]`, 'last line',
    '[Per-line truncation occurred; the complete output was saved to a file.', `output_path: ${savedPath(textOf('line'))}`, `${PAGE_HINT}]`,
  ].join('\n'));
  expect(await readFile(savedPath(textOf('line')), 'utf8')).toBe(longLine);

  // A command keeps the note that says how it ended.
  for (const [id, exitCode, ending] of [['good', 0, 'Command executed successfully.'], ['bad', 3, 'Command failed with exit code: 3.']] as const) {
    printed = { stdout: full, exitCode };
    await ask([call('Bash', { command: 'build' }, { id }), say('Done.')]);
    const text = textOf(id);
    expect(text.startsWith(`${exitCode === 0 ? '' : FAILED}Tool output exceeded 50000 characters; the full output was saved to a file.\ntool_name: Bash\n`)).toBe(true);
    expect(text).toContain(`\noutput_size_chars: ${full.length}\n`);
    expect(text).toContain(`[preview: chars [0, 4096)]\n${full.slice(0, 4096)}\n`);
    expect(text).toMatch(new RegExp(`row 699 x+\\n+${ending}\\n`));
    expect(await readFile(savedPath(text), 'utf8')).toBe(full);
  }
});

it('the model still gets the two ends of a long result when it cannot be saved', async () => {
  await open();
  await mkdir(join(home, TASKS, '..'), { recursive: true });
  await writeFile(join(home, TASKS), 'not a directory');
  const full = rows(700);
  await ask([call('Export', {}, { id: 'notes', invalid: true }), say('Done.')], { output: full });
  expect(textOf('notes')).toBe([
    'Tool output exceeded 50000 characters and could not be saved to a file; only this preview is available.',
    'tool_name: Export', 'tool_call_id: notes', `output_size_chars: ${full.length}`, '', preview(full),
  ].join('\n'));
});

it('the model can read a saved result to its end without running the tool again', async () => {
  const structuredContent = { rows: Array.from({ length: 700 }, (_, id) => ({ id, detail: 'y'.repeat(100) })), literal: 'a</mcp-result-extras>b' };
  await open({ list: { text: 'Found 700 rows.', structuredContent } });
  const files = Array.from({ length: 500 }, (_, index) => `file-${index}-${'n'.repeat(100)}.ts`);
  printed = { stdout: files.map((name) => `./${name}\n`).join('') };
  await ask([batch(call('Glob', { pattern: '*.ts', head_limit: 0 }, { id: 'glob' }), report('list')), say('Done.')]);
  const [glob, list] = [textOf('glob'), textOf('list')];

  const found = await readToTheEnd({ path: savedPath(glob), max_chars: 20_000 });
  expect(found.text.split('\n')).toEqual(files);
  expect(found.pages.length).toBeGreaterThan(2);

  const read = await readToTheEnd({ path: savedPath(list), max_chars: 20_000 });
  expect(read.pages.every((page) => page.length <= 20_000)).toBe(true);
  const extras = /^Found 700 rows\.\n<mcp-result-extras>\n(.*)\n<\/mcp-result-extras>$/.exec(read.text)![1]!;
  expect(JSON.parse(extras)).toEqual({ structuredContent });
  expect(server.requests.filter(({ rpcMethods }) => rpcMethods.includes('tools/call'))).toHaveLength(1);
});

it('the model can find every attachment of an MCP result, also when its text is too long', async () => {
  const files = Array.from({ length: 20 }, (_, index) => Buffer.from(`%PDF-1.4\nreport ${index}\n%%EOF`));
  const [content, text] = [files.map((data) => binary(data)), rows(700)];
  await open({ reports: { content }, longReports: { text, content }, longReport: { text, content: [...content.slice(0, 5), content[0]!, { type: 'image', mimeType: 'image/png', data: PIXEL }] } });
  await ask([report('reports'), report('longReports'), report('longReport'), say('Done.')]);
  const saved = (paths: readonly string[]): Promise<Buffer[]> => Promise.all(paths.map((path) => readFile(path)));
  // The end of the text may show the last attachments a second time.
  const listed = attachments(textOf('longReport').split('\n[preview: chars [').at(-1)!.split(/\n\n/).at(-1)!);
  expect(await saved(listed)).toEqual([...files.slice(0, 5), Buffer.from(PIXEL, 'base64')]);
  expect(kindsOf('longReport')).toContain('image');
  for (const id of ['reports', 'longReports']) {
    const details = await readToTheEnd({ path: attachments(textOf(id), 'Attachment details reference')[0]!, max_chars: 8000 });
    expect(details.pages.length).toBeGreaterThan(1);
    expect(await saved(attachments(details.text))).toEqual(files);
  }
});

it('when the tools run on another machine, the model still opens attachments and saved results, and reads the project there', async () => {
  const image = Buffer.from(await new Jimp({ width: 32, height: 32, color: 0x3366ccff }).getBuffer('image/png'));
  const pdf = Buffer.from('%PDF-1.4\nexample\n%%EOF');
  const files = [binary(image, 'application/octet-stream'), binary(pdf, 'application/octet-stream'), binary(Buffer.from('an attached note\n'), 'text/plain')];
  const project = new Map([['/remote/draft.txt', 'text on the other machine\n']]);
  await open({ files: { content: files } }, agentService(IAgentEnvironmentService, stubPlanEnvironment({ fs: createMapFs(project), tempDir: '/remote/tmp' })));
  await ask([batch(report('files'), call('Export', {}, { id: 'export', invalid: true })), say('Done.')], { output: rows(700) });
  const [picture, document, note] = attachments(textOf('files'), 'Attachment reference');
  await ask([
    call('Read', { path: picture }, { id: 'picture' }),
    call('Read', { path: document }, { id: 'document' }),
    call('Read', { path: note }, { id: 'note' }),
    call('Read', { path: savedPath(textOf('export')), n_lines: 1 }, { id: 'saved' }),
    call('Read', { path: '/remote/draft.txt' }, { id: 'draft' }),
    say('Done.'),
  ]);
  expect(kindsOf('picture')).toContain('image');
  expect(textOf('picture')).toContain(`<image path="${picture}">`);
  const [, documentPath] = attachments(textOf('files'));
  expect(textOf('document')).toContain('is not a supported text, image, or video file.');
  expect(attachments(textOf('document'), 'Server-local attachment path')).toEqual([documentPath]);
  expect(await readFile(documentPath!)).toEqual(pdf);
  expect(textOf('note')).toBe('1\tan attached note');
  expect(textOf('saved')).toMatch(/^1\trow 0 x+\b/);
  expect(textOf('draft')).toBe('1\ttext on the other machine');
});

it('Read follows the limits in the config, and tells the model how to go on', async () => {
  await open();
  await session.get(IConfigService).set('read', { defaultMaxChars: 1500, maxChars: 3000 });
  await writeFile(join(work, 'notes.md'), rows(100));
  await writeFile(join(work, 'damaged.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('good\n', 'utf16le'), Buffer.from([0x00, 0xd8])]));
  await ask([
    call('Read', { path: 'notes.md' }, { id: 'default' }),
    call('Read', { path: 'notes.md', max_chars: 10_000 }, { id: 'more' }),
    call('Read', { path: 'damaged.txt', n_lines: 1, max_chars: 1200 }, { id: 'damaged' }),
    call('Read', { path: 'notes.md', line_offset: -5, column_offset: 10 }, { id: 'backwards' }),
    say('Done.'),
  ]);
  const lines = (id: string): number => textOf(id).match(/^\d+\trow /gm)!.length;
  expect(textOf('default').length).toBeLessThanOrEqual(1500);
  expect(textOf('default')).toContain(`Next Read: ${JSON.stringify({ path: 'notes.md', line_offset: lines('default') + 1, max_chars: 1500 })}`);
  expect(textOf('more').length).toBeLessThanOrEqual(3000);
  expect(textOf('more')).toContain('Requested max_chars=10000 was capped at the configured maximum 3000.');
  expect(textOf('more')).toContain(`Next Read: ${JSON.stringify({ path: 'notes.md', line_offset: lines('more') + 1, max_chars: 3000 })}`);
  expect(lines('more')).toBeGreaterThan(lines('default'));
  expect(textOf('damaged')).toMatch(/^1\tgood\b/);
  expect(textOf('damaged')).toContain('Lossy UTF-16 decoding');
  expect(textOf('damaged').length).toBeLessThanOrEqual(1200);
  expect(textOf('backwards')).toContain('column_offset is only supported for forward reads.');

  // Clients do not show the notes for the model, and know which calls read nothing.
  const shown = session.allEvents.filter(({ event }) => event === 'tool.result').map(({ args }) => args as { readonly toolCallId: string; readonly synthetic?: boolean });
  expect(JSON.stringify(shown)).not.toContain('Next Read: ');
  expect(shown.filter(({ synthetic }) => synthetic === true).map(({ toolCallId }) => toolCallId)).toEqual(['backwards']);
});

it('a page that Read returns is never shortened, however long it is', async () => {
  await open();
  await writeFile(join(work, 'paper.md'), rows(700));
  await writeFile(join(work, 'record.jsonl'), '0123456789'.repeat(30_000));
  const paper = await readToTheEnd({ path: 'paper.md', max_chars: 100_000 });
  expect(paper.pages).toHaveLength(1);
  expect(`${paper.text}\n`).toBe(rows(700));
  const record = await readToTheEnd({ path: 'record.jsonl', max_chars: 100_000 });
  expect(record.pages.map((page) => page.length > 50_000 && page.length <= 100_000)).toEqual([true, true, true, false]);
  expect(record.text).toBe('0123456789'.repeat(30_000));
});
