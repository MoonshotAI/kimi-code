import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { installSession, photoPng, type TestHome } from '@moonshot-ai/testkit/fixtures';

import type { ShownTurn } from './shown-turns';

const REPOSITORY = join(import.meta.dirname, '../../..');
const SOURCES = 'packages/agent-core-v2/src';
const RECORDINGS = join(REPOSITORY, 'packages/testkit/test/recordings/kimi-2026-12-30.json');
const TURNS = 24;
const FILES_PER_TURN = 5;
const BYTES_PER_READ = 20_000;
const MODEL = 'k3.1-pro';

/** A conversation as long as people have them before they compact it, with the sizes a scenario can check. */
export interface LongSession {
  readonly id: string;
  readonly title: string;
  /** Each prompt with the last line of its answer. */
  readonly turns: readonly ShownTurn[];
  readonly pictures: readonly string[];
  readonly files: readonly string[];
  /** Bytes of text the conversation holds, about four for a token. */
  readonly textBytes: number;
}

/**
 * Writes a review of this repository's own engine into the home, in the form CLI 2.12.0 stores a session: in every turn
 * the model thinks, reads five source files at once, searches, and answers with headings, code and a table, and every
 * prompt after the first carries a screenshot. The files, the thinking and the screenshots have the size they have for a user, so
 * nothing about the conversation is only a big number the model reports. Going through the turns in the product instead
 * would take the scenario minutes.
 */
export async function installLongSession(home: TestHome): Promise<LongSession> {
  const [sources, thinking] = await Promise.all([readSources(TURNS * FILES_PER_TURN), readThinking()]);
  const written = Date.now() - 24 * 60 * 60_000;
  const pictures = Array.from({ length: TURNS - 1 }, (_, index) => ({ name: `screen-${index + 1}.png`, fileId: `f_${randomUUID()}`, bytes: photoPng(1440, 900, 90, index) }));
  const prompts: string[] = [];
  const records: object[] = [{ type: 'metadata', protocol_version: '1.5', created_at: written, min_protocol_version: '1.5' }];
  let time = written;
  let textBytes = 0;
  const add = (record: object): void => {
    time += 250;
    records.push({ ...record, agentId: 'main', time });
  };

  for (let turn = 0; turn < TURNS; turn += 1) {
    const read = sources.slice(turn * FILES_PER_TURN, (turn + 1) * FILES_PER_TURN);
    const prompt = `Review part ${turn + 1}: ${read[0]!.path}`;
    prompts.push(prompt);
    const picture = turn === 0 ? undefined : pictures[turn - 1];
    const promptId = `prompt_${randomUUID()}`;
    const input = [
      { type: 'text', text: prompt },
      ...(picture === undefined ? [] : [{ type: 'image_url', imageUrl: { url: `kimi-file://${picture.fileId}`, name: picture.name } }]),
    ];
    const origin = { kind: 'user' };
    add({ type: 'turn.prompt', input, origin, promptId, turnId: turn, trigger: 'normal' });
    add({ type: 'context.append_message', message: { role: 'user', content: input, toolCalls: [], id: promptId, origin } });
    textBytes += prompt.length;

    const steps = [
      { think: thinking.beforeReading, text: `I will read the ${read.length} files of part ${turn + 1} first.`, calls: read.map(({ path, text }) => ({ name: 'Read', args: { path }, output: numbered(text) })) },
      { think: thinking.beforeSearching, text: undefined, calls: [{ name: 'Grep', args: { pattern: 'export', path: SOURCES }, output: exportsOf(read) }] },
      { think: thinking.beforeAnswering, text: answer(turn + 1, read), calls: [] },
    ];
    for (const [index, { think, text, calls }] of steps.entries()) {
      const stepUuid = randomUUID();
      const at = { turnId: String(turn), step: index + 1 };
      const part = (block: number, content: object): void => add({ type: 'context.append_loop_event', event: { type: 'content.part', uuid: randomUUID(), ...at, stepUuid, block, part: content, startedAt: time, durationMs: 200 } });
      add({ type: 'context.append_loop_event', event: { type: 'step.begin', uuid: stepUuid, ...at } });
      const usage = { inputOther: 200, output: Math.round((think.length + (text?.length ?? 0)) / 4), inputCacheRead: Math.round(textBytes / 4), inputCacheCreation: 0 };
      add({ type: 'usage.record', model: 'testkit', usage, usageScope: 'turn' });
      part(0, { type: 'think', think, reasoningKey: 'reasoning_content' });
      if (text !== undefined) part(1, { type: 'text', text });
      textBytes += think.length + (text?.length ?? 0);
      const called = calls.map((call, callIndex) => ({ ...call, uuid: randomUUID(), toolCallId: `call_${turn}_${index}_${callIndex}`, callIndex }));
      for (const { uuid, toolCallId, callIndex, name, args } of called) {
        add({ type: 'context.append_loop_event', event: { type: 'tool.call', uuid, ...at, stepUuid, toolCallId, callIndex, name, args, argsRaw: JSON.stringify(args), display: { kind: 'file_io', operation: name.toLowerCase(), path: join(home.workspace, args.path) } } });
      }
      for (const { uuid, toolCallId, output } of called) {
        add({ type: 'context.append_loop_event', event: { type: 'tool.result', parentUuid: uuid, toolCallId, result: { output, durationMs: 3 } } });
        textBytes += output.length;
      }
      add({ type: 'context.append_loop_event', event: { type: 'step.end', uuid: stepUuid, ...at, finishReason: calls.length > 0 ? 'tool_use' : 'end_turn', usage, provider: 'testkit', protocol: 'openai', model: MODEL, thinkingEffort: 'high' } });
    }
    add({ type: 'turn.ended', turnId: turn, reason: 'completed', durationMs: 4_000, continuation: 'none' });
    add({ type: 'prompt.completed', promptId, finishedAt: new Date(time).toISOString(), reason: 'completed' });
  }

  const title = prompts[0]!;
  const { id, dir } = await installSession(home, { title, lastPrompt: prompts.at(-1)!, written: time, records });
  await mkdir(join(dir, 'media', 'meta'), { recursive: true });
  await Promise.all(pictures.flatMap(({ name, fileId, bytes }) => [
    writeFile(join(dir, 'media', `${fileId}.png`), bytes),
    writeFile(join(dir, 'media', 'meta', `${fileId}.json`), JSON.stringify({ version: 1, key: `${fileId}.png`, name, mediaType: 'image/png' })),
  ]));
  return { id, title, turns: prompts.map((prompt, index) => ({ prompt, reply: closingLine(index + 1) })), pictures: pictures.map(({ name }) => name), files: sources.map(({ path }) => path), textBytes };
}

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** The largest source files with lines a person can read, each cut to what one Read returns of it here. */
async function readSources(count: number): Promise<readonly SourceFile[]> {
  const names = (await readdir(join(REPOSITORY, SOURCES), { recursive: true })).filter((name) => name.endsWith('.ts')).map((name) => name.replaceAll('\\', '/')).toSorted();
  const files = await Promise.all(names.map(async (name) => ({ path: `${SOURCES}/${name}`, text: await readFile(join(REPOSITORY, SOURCES, name), 'utf8') })));
  const readable = files.filter(({ text }) => text.length / text.split('\n').length < 200);
  if (readable.length < count) throw new Error(`${SOURCES} has only ${readable.length} source files, and the long conversation reads ${count}.`);
  return readable.toSorted((a, b) => b.text.length - a.text.length).slice(0, count).map(({ path, text }) => ({ path, text: text.slice(0, BYTES_PER_READ) }));
}

async function readThinking(): Promise<{ readonly beforeReading: string; readonly beforeSearching: string; readonly beforeAnswering: string }> {
  const recorded = JSON.parse(await readFile(RECORDINGS, 'utf8')) as readonly { readonly model: string; readonly case: string; readonly deltas: readonly { readonly reasoning_content?: string }[] }[];
  const of = (name: string): string => {
    const text = recorded.find((item) => item.model === MODEL && item.case === name)?.deltas.map((delta) => delta.reasoning_content ?? '').join('');
    if (!text) throw new Error(`${RECORDINGS} has no thinking of ${MODEL} for ${name}.`);
    return text;
  };
  return { beforeReading: of('text-then-parallel-calls'), beforeSearching: of('one-call'), beforeAnswering: of('answer') };
}

function numbered(text: string): string {
  return text.split('\n').map((line, index) => `${index + 1}\t${line}`).join('\n');
}

function exportsOf(files: readonly SourceFile[]): string {
  return files.flatMap(({ path, text }) => text.split('\n').flatMap((line, index) => (line.startsWith('export ') ? [`${path}:${index + 1}:${line}`] : []))).join('\n');
}

function closingLine(part: number): string {
  return `Part ${part} of the review is done.`;
}

function answer(part: number, files: readonly SourceFile[]): string {
  const [first] = files;
  const largest = files.slice(0, 2);
  return [
    `### Part ${part}`,
    'The state is written before the event goes out, and a failed write leaves the earlier state in place.',
    largest.map(({ path, text }) => `- \`${path}\` has **${text.split('\n').length}** lines`).join('\n'),
    `\`\`\`ts\n${first!.text.split('\n').slice(0, 8).join('\n')}\n\`\`\``,
    ['| file | bytes |', '|---|---|', ...largest.map(({ path, text }) => `| ${path.split('/').at(-1)!} | ${text.length} |`)].join('\n'),
    closingLine(part),
  ].join('\n\n');
}
