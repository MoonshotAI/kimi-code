import { glob, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LONG_SESSION_NOTES, longSessionNotes, runTurns } from '@moonshot-ai/testkit/kap';
import { say } from '@moonshot-ai/testkit/model';
import { expect, it } from 'vitest';

import { median } from '../../../../../tests/scenarios/support/perf-stats';

import { withSession, type Session } from './fixture';
import { paired } from './paired';
import { resources } from './resources';

async function checkShortTask({ server, model }: Session) {
  const { id } = await server.createSession();
  const trials = await runTurns(server, model, {
    sessionId: id, from: 1, to: 5,
    turn: () => ({ prompt: 'Is the project ready?', steps: [say('Ready.')] }),
  });
  return median(trials.map(row => row.turnMs));
}

async function steps(root: string, id: string) {
  const files = [];
  for await (const file of glob(`sessions/*/${id}/agents/main/wire.jsonl`, { cwd: root })) files.push(file);
  expect(files).toHaveLength(1);
  const body = await readFile(join(root, files[0]!), 'utf8');
  const timings = [];
  for (const line of body.split('\n')) {
    if (!line) continue;
    const row = JSON.parse(line) as { type: string; event?: { type: string; llmRequestBuildMs?: number; llmClientBlockedMs?: number } };
    if (row.type === 'context.append_loop_event' && row.event?.type === 'step.end') {
      timings.push({ build: row.event.llmRequestBuildMs, blocked: row.event.llmClientBlockedMs });
    }
  }
  return timings;
}

it('compares equal work late in a long session and checks a short task afterwards', async () => {
  await paired('long', {
    request: { extraMs: 25, ratio: 1.4 },
    turn: { extraMs: 60, ratio: 1.4 },
    reopen: { extraMs: 150, ratio: 1.4 },
    recovery: { extraMs: 40, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const { home, server, model } = session;
    await writeFile(join(home.workspace, LONG_SESSION_NOTES), longSessionNotes());
    const before = await checkShortTask(session);
    const { id } = await server.createSession();
    const usage = [];
    const turns = [];
    let from = 1;
    for (const to of [30, 200, 400]) {
      turns.push(...await runTurns(server, model, { sessionId: id, from, to }));
      usage.push(await resources(server.pid));
      from = to + 1;
    }
    expect(turns.every(t => t.requests === 2)).toBe(true);
    const full = await server.turns(id);
    expect(full).toHaveLength(400);
    expect(model.requests('main').at(-1)?.texts('tool').join('')).toContain('Read these notes');
    const recovery = await checkShortTask(session);
    const after = await resources(server.pid);
    const events = await steps(home.dataDir, id);
    expect(events).toHaveLength(800);
    const samples = [];
    for (let round = 0; round < 3; round++) {
      await server.restart();
      const socket = await server.connect();
      try {
        const start = performance.now();
        await socket.subscribe(id);
        samples.push(performance.now() - start);
        expect(socket.turns(id).at(-1)?.turn_id).toBe(full.at(-1)!.turn_id);
      } finally {
        await socket.close();
      }
    }
    const late = turns.slice(-20);
    return {
      durations: {
        request: median(late.map(t => t.requestMs)),
        turn: median(late.map(t => t.turnMs)),
        reopen: median(samples),
        recovery,
      },
      counters: after ? { rss_kib: after.rssKiB, cpu_seconds: after.cpuSeconds, remaining_processes: after.processes } : undefined,
      details: { samples, usage, before, after, late, steps: events.slice(-40) },
    };
  }, { maxContextSize: 8_000_000 }));
}, 25 * 60_000);
