import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  installCorpus,
  installedCorpusPath,
  installedCorpusText,
  ONE_PIXEL_PNG_BASE64,
  releasedCorpus,
  writeKimiConfig,
  type ReleasedCorpus,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess, verifyKapInvariants, verifyKapSchemas, type KapTurn } from '@moonshot-ai/testkit/kap';
import { askUserQuestion, bash, call, fakeModelConfig, say, taskOutput, type FakeModel, type ModelRequest, type Step } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { contextOf, untilTurnEndedInWire } from './support/released-corpus';
import { withoutThinkingTime } from './support/turns';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures({ checkPromptCache: false }) });
const corpus210 = await releasedCorpus('2.10.2');
const corpus291 = await releasedCorpus('2.9.1');
const CORPUS_TIMEOUT_MS = 120_000;

interface BootOptions {
  readonly withMedia?: boolean;
  readonly toolsDisabled?: readonly string[];
}

function wireFileOf(corpus: ReleasedCorpus): string {
  const file = Object.keys(corpus.manifest.files).find((name) => name.endsWith('/agents/main/wire.jsonl'));
  if (file === undefined) throw new Error('Corpus has no main agents wire.jsonl');
  return file;
}

function startTrackedServer(home: TestHome, servers: KapProcess[]): Promise<KapProcess> {
  return KapProcess.start({ home, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } }).then((server) => {
    servers.push(server);
    return server;
  });
}

async function closeAll(servers: readonly KapProcess[]): Promise<void> {
  for (const server of servers) await server.close();
}

async function bootCorpus(
  corpus: ReleasedCorpus,
  testHome: TestHome,
  model: FakeModel,
  servers: KapProcess[],
  options: BootOptions = {},
): Promise<{ server: KapProcess; wirePath: string }> {
  await installCorpus(corpus, testHome);
  if (options.withMedia !== false) {
    await writeFile(join(testHome.workspace, 'pixel.png'), Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'));
  }
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{
    ...fakeModelConfig(model, { type: 'openai', capabilities: ['thinking', 'image_in'] }),
    defaultPermissionMode: 'yolo',
    ...(options.toolsDisabled === undefined ? {} : { extra: { tools: { disabled: [...options.toolsDisabled] } } }),
  }, promptPrediction: { enabled: false } });
  const server = await startTrackedServer(testHome, servers);
  return { server, wirePath: installedCorpusPath(corpus, wireFileOf(corpus), testHome) };
}

function toolCalls(turns: readonly KapTurn[], name?: string): readonly Record<string, unknown>[] {
  return turns
    .flatMap((turn) => turn.items)
    .filter((item) => item.type === 'tool_call' && (name === undefined || item['name'] === name));
}

function argsOf(item: Record<string, unknown>): Record<string, unknown> {
  return (item['input'] ?? {}) as Record<string, unknown>;
}

function textField(item: Record<string, unknown>, key: string): string {
  const value = item[key];
  return typeof value === 'string' ? value : '';
}

function inputText(item: Record<string, unknown>, key: string): string {
  return textField((item['input'] ?? {}) as Record<string, unknown>, key);
}

function cardFor(turns: readonly KapTurn[], name: string, field?: string, value?: string): Record<string, unknown> {
  const matches = toolCalls(turns, name).filter((item) => field === undefined || inputText(item, field) === value);
  expect(matches, `exactly one ${name} card matching ${field}=${String(value)}`).toHaveLength(1);
  return matches[0]!;
}

function modelToolTexts(request: ModelRequest): string {
  return contextOf(request.view.messages)
    .filter((message) => message.role === 'tool')
    .map((message) => message.text ?? '')
    .join('\n');
}

function expectHasMedia(card: Record<string, unknown>): void {
  expect(card['media']).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'image' })]));
}

function hasAssistantReply(turns: readonly KapTurn[], text: string): boolean {
  return turns.some((turn) => turn.items.some((item) => item.type === 'assistant_message' && item['text'] === text));
}

function toolParameters(request: ModelRequest, name: string): { properties?: Record<string, unknown>; required?: string[] } {
  const parameters = request.view.tools.find((tool) => tool.name === name)?.parameters;
  expect(parameters, `${name} parameter schema present in the model request`).toBeDefined();
  return parameters as { properties?: Record<string, unknown>; required?: string[] };
}

async function openAndVerify(server: KapProcess, sessionId: string): Promise<KapTurn[]> {
  const socket = await server.connect();
  await socket.subscribe(sessionId);
  const turns = await server.turns(sessionId);
  expect(turns.length, 'historical turns replayed on open').toBeGreaterThan(0);
  await verifyKapSchemas(server);
  await verifyKapInvariants(server);
  return turns;
}

async function continueTurn(
  server: KapProcess,
  model: FakeModel,
  sessionId: string,
  prompt: string,
  steps: readonly Step[],
  options: { readonly permissionMode?: 'manual' | 'yolo' | 'auto' } = {},
): Promise<{ firstRequest: ModelRequest; lastRequest: ModelRequest; newTurns: readonly KapTurn[]; turns: readonly KapTurn[] }> {
  const beforeTurnCount = (await server.turns(sessionId)).length;
  const beforeRequests = model.requests('main').length;
  model.script(...steps);
  await server.prompt(sessionId, prompt, options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode });
  const idle = await server.waitIdle(sessionId, {
    onInteraction: async (interaction) => {
      if (interaction.kind === 'approval') await server.answer(sessionId, interaction.interaction_id, { kind: 'approval', decision: 'approved' });
    },
  });
  expect(idle.last_turn_outcome, `turn after ${JSON.stringify(prompt)} completed`).toBe('completed');
  const requests = model.requests('main').slice(beforeRequests);
  expect(requests.length, 'continuation sent model requests').toBeGreaterThan(0);
  await verifyKapSchemas(server);
  await verifyKapInvariants(server);
  const turns = await server.turns(sessionId);
  return { firstRequest: requests[0]!, lastRequest: requests.at(-1)!, newTurns: turns.slice(beforeTurnCount), turns };
}

async function expectHealthyServer(server: KapProcess, sessionId: string): Promise<void> {
  const session = await server.session(sessionId);
  expect(session.pending_interaction, 'session has no stuck pending interaction').toBe('none');
  await verifyKapSchemas(server);
  await verifyKapInvariants(server);
}

test('the rich 2.10.2 session replays every historical tool call without losing or hanging cards and recovers after a crash', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server, wirePath } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    const recorded = JSON.parse(await installedCorpusText(corpus210, 'expected/turns.json', testHome)) as KapTurn[];
    const wireRows = (await readFile(wirePath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const wireToolCalls = wireRows
      .filter((row) => row['type'] === 'context.append_loop_event')
      .map((row) => row['event'] as Record<string, unknown>)
      .filter((event) => event['type'] === 'tool.call');

    const initialTurns = await openAndVerify(server, id);
    expect(initialTurns, 'restored turns match what 2.10.2 returned').toMatchObject(recorded);
    const historyTools = toolCalls(initialTurns);
    const historyPairs: [string, unknown][] = historyTools.map((item) => [textField(item, 'item_id'), item['input']]);
    const wirePairs: [string, unknown][] = wireToolCalls.map((event) => [textField(event, 'toolCallId'), event['args']]);
    expect(historyPairs.toSorted((a, b) => a[0].localeCompare(b[0])), 'each historical card replays its exact recorded arguments').toEqual(wirePairs.toSorted((a, b) => a[0].localeCompare(b[0])));
    expect(historyTools.every((item) => item['status'] === 'ended' && item['outcome'] === 'completed'), 'every historical tool card ended completed, none running').toBe(true);

    const lsCard = cardFor(initialTurns, 'Bash', 'command', 'ls');
    expect(textField(lsCard, 'output')).toContain('notes.txt');
    expect(textField(lsCard, 'output')).toContain('pixel.png');
    expect(lsCard['display']).toMatchObject({ kind: 'command', command: 'ls' });

    const stopCard = cardFor(initialTurns, 'TaskStop');
    expect(textField(stopCard, 'output')).toContain('status: killed');
    expect(textField(stopCard, 'output')).toContain(inputText(stopCard, 'task_id'));

    const historyOutputCard = cardFor(initialTurns, 'TaskOutput');
    expect(textField(historyOutputCard, 'output')).toContain('retrieval_status: success');
    expect(textField(historyOutputCard, 'output')).toContain('status: completed');
    expect(textField(historyOutputCard, 'output')).toContain('[output]\nlegacy-task-payload-4242');
    expect(textField(historyOutputCard, 'output')).not.toContain('output_status:');

    const historyWaitCard = cardFor(initialTurns, 'WaitFor');
    expect(argsOf(historyWaitCard)['timeout']).toBe(30);
    expect(textField(historyWaitCard, 'output')).toContain('wait_status: completed');
    expect(textField(historyWaitCard, 'output')).toContain('exit_code: 0');
    expect(textField(cardFor(initialTurns, 'TaskList'), 'output')).toContain('active_background_tasks: 0');

    const writeCard = cardFor(initialTurns, 'Write', 'path', 'notes.txt');
    expect(textField(writeCard, 'output')).toContain('Wrote 21 bytes to notes.txt');
    expect(writeCard['display']).toMatchObject({ kind: 'file_io', operation: 'write', content: 'alpha line\nbeta line\n' });

    const readCard = cardFor(initialTurns, 'Read', 'path', 'notes.txt');
    expect(textField(readCard, 'output')).toContain('1\talpha line\n2\tbeta line');
    expect(readCard['display']).toMatchObject({ kind: 'file_io', operation: 'read' });

    const editCard = cardFor(initialTurns, 'Edit', 'path', 'notes.txt');
    expect(textField(editCard, 'output')).toContain('Replaced 1 occurrence in notes.txt');
    expect(editCard['display']).toMatchObject({ kind: 'file_io', operation: 'edit', before: 'alpha line', after: 'edited alpha' });

    expect(textField(cardFor(initialTurns, 'Grep'), 'output')).toContain('notes.txt');
    expect(cardFor(initialTurns, 'Grep')['display']).toMatchObject({ kind: 'file_io', operation: 'grep' });
    expect(textField(cardFor(initialTurns, 'Glob'), 'output')).toContain('notes.txt');
    expect(cardFor(initialTurns, 'Glob')['display']).toMatchObject({ kind: 'file_io', operation: 'glob' });

    const todoCard = cardFor(initialTurns, 'TodoList');
    expect(todoCard['display']).toMatchObject({
      kind: 'todo_list',
      items: [
        { title: 'Update notes', status: 'done' },
        { title: 'Verify workspace', status: 'in_progress' },
      ],
    });

    const skillCard = cardFor(initialTurns, 'Skill');
    expect(textField(skillCard, 'output')).toContain('compat-skill');
    expect(skillCard['display']).toMatchObject({ kind: 'skill_call', skill_name: 'compat-skill' });

    const cronCreateCard = cardFor(initialTurns, 'CronCreate');
    const cronDeleteCard = cardFor(initialTurns, 'CronDelete');
    const cronId = inputText(cronDeleteCard, 'id');
    expect(cronId.length).toBeGreaterThan(0);
    expect(textField(cronCreateCard, 'output')).toContain('0 9 * * *');
    expect(textField(cronCreateCard, 'output')).toContain(cronId);
    expect(textField(cronDeleteCard, 'output')).toContain(`Deleted cron job ${cronId}`);

    const planCard = cardFor(initialTurns, 'ExitPlanMode');
    expect(textField(planCard, 'output')).toContain('Exited plan mode');
    expect(planCard['display']).toMatchObject({ kind: 'plan_review', plan: 'Inspect notes.txt and report the findings.' });

    const historyMediaCard = cardFor(initialTurns, 'ReadMediaFile');
    expect(textField(historyMediaCard, 'output')).toContain('pixel.png');
    expectHasMedia(historyMediaCard);

    const fetchCard = cardFor(initialTurns, 'FetchURL');
    expect(textField(fetchCard, 'output')).toContain('Compat Fixture Page');
    expect(textField(fetchCard, 'output')).toContain('Local loopback document body.');
    expect(fetchCard['display']).toMatchObject({ kind: 'url_fetch' });

    const agentCard = cardFor(initialTurns, 'Agent');
    expect(textField(agentCard, 'output')).toContain('Subagent summary of notes.');
    expect(textField(agentCard, 'output')).toContain('status: completed');
    expect(agentCard['display']).toMatchObject({ kind: 'agent_call', prompt: 'Summarise notes.txt.' });

    expect(JSON.parse(textField(cardFor(initialTurns, 'AskUserQuestion'), 'output'))).toEqual({ answers: { 'Which colour label?': 'Blue' } });
    expect(JSON.parse(textField(cardFor(initialTurns, 'GetGoal'), 'output'))).toEqual({ goal: null });

    expect(model.requests('main'), 'opening the old session sends no model request').toHaveLength(0);

    const continued = await continueTurn(server, model, id, 'Say hello after opening the old session.', [say('Continued after opening rich old session.')]);
    expect(hasAssistantReply(continued.newTurns, 'Continued after opening rich old session.')).toBe(true);

    await untilTurnEndedInWire(wirePath, corpus210.manifest.writer, continued.turns.at(-1)?.['turn_number']);
    const finalTurns = await server.turns(id);
    const metadata = JSON.parse((await readFile(wirePath, 'utf8')).split('\n')[0]!) as Record<string, unknown>;
    expect(metadata['protocol_version']).toBe('1.5');

    await server.crash();
    const recovered = await startTrackedServer(testHome, servers);
    const recoveredSocket = await recovered.connect();
    await recoveredSocket.subscribe(id);
    expect(await recovered.turns(id), 'REST turns after crash match turns before crash').toEqual(finalTurns);
    expect(recoveredSocket.turns(id), 'WS subscribed turns after crash match turns before crash').toEqual(finalTurns);
    await verifyKapSchemas(recovered);
  } finally {
    await closeAll(servers);
  }
});

test('a restored 2.10.2 session runs legacy and new TaskOutput, Bash and ReadMediaFile arguments with complete context', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    const initialTurns = await openAndVerify(server, id);
    const oldTaskId = String(toolCalls(initialTurns, 'TaskOutput')[0]!['input'] !== undefined ? argsOf(toolCalls(initialTurns, 'TaskOutput')[0]!)['task_id'] : '');

    const afterOld = await continueTurn(server, model, id, 'Read the finished task output and wait on it once more.', [
      taskOutput(oldTaskId),
      call('WaitFor', { timeout: 5, task_id: oldTaskId }),
      say('Old task parameters still work.'),
    ]);
    expect(afterOld.firstRequest.tools).toContain('WaitFor');
    expect(afterOld.firstRequest.tools).toContain('ReadMediaFile');
    const taskOutputSchema = toolParameters(afterOld.firstRequest, 'TaskOutput');
    expect(taskOutputSchema.required).toContain('task_id');
    expect(Object.keys(taskOutputSchema.properties ?? {})).not.toContain('timeout');

    const replayedTaskOutput = cardFor(afterOld.newTurns, 'TaskOutput');
    expect(replayedTaskOutput['input']).toEqual({ task_id: oldTaskId });
    expect(textField(replayedTaskOutput, 'output')).toContain('output_status: completed');
    const newOutputSection = textField(replayedTaskOutput, 'output').split('[new_output]').at(-1) ?? '';
    expect(newOutputSection).toContain('legacy-task-payload-4242');

    const continuedWait = cardFor(afterOld.newTurns, 'WaitFor');
    expect(continuedWait['input']).toEqual({ timeout: 5, task_id: oldTaskId });
    expect(textField(continuedWait, 'output')).toContain('wait_status: completed');
    expect(modelToolTexts(afterOld.lastRequest)).toContain('legacy-task-payload-4242');
    expect(modelToolTexts(afterOld.lastRequest)).toContain('wait_status: completed');

    const afterMixed = await continueTurn(server, model, id, 'Combine the new timeout argument with legacy Bash and media arguments.', [
      taskOutput({ task_id: oldTaskId, timeout: 2 }, { invalid: true }),
      bash({ command: 'echo compat-bash-ok', timeout: 45 }),
      call('ReadMediaFile', { path: 'pixel.png', full_resolution: true }),
      say('Both old and new arguments completed.'),
    ]);
    const mixedBash = cardFor(afterMixed.newTurns, 'Bash', 'command', 'echo compat-bash-ok');
    expect(mixedBash['input']).toEqual({ command: 'echo compat-bash-ok', timeout: 45 });
    expect(textField(mixedBash, 'output')).toContain('compat-bash-ok');

    const mixedMedia = cardFor(afterMixed.newTurns, 'ReadMediaFile');
    expect(mixedMedia['input']).toEqual({ path: 'pixel.png', full_resolution: true });
    expect(textField(mixedMedia, 'output')).toContain('pixel.png');
    expectHasMedia(mixedMedia);

    const mixedTaskOutput = cardFor(afterMixed.newTurns, 'TaskOutput');
    expect(mixedTaskOutput['outcome']).toBe('completed');
    expect(argsOf(mixedTaskOutput)).toEqual({ task_id: oldTaskId, timeout: 2 });
    expect(modelToolTexts(afterMixed.lastRequest)).toContain('compat-bash-ok');

    const contextMessages = contextOf(afterMixed.firstRequest.view.messages);
    expect(contextMessages.some((message) => message.text === 'Old task parameters still work.')).toBe(true);
    const answeredCallIds = new Set(contextMessages.filter((message) => message.role === 'tool').map((message) => message.callId));
    const orphanCallIds = contextMessages
      .flatMap((message) => message.calls ?? [])
      .map((call) => call.id)
      .filter((callId) => !answeredCallIds.has(callId));
    expect(orphanCallIds, 'every historical tool call still has its tool result in the model context').toEqual([]);
  } finally {
    await closeAll(servers);
  }
});

test.for([
  { version: '2.10.2' as const, expectWaitFor: true },
  { version: '2.9.1' as const, expectWaitFor: false },
])('a real $version session restores its settled WaitFor baseline decision', { timeout: CORPUS_TIMEOUT_MS }, async (variant, { model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const corpus = variant.version === '2.10.2' ? corpus210 : corpus291;
    const { server } = await bootCorpus(corpus, testHome, model, servers, { withMedia: variant.version === '2.10.2' });
    const id = corpus.manifest.sessionId;
    await openAndVerify(server, id);
    const { firstRequest, newTurns } = await continueTurn(server, model, id, `Continue this ${variant.version} session.`, [
      say(`Continued ${variant.version}.`),
    ]);
    expect(firstRequest.tools).toContain('Bash');
    expect(firstRequest.tools).toContain('TaskOutput');
    expect(firstRequest.tools.includes('WaitFor'), 'WaitFor presence matches this release settled tool set').toBe(variant.expectWaitFor);
    expect(hasAssistantReply(newTurns, `Continued ${variant.version}.`)).toBe(true);
  } finally {
    await closeAll(servers);
  }
});

test.for([
  {
    name: 'approved',
    decision: 'approved' as const,
    expectedOutcome: 'completed',
    command: "printf 'approved-body-on-disk\\n' | tee approved-file.txt",
    file: 'approved-file.txt',
    expectedFileContent: 'approved-body-on-disk\n' as string | null,
    expectedToolMessage: 'approved-body-on-disk',
  },
  {
    name: 'rejected',
    decision: 'rejected' as const,
    expectedOutcome: 'failed',
    command: "printf 'must-never-reach-disk\\n' > rejected-file.txt",
    file: 'rejected-file.txt',
    expectedFileContent: null as string | null,
    expectedToolMessage: 'user chose not to run it',
  },
])('manual Bash approval on a restored 2.10.2 session stays $name-resolvable and finishes cleanly', { timeout: CORPUS_TIMEOUT_MS }, async (variant, { model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    await openAndVerify(server, id);
    model.script(bash(variant.command), say(`Manual ${variant.name} turn finished.`));
    await server.prompt(id, 'Run a command that asks for approval.', { permissionMode: 'manual' });
    const pending = await server.waitForInteraction(id);
    expect(pending.kind).toBe('approval');
    expect((await server.session(id)).pending_interaction).toBe('approval');
    await verifyKapSchemas(server);

    await server.answer(id, pending.interaction_id, variant.decision === 'approved' ? { kind: 'approval', decision: 'approved' } : { kind: 'approval', decision: 'rejected', feedback: 'user chose not to run it' });
    const idle = await server.waitIdle(id);
    expect(idle.last_turn_outcome).toBe('completed');
    await verifyKapSchemas(server);
    await verifyKapInvariants(server);
    await expectHealthyServer(server, id);

    const turns = await server.turns(id);
    const card = cardFor(turns, 'Bash', 'command', variant.command);
    expect(card['status']).toBe('ended');
    expect(card['outcome']).toBe(variant.expectedOutcome);
    expect(textField(card, 'output') + textField(card, 'error')).toContain(variant.expectedToolMessage);
    const onDisk = await readFile(join(testHome.workspace, variant.file), 'utf8').then((text) => text, () => null);
    expect(onDisk, 'approved command writes its file while rejected command never touches disk').toBe(variant.expectedFileContent);
    const lastRequest = model.requests('main').at(-1)!;
    expect(modelToolTexts(lastRequest)).toContain(variant.expectedToolMessage);
  } finally {
    await closeAll(servers);
  }
});

test('a question on a restored 2.10.2 session waits for the user and delivers the answer back to the model', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    await openAndVerify(server, id);
    model.script(
      askUserQuestion({ questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Blue' }, { label: 'Green' }] }] }),
      say('Received the chosen colour.'),
    );
    await server.prompt(id, 'Ask the user for a colour.');
    const pending = await server.waitForInteraction(id);
    expect(pending.kind).toBe('question');
    expect((await server.session(id)).pending_interaction).toBe('question');
    await verifyKapSchemas(server);

    const questions = (pending.request as { readonly questions: readonly { readonly id: string; readonly options: readonly { readonly id: string }[] }[] }).questions;
    const answers = Object.fromEntries(questions.map((question) => [question.id, { kind: 'single', option_id: question.options[0]!.id }]));
    await server.answer(id, pending.interaction_id, { kind: 'question', answers });
    const idle = await server.waitIdle(id);
    expect(idle.last_turn_outcome).toBe('completed');
    await expectHealthyServer(server, id);

    const turns = await server.turns(id);
    const matchingQuestionCards = toolCalls(turns, 'AskUserQuestion').filter((item) => JSON.stringify(argsOf(item)).includes('"question":"Which colour?"'));
    expect(matchingQuestionCards).toHaveLength(1);
    const card = matchingQuestionCards[0]!;
    expect(card['status']).toBe('ended');
    expect(card['outcome']).toBe('completed');
    expect(JSON.parse(textField(card, 'output'))).toEqual({ answers: { 'Which colour?': 'Blue' } });
    expect(modelToolTexts(model.requests('main').at(-1)!)).toContain('Blue');
    expect(hasAssistantReply(turns, 'Received the chosen colour.')).toBe(true);
  } finally {
    await closeAll(servers);
  }
});

test('undo and compaction on a restored 2.10.2 session keep the conversation consistent and resumable after restart', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server, wirePath } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    const replayed = await openAndVerify(server, id);
    const extra = await continueTurn(server, model, id, 'Add a turn to undo later.', [say('Temporary turn before undo.')]);
    const addedTurn = extra.turns.find((turn) => turn.items.some((item) => item['text'] === 'Temporary turn before undo.'))!;
    const addedTurnId = addedTurn['turn_id'];
    expect(replayed.length).toBeLessThan(extra.turns.length);

    const undone = await server.undo(id, addedTurnId);
    expect(undone.removed_turn_ids).toContain(addedTurnId);
    await expectHealthyServer(server, id);
    const afterUndo = await server.turns(id);
    expect(afterUndo.some((turn) => turn['turn_id'] === addedTurnId), 'undone turn no longer appears in turns').toBe(false);

    model.lane('main').unscripted({ reply: say('Compaction summary of the restored session.') });
    try {
      await server.compact(id);
      await server.waitIdle(id);
    } finally {
      model.lane('main').unscripted('fail');
    }
    await expectHealthyServer(server, id);

    const afterCompact = await continueTurn(server, model, id, 'Keep chatting after compaction.', [say('Continues after compaction.')]);
    expect(hasAssistantReply(afterCompact.newTurns, 'Continues after compaction.')).toBe(true);
    await untilTurnEndedInWire(wirePath, corpus210.manifest.writer, afterCompact.turns.at(-1)?.['turn_number']);
    const finalTurns = await server.turns(id);
    const closedId = server.pid;
    await server.close();
    expect(server.pid).toBe(closedId);
    const reopened = await startTrackedServer(testHome, servers);
    expect(withoutThinkingTime(await reopened.turns(id))).toEqual(withoutThinkingTime(finalTurns));
    await verifyKapSchemas(reopened);
  } finally {
    await closeAll(servers);
  }
});

test('TaskOutput with timeout 0 and no task_id on a restored 2.10.2 session fails as a defined tool result and completes', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers);
    const id = corpus210.manifest.sessionId;
    await openAndVerify(server, id);
    const { newTurns } = await continueTurn(server, model, id, 'Call TaskOutput with timeout zero and omit task_id.', [
      call('TaskOutput', { timeout: 0 }, { invalid: true }),
      say('Missing task_id was reported as a tool failure.'),
    ]);
    const failed = toolCalls(newTurns, 'TaskOutput');
    expect(failed).toHaveLength(1);
    expect(failed[0]!['status']).toBe('ended');
    expect(failed[0]!['outcome']).toBe('failed');
    expect(String(failed[0]!['error'])).toContain('task_id is required when timeout is 0');
    expect(hasAssistantReply(newTurns, 'Missing task_id was reported as a tool failure.')).toBe(true);
  } finally {
    await closeAll(servers);
  }
});

test('tool policy disabling WaitFor still governs a restored 2.10.2 session that has WaitFor in its baseline', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers, { toolsDisabled: ['WaitFor'] });
    const id = corpus210.manifest.sessionId;
    const replayed = await openAndVerify(server, id);
    expect(toolCalls(replayed, 'WaitFor').length).toBeGreaterThan(0);
    const { newTurns } = await continueTurn(server, model, id, 'Try calling WaitFor while policy disables it.', [
      call('WaitFor', { timeout: 5 }),
      say('Disabled WaitFor attempt handled.'),
    ]);
    const attempted = toolCalls(newTurns, 'WaitFor');
    expect(attempted).toHaveLength(1);
    expect(attempted[0]!['status']).toBe('ended');
    expect(attempted[0]!['outcome']).toBe('failed');
    expect(String(attempted[0]!['error'])).toContain('disabled by the active tool policy');
    expect(hasAssistantReply(newTurns, 'Disabled WaitFor attempt handled.')).toBe(true);
  } finally {
    await closeAll(servers);
  }
});

test('ReadMediaFile with full_resolution on a restored 2.10.2 session handles a missing workspace media file cleanly', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers, { withMedia: false });
    const id = corpus210.manifest.sessionId;
    await openAndVerify(server, id);
    const { newTurns } = await continueTurn(server, model, id, 'Read pixel.png again with full_resolution.', [
      call('ReadMediaFile', { path: 'pixel.png', full_resolution: true }),
      say('Missing workspace media was reported without crashing.'),
    ]);
    const media = toolCalls(newTurns, 'ReadMediaFile');
    expect(media).toHaveLength(1);
    expect(media[0]!['status']).toBe('ended');
    expect(media[0]!['outcome']).toBe('failed');
    expect(typeof media[0]!['error'] === 'string' && (media[0]!['error'] as string).length > 0).toBe(true);
    expect(hasAssistantReply(newTurns, 'Missing workspace media was reported without crashing.')).toBe(true);
  } finally {
    await closeAll(servers);
  }
});

test('ReadMediaFile stays registered for a restored 2.10.2 session while a new session on current code uses Read for media', { timeout: CORPUS_TIMEOUT_MS }, async ({ model, testHome }) => {
  const servers: KapProcess[] = [];
  try {
    const { server } = await bootCorpus(corpus210, testHome, model, servers);
    const legacyId = corpus210.manifest.sessionId;
    await openAndVerify(server, legacyId);
    const legacy = await continueTurn(server, model, legacyId, 'Read pixel.png with the restored media tool.', [
      call('ReadMediaFile', { path: 'pixel.png', full_resolution: true }),
      say('Restored ReadMediaFile read the image.'),
    ]);
    expect(legacy.firstRequest.tools).toContain('ReadMediaFile');
    expect(toolCalls(legacy.newTurns, 'ReadMediaFile')).toHaveLength(1);
    expect(toolCalls(legacy.newTurns, 'ReadMediaFile')[0]!['outcome']).toBe('completed');

    const fresh = await server.createSession({ cwd: testHome.workspace, title: 'New session media control' });
    const freshReply = await continueTurn(server, model, fresh.id, 'Check what tools this fresh session has.', [
      say('Fresh session tools checked.'),
    ]);
    expect(hasAssistantReply(freshReply.newTurns, 'Fresh session tools checked.')).toBe(true);
    const freshRequest = model.requests('main').find((req) => req.userTextsSinceReply.includes('Check what tools this fresh session has.'))!;
    expect(freshRequest.tools).toContain('Read');
    expect(freshRequest.tools).not.toContain('ReadMediaFile');
  } finally {
    await closeAll(servers);
  }
});
