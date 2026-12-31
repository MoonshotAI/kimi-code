import { execFile } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { createTestHome, kimiCliCommand, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, LONG_SESSION_NOTES, longSessionNotes, runTurns } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PerfReport } from '../support/perf-metrics';
import { median, ratio, reopenGrowthStats } from '../support/perf-stats';

const TURNS = 400;
const REQUEST_GROWTH_LIMIT = 6.7;
const REOPEN_GROWTH_LIMIT = 1.24;
const REOPEN_NOISE_FLOOR = 0.25;
const REOPEN_ROUNDS = 12;
const SIZES = ['tiny', 'half', 'full'] as const;
const exec = promisify(execFile);

describe('long session performance', () => {
  const report = new PerfReport('long-session');
  let home: TestHome | undefined;
  let model: FakeModel | undefined;
  let server: KapProcess | undefined;
  let requestEarly = 0;
  let requestLate = 0;
  let requestGrowth = 0;
  let reopenTiny = 0;
  let reopenHalf = 0;
  let reopenFull = 0;
  let reopenHalfCost = 0;
  let reopenEffectiveHalfCost = 0;
  let reopenFullCost = 0;
  let reopenGrowth = 0;

  beforeAll(async () => {
    const labels = { turns: String(TURNS) };
    home = await createTestHome('perf-long-session');
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(home.dataDir, { ...fakeModelConfig(model, { maxContextSize: 8_000_000 }), promptPrediction: { enabled: false } });
    await writeFile(join(home.workspace, LONG_SESSION_NOTES), longSessionNotes());
    server = await KapProcess.start({ home, command: kimiCliCommand(), env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });

    const warm = await server.createSession();
    await runTurns(server, model, { sessionId: warm.id, from: 1, to: 1 });
    const tiny = await server.createSession();
    await runTurns(server, model, { sessionId: tiny.id, from: 1, to: 1 });
    const half = await server.createSession();
    await runTurns(server, model, { sessionId: half.id, from: 1, to: TURNS / 2 });
    const full = await server.createSession();
    const earlyTurns = await runTurns(server, model, { sessionId: full.id, from: 1, to: 30 });
    const earlyRss = process.platform === 'win32' ? undefined : await residentKiB(server.pid);
    const laterTurns = await runTurns(server, model, { sessionId: full.id, from: 31, to: TURNS });
    if (earlyRss !== undefined) {
      const lateRss = await residentKiB(server.pid);
      report.add({ name: 'long_session.rss.growth', value: ratio(lateRss, earlyRss), unit: 'ratio', kind: 'ratio', labels });
    }
    const timings = [...earlyTurns, ...laterTurns];
    const early = timings.slice(10, 30);
    const late = timings.slice(-20);
    requestEarly = median(early.map((timing) => timing.requestMs));
    requestLate = median(late.map((timing) => timing.requestMs));
    for (const [name, value] of [
      ['long_session.request.early', requestEarly],
      ['long_session.request.late', requestLate],
      ['long_session.turn.early', median(early.map((timing) => timing.turnMs))],
      ['long_session.turn.late', median(late.map((timing) => timing.turnMs))],
    ] as const) report.add({ name, value, unit: 'ms', kind: 'wallclock', labels });
    requestGrowth = ratio(requestLate, requestEarly);
    report.add({ name: 'long_session.request.growth', value: requestGrowth, unit: 'ratio', kind: 'ratio', labels });

    const sessions = { tiny, half, full };
    const latest = { tiny: '', half: '', full: '' };
    for (const size of SIZES) {
      const history = await server.turns(sessions[size].id);
      const expected = { tiny: 1, half: TURNS / 2, full: TURNS }[size];
      if (history.length !== expected) throw new Error(`The ${size} session has ${history.length} turns instead of ${expected}`);
      latest[size] = history.at(-1)?.turn_id ?? '';
    }
    const reopen = { tiny: [] as number[], half: [] as number[], full: [] as number[] };
    for (let round = 0; round < REOPEN_ROUNDS; round += 1) {
      await server.restart();
      const socket = await server.connect();
      try {
        await socket.subscribe(warm.id, { timeoutMs: TIMEOUTS.server });
        for (let position = 0; position < SIZES.length; position += 1) {
          const size = SIZES[(round + position) % SIZES.length]!;
          const { id } = sessions[size];
          const start = performance.now();
          await socket.subscribe(id, { timeoutMs: TIMEOUTS.server });
          reopen[size].push(performance.now() - start);
          const shown = socket.turns(id).at(-1)?.turn_id;
          if (shown !== latest[size]) throw new Error(`Opening the ${size} session showed turn ${shown} last instead of ${latest[size]}`);
        }
      } finally {
        await socket.close();
      }
    }
    const reopenStats = reopenGrowthStats({
      tiny: reopen.tiny,
      half: reopen.half,
      full: reopen.full,
      turns: TURNS,
      noiseFloor: REOPEN_NOISE_FLOOR,
    });
    reopenTiny = reopenStats.tiny;
    reopenHalf = reopenStats.half;
    reopenFull = reopenStats.full;
    for (const [size, value] of [['tiny', reopenTiny], ['half', reopenHalf], ['full', reopenFull]] as const) {
      report.add({ name: `long_session.reopen.${size}`, value, unit: 'ms', kind: 'wallclock', labels });
    }
    reopenHalfCost = reopenStats.halfCost;
    reopenEffectiveHalfCost = reopenStats.effectiveHalfCost;
    reopenFullCost = reopenStats.fullCost;
    reopenGrowth = reopenStats.growth;
    report.add({ name: 'long_session.reopen.growth', value: reopenGrowth, unit: 'ratio', kind: 'ratio', labels });

    const sessionsDir = join(home.dataDir, 'sessions');
    const workspaces = await readdir(sessionsDir, { withFileTypes: true });
    const matches: string[] = [];
    for (const workspace of workspaces.filter((entry) => entry.isDirectory())) {
      const sessions = await readdir(join(sessionsDir, workspace.name));
      if (sessions.includes(full.id)) matches.push(join(sessionsDir, workspace.name, full.id, 'agents', 'main', 'wire.jsonl'));
    }
    if (matches.length !== 1) throw new Error(`Expected one wire.jsonl for session ${full.id}, found ${matches.length}`);
    const wire = await readFile(matches[0]!);
    const lastRequest = model.requests('main').at(-1);
    if (lastRequest === undefined) throw new Error('The full session sent no main request');
    report.add({ name: 'long_session.size.wire_bytes', value: wire.byteLength, unit: 'bytes', kind: 'count', labels });
    report.add({ name: 'long_session.size.wire_lines', value: wire.toString('utf8').split('\n').filter((line) => line !== '').length, unit: 'lines', kind: 'count', labels });
    report.add({ name: 'long_session.size.last_request_bytes', value: Buffer.byteLength(lastRequest.rawBody, 'utf8'), unit: 'bytes', kind: 'count', labels });
  });

  afterAll(async () => {
    const failures: unknown[] = [];
    for (const cleanup of [() => report.write(), () => server?.close(), () => model?.verify(), () => model?.close(), () => home?.remove()]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Long-session performance cleanup failed');
  });

  it('reaches the model on the last turns of a long session in time that grows far slower than the history', () => {
    expect(requestGrowth, `Request latency: early ${requestEarly} ms, late ${requestLate} ms, growth ${requestGrowth}, limit ${REQUEST_GROWTH_LIMIT}; inspect work that grows with the history on every turn`).toBeLessThanOrEqual(REQUEST_GROWTH_LIMIT);
  });

  it('reopens a long session in time that grows no faster than its history', () => {
    const halfCostLabel =
      reopenEffectiveHalfCost > reopenHalfCost
        ? `${reopenHalfCost} ms (floored to ${reopenEffectiveHalfCost} ms)`
        : `${reopenHalfCost} ms`;
    expect(
      reopenGrowth,
      `Reopen latency: tiny ${reopenTiny} ms, half ${reopenHalf} ms, full ${reopenFull} ms; over the median tiny session, half costs ${halfCostLabel} and full ${reopenFullCost} ms; per-turn growth ${reopenGrowth}, limit ${REOPEN_GROWTH_LIMIT}; inspect replaying the session on open`,
    ).toBeLessThanOrEqual(REOPEN_GROWTH_LIMIT);
  });
});

async function residentKiB(pid: number): Promise<number> {
  const { stdout } = await exec('ps', ['-o', 'rss=', '-p', String(pid)]);
  const value = Number(stdout.trim());
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Could not read resident memory for process ${pid}: ${stdout}`);
  return value;
}
