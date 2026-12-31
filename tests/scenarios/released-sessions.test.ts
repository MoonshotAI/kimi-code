import {
  AFTER_UNDO_ANSWER,
  AFTER_UNDO_PROMPT,
  EVERYDAY_LAST_ANSWER,
  EVERYDAY_LAST_PROMPT,
  EVERYDAY_NOTE_PROMPT,
  installCorpus,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  recipeOf,
  RELEASED_ANSWER,
  RELEASED_PROMPT,
  releasedCorpora,
  RICH_CONTINUE_ANSWER,
  RICH_CONTINUE_PROMPT,
  RICH_FINAL_ANSWER,
  STEER_PROMPT,
  STEERED_ANSWER,
  TestProcess,
  writeKimiConfig,
  type ReleasedCorpus,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapTurn } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

import { expectContinuedContext } from './support/released-checks';
import { contextOf, expectedOf, untilTurnEndedOnDisk, type ContextMessage } from './support/released-corpus';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });
const released = await releasedCorpora();
const corpora = released.filter((corpus) => recipeOf(corpus) === 'rich');
const undone = released.filter((corpus) => recipeOf(corpus) === 'undo-and-steer');
const everyday = released.filter((corpus) => recipeOf(corpus) === 'everyday');
const continued = [...corpora, ...everyday];
const AFTER_RESTART_PROMPT = 'And what comes after that?';
const AFTER_RESTART_ANSWER = 'Nothing comes after that.';
const takenBack = [
  ...undone.map((corpus) => ({ corpus, version: corpus.version, picked: AFTER_UNDO_PROMPT })),
  ...everyday.flatMap((corpus) => [EVERYDAY_LAST_PROMPT, AFTER_UNDO_PROMPT, EVERYDAY_NOTE_PROMPT].map((picked) => ({ corpus, version: corpus.version, picked }))),
];

async function installReleased(corpus: ReleasedCorpus, testHome: TestHome, model: FakeModel): Promise<void> {
  await installCorpus(corpus, testHome);
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model, { type: 'openai' }), promptPrediction: { enabled: false } });
  model.script(say(RICH_CONTINUE_ANSWER));
}

function startServer(testHome: TestHome): Promise<KapProcess> {
  return KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
}

test('finds the rich released corpora, those with an undo and a steer, and those of an ordinary day', () => {
  expect(corpora.map((corpus) => corpus.version)).not.toEqual([]);
  expect(undone.map((corpus) => corpus.version)).not.toEqual([]);
  expect(everyday.map((corpus) => corpus.version)).not.toEqual([]);
});

test.for(undone)('continues the session $version wrote without the exchange it undid and with the answer it steered', { timeout: 90_000 }, async (corpus, { model, testHome }) => {
  const { writer, sessionId } = corpus.manifest;
  await installReleased(corpus, testHome, model);
  const server = await startServer(testHome);
  try {
    const turns = await server.turns(sessionId);
    const shownByTurn = turns.map(({ items }) => items.flatMap((item) => (item.type === 'user_message' || item.type === 'assistant_message' ? [item['text']] : [])));
    expect(shownByTurn, `grouped chat of the session ${writer} wrote`).toEqual([
      [RELEASED_PROMPT, RELEASED_ANSWER],
      [AFTER_UNDO_PROMPT, AFTER_UNDO_ANSWER],
      [STEER_PROMPT, STEERED_ANSWER],
    ]);
    await server.prompt(sessionId, RICH_CONTINUE_PROMPT);
    expect((await server.waitIdle(sessionId)).last_turn_outcome).toBe('completed');
  } finally {
    await server.close();
  }
  const lastSent = await expectedOf<ContextMessage[]>(corpus, 'last-sent', testHome);
  const [request] = model.requests('main');
  expect(contextOf(request!.view.messages).slice(0, lastSent.length + 1), `history ${writer} sent, and its last answer`)
    .toEqual([...lastSent, { role: 'assistant', text: STEERED_ANSWER }]);
  expect(request!.userTextsSinceReply).toContain(RICH_CONTINUE_PROMPT);
});

test.for(continued)('continues the session $version wrote through kimi -p with the context $version sent', { timeout: 90_000 }, async (corpus, { model, testHome }) => {
  await installReleased(corpus, testHome, model);
  const cli = TestProcess.start({
    label: `kimi -p continuing ${corpus.manifest.writer}`,
    command: kimiCliCommand(),
    args: ['-S', corpus.manifest.sessionId, '-p', RICH_CONTINUE_PROMPT, '--output-format', 'stream-json'],
    cwd: testHome.workspace,
    env: kimiCliEnv(testHome),
    logDir: testHome.root,
    fetchStubs: kimiServiceStubs(),
  });
  onTestFinished(async () => {
    await cli.forceKill();
  });
  const exit = await cli.closed;
  expect(await cli.networkViolations()).toEqual([]);
  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(cli.stdoutTail()).toContain(JSON.stringify(RICH_CONTINUE_ANSWER));
  expectContinuedContext({
    writer: corpus.manifest.writer,
    firstSent: await expectedOf<ContextMessage[]>(corpus, 'first-sent', testHome),
    lastSent: await expectedOf<ContextMessage[]>(corpus, 'last-sent', testHome),
    lastAnswer: recipeOf(corpus) === 'everyday' ? EVERYDAY_LAST_ANSWER : RICH_FINAL_ANSWER,
    model,
  });
});

test.for(continued)('shows the turns $version showed, continues the session through KAP and recovers it after a crash', { timeout: 120_000 }, async (corpus, { model, testHome }) => {
  const { writer, sessionId } = corpus.manifest;
  await installReleased(corpus, testHome, model);
  const recorded = await expectedOf<KapTurn[]>(corpus, 'turns', testHome);
  const server = await startServer(testHome);
  let turns: readonly KapTurn[];
  try {
    expect(await server.turns(sessionId), `turns ${writer} showed`).toMatchObject(recorded);
    await server.prompt(sessionId, RICH_CONTINUE_PROMPT);
    expect((await server.waitIdle(sessionId)).last_turn_outcome).toBe('completed');
    turns = await server.turns(sessionId);
    expect(turns, `turns continuing ${writer}`).toMatchObject([...recorded, { status: 'ended', outcome: 'completed', items: [
      { type: 'user_message', text: RICH_CONTINUE_PROMPT },
      { type: 'assistant_message', text: RICH_CONTINUE_ANSWER },
    ] }]);
    await untilTurnEndedOnDisk(corpus, testHome, turns.at(-1)?.['turn_number']);
  } finally {
    await server.crash();
  }
  const recovered = await startServer(testHome);
  try {
    expect(recovered.pid).not.toBe(server.pid);
    const socket = await recovered.connect();
    await socket.subscribe(sessionId);
    expect(socket.turns(sessionId), `turns continuing ${writer} after a crash`).toEqual(turns);
    expect(await recovered.turns(sessionId)).toEqual(turns);
  } finally {
    await recovered.close();
  }
  expectContinuedContext({
    writer: corpus.manifest.writer,
    firstSent: await expectedOf<ContextMessage[]>(corpus, 'first-sent', testHome),
    lastSent: await expectedOf<ContextMessage[]>(corpus, 'last-sent', testHome),
    lastAnswer: recipeOf(corpus) === 'everyday' ? EVERYDAY_LAST_ANSWER : RICH_FINAL_ANSWER,
    model,
  });
});

test.for(takenBack)('takes back $picked and everything after it in the session $version wrote, and goes on without them, also after a restart', { timeout: 90_000 }, async ({ corpus, picked }, { model, testHome }) => {
  const { writer, sessionId } = corpus.manifest;
  const lastSent = await expectedOf<ContextMessage[]>(corpus, 'last-sent', testHome);
  const kept = lastSent.slice(0, lastSent.findIndex((message) => message.role === 'user' && message.text === picked));
  const gone = lastSent.slice(kept.length).map((message) => message.text).filter((text) => kept.every((message) => message.text !== text));
  await installReleased(corpus, testHome, model);
  model.script(say(AFTER_RESTART_ANSWER));
  const server = await startServer(testHome);
  try {
    const turns = await server.turns(sessionId);
    const index = turns.findIndex(({ items }) => items[0]?.['text'] === picked);
    await server.undo(sessionId, turns[index]!.turn_id);
    expect(await server.turns(sessionId), `turns ${writer} wrote before the one taken back`).toEqual(turns.slice(0, index));
    await server.prompt(sessionId, RICH_CONTINUE_PROMPT);
    expect((await server.waitIdle(sessionId)).last_turn_outcome).toBe('completed');
    const afterAnswer = await server.turns(sessionId);
    expect(afterAnswer.slice(0, index)).toEqual(turns.slice(0, index));

    await server.restart();
    expect(await server.turns(sessionId), 'turns after a restart').toEqual(afterAnswer);
    await server.prompt(sessionId, AFTER_RESTART_PROMPT);
    expect((await server.waitIdle(sessionId)).last_turn_outcome).toBe('completed');
  } finally {
    await server.close();
  }
  const [afterUndo, afterRestart] = model.requests('main').map((request) => contextOf(request.view.messages));
  expect(afterUndo!.slice(0, kept.length), `history ${writer} sent before "${picked}"`).toEqual(kept);
  expect(afterUndo!.slice(kept.length).filter(({ role }) => role !== 'user'), 'answers and tool results taken back').toEqual([]);
  expect(afterRestart!.slice(0, afterUndo!.length + 1), 'history after a restart').toEqual([...afterUndo!, { role: 'assistant', text: RICH_CONTINUE_ANSWER }]);
  for (const text of gone) expect(afterRestart!.map((message) => message.text), 'messages taken back').not.toContain(text);
  expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[RICH_CONTINUE_PROMPT], [AFTER_RESTART_PROMPT]]);
});
