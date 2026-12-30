import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  AFTER_UNDO_ANSWER,
  AFTER_UNDO_PROMPT,
  createGitRepository,
  installCorpus,
  recipeOf,
  RELEASED_ANSWER,
  RELEASED_PROMPT,
  releasedCorpora,
  releasedCorpus,
  slashPathOf,
  STEER_PROMPT,
  STEERED_ANSWER,
} from '@moonshot-ai/testkit/fixtures';
import { bash, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { harnessFixtures, MODEL_CONFIG, runTurn, type HarnessFixtures } from './harness-fixtures';
import { recordingTelemetry, type TelemetryRecord } from './telemetry';

const test = base.extend<HarnessFixtures>(harnessFixtures());
const undone = (await releasedCorpora()).filter((corpus) => recipeOf(corpus) === 'undo-and-steer');

describe('a session that is not open', () => {
  test('keeps the failed turn between successful turns when resuming recent history from 2.7.3', async ({ openHarness, testHome }) => {
    const corpus = await releasedCorpus('2.7.3');
    await installCorpus(corpus, testHome);
    const harness = openHarness();
    await harness.setConfig(MODEL_CONFIG);

    const session = await harness.resumeSession({ id: corpus.manifest.sessionId, replayTurnLimit: 5 });
    const replay = session.getResumeState()?.agents['main']?.replay;
    expect(replay?.filter(record => record.type === 'turn_ended')).toMatchObject([
      { turnId: 1, reason: 'completed' },
      { turnId: 2, reason: 'failed', error: { code: 'provider.auth_error' } },
      { turnId: 3, reason: 'completed' },
      { turnId: 4, reason: 'completed' },
      { turnId: 5, reason: 'completed' },
    ]);
  });

  test.for(undone)('is resumed from $version without the exchange that was undone, in the order it was written', async (corpus, { openHarness, testHome }) => {
    await installCorpus(corpus, testHome);
    const harness = openHarness();
    await harness.setConfig(MODEL_CONFIG);

    const session = await harness.resumeSession({ id: corpus.manifest.sessionId });
    const replay = session.getResumeState()?.agents['main']?.replay ?? [];
    const texts = replay.flatMap((record) => (record.type === 'message' && record.message.origin?.kind !== 'injection' ? [record.message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')] : []));
    expect(texts).toEqual([RELEASED_PROMPT, RELEASED_ANSWER, AFTER_UNDO_PROMPT, AFTER_UNDO_ANSWER, STEER_PROMPT, STEERED_ANSWER]);
  });

  test('is reopened by a reload, with its history and saved metadata, and takes the next prompt', async ({ openHarness, model, testHome }) => {
    model.script(say('First answer.'), say('Second answer.'));
    const records: TelemetryRecord[] = [];
    const harness = openHarness({ telemetry: recordingTelemetry(records) });
    await harness.setConfig({ ...MODEL_CONFIG, promptPrediction: { enabled: false } });
    const first = await harness.createSession({ workDir: testHome.workspace });
    await first.updateMetadata({ ticket: 'A-1', owner: 'kim' });
    await runTurn(first, 'first question');
    await first.close();
    records.length = 0;

    const reopened = await harness.reloadSession({ id: ` ${first.id} ` });

    expect(reopened).not.toBe(first);
    expect(harness.getSession(first.id)).toBe(reopened);
    expect(reopened.getResumeState()?.sessionMetadata.custom).toEqual({ ticket: 'A-1', owner: 'kim' });
    await reopened.updateMetadata({ owner: 'lee' });
    expect(reopened.getResumeState()?.sessionMetadata.custom).toEqual({ ticket: 'A-1', owner: 'lee' });
    expect(reopened.summary?.metadata).toEqual({ ticket: 'A-1', owner: 'lee' });
    await runTurn(reopened, 'second question');
    expect(model.request(1).texts('assistant')).toEqual(['First answer.']);
    expect(records.filter(({ event }) => event.startsWith('session_')).map(({ event, sessionId, properties }) => [event, sessionId, properties?.['resumed'], properties?.['source']])).toEqual([
      ['session_started', first.id, true, 'resume'],
      ['session_reload', first.id, undefined, undefined],
    ]);
  });

  test.skipIf(process.platform === 'win32')('keeps a server started with & running through a reload', async ({ harness, model, testHome }) => {
    const pidFile = join(testHome.workspace, 'server.pid');
    const isRunning = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    model.script(bash("sh -c 'echo $$ > server.pid; until [ -e stop ]; do sleep 0.1; done' > /dev/null 2>&1 &"), say('Started.'));
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'yolo' });
    await runTurn(session, 'start the server');
    await expect.poll(async () => Number(await readFile(pidFile, 'utf8').catch(() => '0'))).toBeGreaterThan(1);
    const pid = Number(await readFile(pidFile, 'utf8'));
    try {
      const reloaded = await harness.reloadSession({ id: session.id });
      expect(isRunning(pid)).toBe(true);
      await reloaded.close();
      await expect.poll(() => isRunning(pid), { timeout: 10_000 }).toBe(false);
    } finally {
      await writeFile(join(testHome.workspace, 'stop'), '');
    }
  });

  test('is reopened in another directory of its project by a move, and refuses another project', async ({ harness, model, testHome }) => {
    model.script(say('First answer.'), say('Second answer.'));
    const repo = await createGitRepository(join(testHome.root, 'repo'));
    const inside = join(repo, 'packages');
    await mkdir(inside);
    const first = await harness.createSession({ workDir: repo });
    await runTurn(first, 'first question');
    await first.close();

    await expect(harness.moveSession({ id: first.id, workDir: testHome.workspace })).rejects.toMatchObject({ name: 'KimiError', message: expect.stringContaining('belongs to a different project') });
    expect(harness.getSession(first.id)).toBeUndefined();
    const moved = await harness.moveSession({ id: first.id, workDir: inside });

    expect(moved.id).toBe(first.id);
    expect(moved.workDir).toBe(slashPathOf(inside));
    expect(harness.getSession(first.id)).toBe(moved);
    expect(await moved.getEnvironment()).toMatchObject({ environmentId: 'local', cwd: slashPathOf(inside) });
    await runTurn(moved, 'second question');
    expect(model.request(1).texts('assistant')).toEqual(['First answer.']);
  });

  test('is reported as not found by every call that would reopen it once it does not exist', async ({ harness, testHome }) => {
    const id = 'session_missing';
    const notFound = { name: 'KimiError', code: 'session.not_found' };
    await expect(harness.reloadSession({ id })).rejects.toMatchObject(notFound);
    await expect(harness.moveSession({ id, workDir: testHome.workspace })).rejects.toMatchObject(notFound);
    await expect(harness.resumeSession({ id })).rejects.toMatchObject(notFound);
    await expect(harness.deleteSession(id)).rejects.toMatchObject(notFound);
    expect(harness.sessions.size).toBe(0);
  });
});

test('session ids and titles that are missing or blank are rejected with their own codes', async ({ harness, testHome }) => {
  const session = await harness.createSession({ workDir: testHome.workspace });
  await harness.renameSession({ id: session.id, title: 'Kept title' });

  await expect(harness.resumeSession({ id: undefined as never })).rejects.toMatchObject({ code: 'session.id_required' });
  await expect(harness.forkSession({ id: '  ' })).rejects.toMatchObject({ code: 'session.id_empty' });
  await expect(harness.deleteSession('')).rejects.toMatchObject({ code: 'session.id_empty' });
  await expect(harness.renameSession({ id: session.id, title: '  ' })).rejects.toMatchObject({ code: 'session.title_empty' });
  await expect(harness.createSession({ workDir: testHome.workspace, environmentCwd: '/srv' })).rejects.toMatchObject({ code: 'request.invalid' });

  expect((await harness.listSessions()).map(({ id, title }) => ({ id, title }))).toEqual([{ id: session.id, title: 'Kept title' }]);
});
