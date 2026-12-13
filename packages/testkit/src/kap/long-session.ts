import { TestkitError } from '#/errors';
import type { KapClient } from '#/kap/client';
import type { FakeModel } from '#/model/fake-model';
import { say } from '#/model/steps';
import { read } from '#/model/tools';
import type { ScriptedStep } from '#/model/types';

export const LONG_SESSION_NOTES = 'long-session-notes.md';

export interface LongSessionTurn {
  readonly prompt: string;
  readonly steps: readonly ScriptedStep[];
}

export interface TurnTiming {
  readonly turn: number;
  readonly requestMs: number;
  readonly turnMs: number;
  readonly requests: number;
}

export interface RunTurnsOptions {
  readonly sessionId: string;
  readonly from: number;
  readonly to: number;
  readonly turn?: (turn: number) => LongSessionTurn;
}

export function longSessionNotes(): string {
  return ['# Long session notes', '', ...Array.from({ length: 16 }, (_, index) => `${index + 1}. Read these notes, keep the history, and continue to the next turn.`), ''].join('\n');
}

export function longSessionTurn(turn: number): LongSessionTurn {
  return {
    prompt: `Turn ${turn}: read ${LONG_SESSION_NOTES} and say what comes next.`,
    steps: [read(LONG_SESSION_NOTES), say(`Turn ${turn}: next comes turn ${turn + 1}.`)],
  };
}

export async function runTurns(server: KapClient, model: FakeModel, options: RunTurnsOptions): Promise<TurnTiming[]> {
  const { sessionId, from, to } = options;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
    throw new TestkitError(`runTurns needs positive integer bounds with from <= to, got ${from}..${to}`);
  }
  const timings: TurnTiming[] = [];
  for (let turn = from; turn <= to; turn += 1) {
    const { prompt, steps } = (options.turn ?? longSessionTurn)(turn);
    model.script(...steps);
    const before = model.requests('main').length;
    const start = performance.now();
    await server.prompt(sessionId, prompt);
    await server.waitIdle(sessionId);
    const end = performance.now();
    const requests = model.requests('main').slice(before);
    if (requests.length !== steps.length) {
      throw new TestkitError(`Turn ${turn} expected ${steps.length} main requests, received ${requests.length}`);
    }
    const unfinished = requests.filter((request) => request.state !== 'finished');
    if (unfinished.length > 0) {
      throw new TestkitError(`Turn ${turn} has unfinished main requests: ${unfinished.map((request) => `${request.index} (${request.state})`).join(', ')}`);
    }
    const first = requests[0];
    if (first === undefined) throw new TestkitError(`Turn ${turn} has no main request to time`);
    timings.push({ turn, requestMs: first.receivedAt - start, turnMs: end - start, requests: requests.length });
  }
  return timings;
}
