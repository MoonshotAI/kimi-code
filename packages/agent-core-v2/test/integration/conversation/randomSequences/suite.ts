import { relative } from 'node:path';

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { loadCommand, saveCommand, sequenceSetup, ToolResultCommand, type SavedCommand, type SequenceState } from './grammar';
import { nightlyProblems, REPLAYS, writeNightlyOutcome, type NightlyFailure, type NightlyOutcome, type Replays } from './nightlyReport';
import { requiredSeeds, runRequiredSeeds, type SeedCoverage, type SeedRange } from './nightlySeeds';
import { MAX_RECOVERY_POINTS, sampleRecoveryPoints, type RecoveryPoint } from './recovery';
import { checkRecoverySequences, reportRecoveryPoints } from './recoverySequences';
import { checkSeed, replaySequence, runSeed, type FailedSequence, type SeedCheck, type SequenceConfig, type SequenceProvider, type SequenceSetup } from './runner';

export const MAX_COMMANDS = 20;
const SEED_TIMEOUT_MS = 120_000;
const MINUTE_MS = 60_000;
const DEFAULT_MINUTES = 20;
const NIGHTLY_SEEDS_PER_RUN = 10_000;
const NIGHTLY_SEEDS_PER_FIXED_SEED = 100;
const RUN_ENV = 'RANDOM_SEQUENCES_RUN';
const DAY_ENV = 'RANDOM_SEQUENCES_DAY';
const MINUTES_ENV = 'RANDOM_SEQUENCES_MINUTES';
const RESULTS_ENV = 'RANDOM_SEQUENCES_RESULTS';
const REPLAY_ENV = 'RANDOM_SEQUENCES_REPLAY';
const SUMMARY_ENV = 'GITHUB_STEP_SUMMARY';

type Providers = readonly [SequenceProvider, ...SequenceProvider[]];
type NightlySetup = SequenceSetup<SequenceState>;

export interface SavedSequence {
  readonly config: SequenceConfig;
  readonly commands: readonly SavedCommand[];
}

interface Exploration {
  readonly firstSeed: number;
  readonly minutes: number;
  readonly testFile: string;
  readonly notes: string[];
  readonly recovery?: RecoveryPoint[];
}

interface FoundAt {
  readonly seed: number;
  readonly foundAfterSeconds: number;
}

class ReplayFailure extends Error {}

export function describeRandomSequences(providers: Providers, first: number, last: number): void {
  const suite = providers.join(' and ');
  describe(`random operation sequences on ${suite} keep the prompt cache`, () => {
    describeMode(providers, suite, first, last);
  });
}

function describeMode(providers: Providers, suite: string, first: number, last: number): void {
  const replay = process.env[REPLAY_ENV] ?? '';
  const run = process.env[RUN_ENV] ?? '';
  if (replay !== '') describeReplay(replay);
  else if (run !== '') {
    const day = process.env[DAY_ENV];
    const ranges = day === undefined ? [] : requiredSeeds(day.trim() ? Number(day) : NaN, first, last);
    describeNightly(providers, suite, nightlyFirstSeed(run, first), ranges);
  }
  else describeFixedSeeds(providers, first, last);
}

function describeRecovery(): void {
  it('replays interrupted sequences with undo, fork and steer', async () => {
    const sampled = await checkRecoverySequences(MAX_COMMANDS);
    expect(sampled, 'no interrupted conversation to replay').toBeGreaterThan(0);
  }, SEED_TIMEOUT_MS);
}

function describeFixedSeeds(providers: Providers, first: number, last: number): void {
  if (providers.includes('kimi')) describeRecovery();
  const seeds = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  it.each(seeds)(
    'seed %i',
    async (seed) => {
      const summary = await runSeed(seed, sequenceSetup(MAX_COMMANDS, providers), { endOnFailure: true, includeErrorInReport: true });
      expect(summary.requests).toBeGreaterThan(0);
    },
    SEED_TIMEOUT_MS,
  );
  for (const provider of providers) {
    itReplays(`dependent tool calls and invalid arguments on ${provider}`, {
      config: { provider, images: false, thinking: true, smallWindow: false, toolLoading: false, hooks: false },
      commands: [saveCommand(new ToolResultCommand('read after write', first)), saveCommand(new ToolResultCommand('invalid arguments', first))],
    });
  }
}

function nightlyFirstSeed(run: string, first: number): number {
  const number = Number(run);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${RUN_ENV} must be the positive run number of the nightly job, got ${JSON.stringify(run)}`);
  return number * NIGHTLY_SEEDS_PER_RUN + first * NIGHTLY_SEEDS_PER_FIXED_SEED;
}

function nightlyMinutes(): number {
  const value = process.env[MINUTES_ENV] ?? String(DEFAULT_MINUTES);
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error(`${MINUTES_ENV} must be a positive number of minutes, got ${JSON.stringify(value)}`);
  return minutes;
}

function describeNightly(providers: Providers, suite: string, firstSeed: number, ranges: SeedRange[]): void {
  const minutes = nightlyMinutes();
  const places = { resultsDir: process.env[RESULTS_ENV] || undefined, summaryFile: process.env[SUMMARY_ENV] || undefined };
  it(
    `explore sequences from seed ${String(firstSeed)} for ${String(minutes)} minutes`,
    async ({ task }) => {
      const exploration: Exploration = {
        firstSeed, minutes, testFile: relative(process.cwd(), task.file.filepath), notes: [],
        ...(providers.includes('kimi') ? { recovery: [] } : {}),
      };
      const coverage: SeedCoverage[] = [];
      let outcome: NightlyOutcome = { suite, firstSeed, sequences: 0, minutes, errors: [], notes: exploration.notes, coverage };
      try {
        outcome = { ...outcome, ...(await explore(providers, exploration, ranges, coverage)) };
        if (exploration.recovery && !outcome.failure && !outcome.errors.length) {
          const report = await reportRecoveryPoints(exploration.recovery, exploration.testFile, places.resultsDir);
          exploration.notes.push(...report.notes);
          outcome = { ...outcome, recoveryFailures: report.errors };
        }
      } catch (error) {
        outcome = { ...outcome, errors: [error instanceof Error ? (error.stack ?? error.message) : String(error)] };
        throw error;
      } finally {
        writeNightlyOutcome(outcome, places);
      }
      expect(nightlyProblems(outcome)).toEqual([]);
    },
    minutes * 1.5 * MINUTE_MS + (REPLAYS + 2) * SEED_TIMEOUT_MS,
  );
}

async function explore(providers: Providers, exploration: Exploration, ranges: SeedRange[], coverage: SeedCoverage[]): Promise<Pick<NightlyOutcome, 'sequences' | 'failure' | 'errors'>> {
  const started = Date.now();
  const deadline = started + exploration.minutes * MINUTE_MS;
  const setups = { pr: sequenceSetup(MAX_COMMANDS, providers), nightly: sequenceSetup(MAX_COMMANDS, providers, 'nightly') };
  let first: { at: FoundAt; setup: NightlySetup; found: SeedCheck<SequenceState> } | undefined;
  async function check(seed: number, setup: NightlySetup, points?: RecoveryPoint[]) {
    const found = await checkSeed(
      seed, setup, { endOnFailure: true, plugins: [fc.timeout(SEED_TIMEOUT_MS)] },
      points && points.length < MAX_RECOVERY_POINTS ? (records, reminders) => sampleRecoveryPoints(points, seed, records, reminders) : undefined,
    );
    exploration.notes.push(...found.notes);
    if (found.details.failed && !first) {
      first = { at: { seed, foundAfterSeconds: Math.round((Date.now() - started) / 1000) }, setup, found };
    }
    return !found.details.failed;
  }
  await runRequiredSeeds(ranges, coverage, (seed, ops) => check(seed, setups[ops]));
  // Sample recovery from fresh histories. Fixed PR prefixes would otherwise
  // occupy the same four slots every night.
  let sequences = 0;
  while (!first && Date.now() < deadline) {
    await check(exploration.firstSeed + sequences, setups.nightly, exploration.recovery);
    sequences++;
  }
  if (!first) return { sequences, errors: sequences ? [] : ['Required seeds exhausted the budget for fresh exploration'] };
  const { at, setup, found } = first;
  if (!found.failure) return { sequences, errors: [`seed ${at.seed} failed without a sequence to report: ${String(found.details.errorInstance)}`] };
  return { sequences, failure: await shrinkAndReplay(setup, at, found, found.failure, exploration), errors: [] };
}

async function shrinkAndReplay(setup: NightlySetup, at: FoundAt, found: SeedCheck<SequenceState>, first: FailedSequence<SequenceState>, exploration: Exploration): Promise<NightlyFailure> {
  const { seed } = at;
  if (first.timedOut) return nightlyFailure(at, found.details.counterexamplePath ?? '0', first, 0, undefined, exploration.testFile);
  const shrunk = await checkSeed(seed, setup, { plugins: [fc.interruptAfterTimeLimit((exploration.minutes / 2) * MINUTE_MS), fc.timeout(SEED_TIMEOUT_MS)] });
  exploration.notes.push(...shrunk.notes);
  if (shrunk.failure === undefined) exploration.notes.push(`seed ${String(seed)} did not fail again when it ran a second time to shrink, so the sequence below is the one that failed first`);
  const sequence = shrunk.failure ?? first;
  const path = shrunk.failure === undefined ? (found.details.counterexamplePath ?? '0') : (shrunk.details.counterexamplePath ?? '0');
  const replays = sequence.timedOut ? undefined : await replay(setup, sequence);
  return nightlyFailure(at, path, sequence, shrunk.failure === undefined ? 0 : shrunk.details.numShrinks, replays, exploration.testFile);
}

async function replay(setup: NightlySetup, sequence: FailedSequence<SequenceState>): Promise<Replays> {
  let failed = 0;
  let passed = 0;
  let unfinished = 0;
  for (let index = 0; index < REPLAYS; index += 1) {
    const details = await fc.check(
      fc.asyncProperty(fc.constant(sequence), async ({ config, commands }) => {
        const problems = await replaySequence(setup, config, commands);
        if (problems.length > 0) throw new ReplayFailure(problems.join('\n'));
      }),
      { numRuns: 1, endOnFailure: true, plugins: [fc.timeout(SEED_TIMEOUT_MS)] },
    );
    if (!details.failed) passed += 1;
    else if (details.errorInstance instanceof ReplayFailure) failed += 1;
    else unfinished += 1;
  }
  return { failed, passed, unfinished };
}

function nightlyFailure({ seed, foundAfterSeconds }: FoundAt, path: string, sequence: FailedSequence<SequenceState>, shrinks: number, replays: Replays | undefined, testFile: string): NightlyFailure {
  const saved: SavedSequence = { config: sequence.config, commands: sequence.commands.map(saveCommand) };
  const failure: NightlyFailure = {
    seed,
    foundAfterSeconds,
    path,
    provider: sequence.config.provider,
    status: sequence.timedOut ? 'timedOut' : 'failed',
    problems: sequence.problems,
    steps: sequence.steps,
    shrinks,
    replay: `${REPLAY_ENV}=${Buffer.from(JSON.stringify(saved)).toString('base64url')} pnpm exec vitest run ${testFile}`,
  };
  return replays === undefined ? failure : { ...failure, replays };
}

function describeReplay(encoded: string): void {
  itReplays(`the sequence in ${REPLAY_ENV}`, JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SavedSequence);
}

export function itReplays(what: string, saved: SavedSequence): void {
  it(
    `replays ${what}`,
    async () => {
      const commands = saved.commands.map(loadCommand);
      const problems = await replaySequence(sequenceSetup(MAX_COMMANDS, [saved.config.provider], 'nightly'), saved.config, commands);
      expect(problems, commands.map((command) => command.toString()).join('\n')).toEqual([]);
    },
    SEED_TIMEOUT_MS,
  );
}
