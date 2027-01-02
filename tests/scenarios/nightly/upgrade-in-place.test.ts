import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, RICH_CONTINUE_ANSWER, RICH_CONTINUE_PROMPT, TestProcess } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapTurn } from '@moonshot-ai/testkit/kap';
import { say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

import { expectContinuedContext } from '../support/released-checks';
import { writerEnv } from '../support/released-writer';
import { prepareUpgradeSession, sessionsForWorkspace, untilUpgradeTurnEndedOnDisk, UPGRADE_ENV, upgradeWriter, withoutCompactionTime, type SessionList } from '../support/upgrade-in-place';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures({ checkPromptCache: false }) });
const writer = upgradeWriter();
const RENAMED = '升级前改过名的会话';

test(`the current build continues, through KAP, the session ${writer.spec} wrote in the same home, and recovers it after a crash`, async ({ testHome, model }) => {
  const { session, context } = await prepareUpgradeSession(writer, testHome, model);
  const previous = await KapProcess.start({ home: testHome, command: { entry: writer.entry }, env: { ...writerEnv(testHome), ...UPGRADE_ENV } });
  let recorded: readonly Record<string, unknown>[];
  let listed: SessionList;
  try {
    await previous.rest.post(`/api/v1/sessions/${session.id}/profile`, { title: RENAMED });
    recorded = withoutCompactionTime(await previous.turns(session.id));
    listed = await sessionsForWorkspace(previous, session.workspaceKey);
    expect(listed.items.map(({ id, title }) => ({ id, title }))).toEqual([{ id: session.id, title: RENAMED }]);
  } finally {
    await previous.close();
  }

  // The home of the release does not turn it off, so after the upgrade the current build predicts the next prompt, as it does for users.
  const predictions = model.route('prediction', ({ body }) => JSON.stringify(body).includes('"next_prompt_prediction"'));
  model.script(say(RICH_CONTINUE_ANSWER));
  predictions.script(say(JSON.stringify({ show: 'no', message: '' })));
  const server = await KapProcess.start({ home: testHome, env: UPGRADE_ENV });
  let turns: readonly KapTurn[];
  try {
    expect(await sessionsForWorkspace(server, session.workspaceKey), `sessions ${writer.spec} listed`).toEqual(listed);
    expect(await server.turns(session.id), `turns ${writer.spec} showed`).toMatchObject(recorded);
    await server.prompt(session.id, RICH_CONTINUE_PROMPT);
    expect((await server.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    turns = await server.turns(session.id);
    expect(turns, `turns continuing ${writer.spec}`).toMatchObject([...recorded, { status: 'ended', outcome: 'completed', items: [
      { type: 'user_message', text: RICH_CONTINUE_PROMPT },
      { type: 'assistant_message', text: RICH_CONTINUE_ANSWER },
    ] }]);
    await untilUpgradeTurnEndedOnDisk(testHome, session, writer.spec, turns.at(-1)?.['turn_number']);
    await predictions.waitForRequest(0);
  } finally {
    await server.crash();
  }

  const recovered = await KapProcess.start({ home: testHome, env: UPGRADE_ENV });
  try {
    expect(recovered.pid).not.toBe(server.pid);
    const socket = await recovered.connect();
    await socket.subscribe(session.id);
    expect(socket.turns(session.id), `turns continuing ${writer.spec} after a crash`).toEqual(turns);
    expect(await recovered.turns(session.id)).toEqual(turns);
  } finally {
    await recovered.close();
  }
  expectContinuedContext(context);
});

test(`the current build continues, through kimi -p, the session ${writer.spec} wrote in the same home`, async ({ testHome, model }) => {
  const { session, workspace, context } = await prepareUpgradeSession(writer, testHome, model);
  model.script(say(RICH_CONTINUE_ANSWER));
  const cli = TestProcess.start({
    label: `kimi -p continuing ${writer.spec}`,
    command: kimiCliCommand(),
    args: ['-S', session.id, '-p', RICH_CONTINUE_PROMPT, '--output-format', 'stream-json'],
    cwd: workspace,
    env: kimiCliEnv(testHome, UPGRADE_ENV),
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
  expectContinuedContext(context);
});
