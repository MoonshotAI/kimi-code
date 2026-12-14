import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { failureCard, readResults } from '../../../../../../scripts/e2e-nightly-notify.mjs';
import { nightlyProblems, nightlyResults, nightlySummary, writeNightlyOutcome, type NightlyOutcome } from './nightlyReport';

const RUN = {
  head_branch: 'main',
  head_sha: 'd5263af02c0ffee0123456789abcdef012345678',
  event: 'schedule',
  html_url: 'https://github.com/example/repo/actions/runs/42',
  created_at: '2026-12-04T20:07:29Z',
  run_started_at: '2026-12-04T20:07:31Z',
  repository: { html_url: 'https://github.com/example/repo' },
};

const PASSED: NightlyOutcome = { suite: 'kimi', firstSeed: 4_200_100, sequences: 812, minutes: 20, errors: [], notes: [] };

const FAILED: NightlyOutcome = {
  suite: 'openai and openai_responses',
  firstSeed: 4_205_100,
  sequences: 37,
  minutes: 20,
  errors: [],
  notes: [],
  failure: {
    seed: 4_205_136,
    foundAfterSeconds: 754,
    path: '0:3:1',
    provider: 'openai_responses',
    status: 'failed',
    problems: ['request #5 (turn 2) breaks the prompt cache of request #4: input[3] changed'],
    steps: ['start on openai_responses with image input off', 'prompt: answer', 'restart'],
    shrinks: 12,
    replays: { failed: 3, passed: 0, unfinished: 0 },
    replay: 'RANDOM_SEQUENCES_REPLAY=e30 pnpm exec vitest run packages/agent-core-v2/test/integration/conversation/randomSequences/openai.test.ts',
  },
};

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function resultsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'random-sequences-'));
  dirs.push(dir);
  return dir;
}

describe('nightly results of the random operation sequences', () => {
  it('writes one results file per protocol file that the nightly notification reads', async () => {
    const dir = await resultsDir();
    const source = 'e2e-results-engine-random';
    const artifact = join(dir, source);
    writeNightlyOutcome(PASSED, { resultsDir: artifact });
    writeNightlyOutcome(FAILED, { resultsDir: artifact });

    expect(readResults(dir)).toEqual([{ ...nightlyResults(PASSED), source }, { ...nightlyResults(FAILED), source }]);
  });

  it('lists a failed sequence on the card under the platform and protocol it ran on', () => {
    const card = JSON.stringify(failureCard({ run: RUN, jobs: [], results: [nightlyResults(FAILED, 'linux')] }));

    expect(card).toContain('Linux · 引擎随机序列 · openai_responses');
    expect(card).toContain('[复现 3/3] 种子 4205136，路径 0:3:1：request #5 (turn 2) breaks the prompt cache of request #4');
    expect(card).toContain('每次都复现 1 条');
  });

  it('puts the whole failure and the replay command into the step summary', () => {
    const summary = nightlySummary(FAILED);

    expect(summary).toContain('### 引擎随机序列 · openai and openai_responses：没通过');
    expect(summary).toContain('request #5 (turn 2) breaks the prompt cache of request #4: input[3] changed');
    expect(summary).toContain('开跑 754 秒时找到');
    expect(summary).toContain('2. restart');
    expect(summary).toContain(FAILED.failure!.replay);
    expect(nightlySummary(PASSED)).toContain('### 引擎随机序列 · kimi：通过');
  });

  it('fails the nightly test on an error outside any sequence, as the results file does', () => {
    const errored: NightlyOutcome = { ...PASSED, sequences: 1, errors: ['seed 4200100 failed without a sequence to report: Error: the agent did not start'] };

    expect(nightlyResults(errored).status).toBe('failed');
    expect(nightlyProblems(errored)).toEqual(errored.errors);
    expect(nightlyProblems(PASSED)).toEqual([]);
  });
});
