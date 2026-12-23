import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SeedCoverage } from './nightlySeeds';

export const REPLAYS = 3;

const PROJECT = '引擎随机序列';

export interface Replays {
  readonly failed: number;
  readonly passed: number;
  readonly unfinished: number;
}

export interface NightlyFailure {
  readonly seed: number;
  readonly foundAfterSeconds: number;
  readonly path: string;
  readonly provider: string;
  readonly status: 'failed' | 'timedOut';
  readonly problems: readonly string[];
  readonly steps: readonly string[];
  readonly shrinks: number;
  readonly replays?: Replays;
  readonly replay: string;
}

export interface NightlyOutcome {
  readonly suite: string;
  readonly firstSeed: number;
  readonly sequences: number;
  readonly minutes: number;
  readonly failure?: NightlyFailure;
  readonly errors: readonly string[];
  readonly notes: readonly string[];
  readonly coverage?: readonly SeedCoverage[];
  readonly recoveryFailures?: readonly string[];
}

interface ResultsFailure {
  readonly project: string;
  readonly title: string;
  readonly status: NightlyFailure['status'];
  readonly note: string;
  readonly rerun?: Replays;
}

export interface NightlyResults {
  readonly platform: NodeJS.Platform;
  readonly shard: null;
  readonly status: 'passed' | 'failed';
  readonly errors: readonly string[];
  readonly failures: readonly ResultsFailure[];
  readonly rerun: { readonly repeats: number; readonly most: number };
}

export interface NightlyPlaces {
  readonly resultsDir?: string;
  readonly summaryFile?: string;
}

export function nightlyResults(outcome: NightlyOutcome, platform: NodeJS.Platform = process.platform): NightlyResults {
  const failures = outcome.failure === undefined ? [] : [resultsFailure(outcome.failure)];
  for (const title of outcome.recoveryFailures ?? []) {
    failures.push({ project: `${PROJECT} · kimi`, title, status: 'failed', note: '单种子复跑命令见作业摘要' });
  }
  return {
    platform,
    shard: null,
    status: failures.length === 0 && outcome.errors.length === 0 ? 'passed' : 'failed',
    errors: outcome.errors,
    failures,
    rerun: { repeats: REPLAYS, most: 1 },
  };
}

export function nightlyProblems(outcome: NightlyOutcome): readonly string[] {
  const failure = outcome.failure === undefined ? [] : [...outcome.failure.problems, 'after:', ...outcome.failure.steps, 'replay:', outcome.failure.replay];
  return [...failure, ...outcome.errors, ...(outcome.recoveryFailures ?? [])];
}

function resultsFailure(failure: NightlyFailure): ResultsFailure {
  const failed: ResultsFailure = {
    project: `${PROJECT} · ${failure.provider}`,
    title: `种子 ${String(failure.seed)}，路径 ${failure.path}`,
    status: failure.status,
    note: `${failure.problems.join('；')}｜缩好的序列：${failure.steps.join(' → ')}`,
  };
  return failure.replays === undefined ? failed : { ...failed, rerun: failure.replays };
}

function replayVerdict(replays: Replays): string {
  const done = replays.failed + replays.passed;
  if (done === 0) return '复跑没跑完';
  const verdict = replays.passed === 0 ? '每次都复现' : replays.failed === 0 ? '复跑都通过' : '时有时无';
  return `复现 ${String(replays.failed)}/${String(done)}，${verdict}`;
}

function failureLines(failure: NightlyFailure): string[] {
  const what = failure.status === 'timedOut' ? '超时' : '失败';
  const shrunk = failure.shrinks > 0 ? `，收缩 ${String(failure.shrinks)} 次` : '，没有收缩';
  const replayed = failure.replays === undefined ? '没有重放。' : `在同一提交上重放 ${String(REPLAYS)} 次：${replayVerdict(failure.replays)}。`;
  return [
    `种子 ${String(failure.seed)} ${what}（路径 \`${failure.path}\`，开跑 ${String(failure.foundAfterSeconds)} 秒时找到）${shrunk}，剩 ${String(Math.max(0, failure.steps.length - 1))} 步操作；${replayed}`,
    '',
    '检查报的问题：',
    '',
    '```text',
    ...failure.problems,
    '```',
    '',
    '缩好的序列：',
    '',
    '```text',
    ...failure.steps.map((step, index) => `${String(index)}. ${step}`),
    '```',
    '',
    '在本地重放：',
    '',
    '```bash',
    failure.replay,
    '```',
  ];
}

export function nightlySummary(outcome: NightlyOutcome): string {
  const passed = nightlyProblems(outcome).length === 0;
  const lines = [`### ${PROJECT} · ${outcome.suite}：${passed ? '通过' : '没通过'}`, '', `从种子 ${String(outcome.firstSeed)} 起跑了 ${String(outcome.sequences)} 条序列，预算 ${String(outcome.minutes)} 分钟。`];
  for (const row of outcome.coverage ?? []) {
    const failed = row.failed.length ? `，失败种子 ${row.failed.join(', ')}` : '';
    lines.push(`- ${row.ops} 种子 ${row.first}–${row.last} 完成 ${row.completed}/${row.last - row.first + 1}${failed}`);
  }
  if (outcome.failure !== undefined) lines.push('', ...failureLines(outcome.failure));
  if (outcome.errors.length > 0) lines.push('', '不属于任何序列的错误：', '', '```text', ...outcome.errors, '```');
  if (outcome.notes.length > 0) lines.push('', ...outcome.notes.map((note) => `- ${note}`));
  return `${lines.join('\n')}\n\n`;
}

export function writeNightlyOutcome(outcome: NightlyOutcome, places: NightlyPlaces): void {
  if (places.resultsDir !== undefined) {
    mkdirSync(places.resultsDir, { recursive: true });
    const name = outcome.suite.replaceAll(/[^\w]+/g, '-');
    writeFileSync(join(places.resultsDir, `${name}.json`), `${JSON.stringify(nightlyResults(outcome), null, 2)}\n`);
    if (outcome.coverage?.length) {
      writeFileSync(join(places.resultsDir, `${name}-seeds.jsonl`), outcome.coverage.map(row => JSON.stringify(row) + '\n').join(''));
    }
  }
  if (places.summaryFile !== undefined) appendFileSync(places.summaryFile, nightlySummary(outcome));
}
