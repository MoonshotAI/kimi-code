import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import {
  collectReleaseCoverage,
  ensureReleaseTags,
  listReleaseOnlyCommits,
  mergeReleaseTags,
  readTsvLedger,
  releasePrOf,
  releaseRowFromCommit,
  releaseTitleOf,
  runProbe,
  setLedgerProbe,
  setLedgerVerdict,
  writeTsvLedger,
  RELEASE_LEDGER_COLUMNS,
} from '../lib/upstream-ledger-probes.mjs';

/**
 * A release line the main ledger cannot see.
 *
 * `main` is the fork, `upstream/main` is the upstream baseline, and the two
 * release tags sit on a branch that forked from upstream but never merged back:
 * exactly the commit shape `--refresh` reads as nothing.
 */
const fixture = mkdtempSync(join(tmpdir(), 'release-ledger-'));

function git(args: readonly string[]): string {
  const result = Bun.spawnSync(['git', ...args], { cwd: fixture, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

function commit(message: string, files: Readonly<Record<string, string>>): string {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(fixture, path)), { recursive: true });
    writeFileSync(join(fixture, path), contents, 'utf8');
  }
  git(['add', '-A']);
  git(['commit', '-qm', message]);
  return git(['rev-parse', 'HEAD']).trim();
}

let releaseFirst = '';
let releaseSecond = '';
let upstreamSha = '';
let grepProbe: { ok: boolean; detail: string } = { ok: false, detail: '' };
let absentProbe: { ok: boolean; detail: string } = { ok: false, detail: '' };
let testProbe: { ok: boolean; detail: string } = { ok: false, detail: '' };

{
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@example.invalid']);
  git(['config', 'user.name', 't']);
  commit('fork point', { 'README.md': 'fork\n' });
  git(['checkout', '-q', '-b', 'fork-work']);
  commit('fork work', { 'src/fork.ts': 'export const fork = 1;\n' });
  git(['checkout', '-q', 'main']);

  git(['checkout', '-q', '-b', 'upstream-line']);
  commit('upstream work', { 'src/upstream.ts': 'export const upstreamSymbol = 1;\n' });
  upstreamSha = git(['rev-parse', 'HEAD']).trim();
  git(['branch', 'upstream/main', upstreamSha]);

  git(['checkout', '-q', '-b', 'release-line']);
  releaseFirst = commit('fix: release only (#1234)', {
    'src/release-only.ts': 'export const releaseOnlySymbol = 1;\n',
    '.changeset/release.md': 'release\n',
  });
  git(['tag', '@moonshot-ai/kimi-code@9.9.0', releaseFirst]);
  releaseSecond = commit('fix: second release commit', {
    'src/release-only.ts': 'export const releaseOnlySymbol = 1;\nexport const releasedSecond = 2;\n',
    'packages/demo/package.json': JSON.stringify({ name: 'demo', private: true }),
    'packages/demo/test/release.test.ts':
      "import { expect, test } from 'bun:test';\n\ntest('release line passes', () => {\n  expect(1).toBe(1);\n});\n",
  });
  git(['tag', '@moonshot-ai/kimi-code@9.9.1', releaseSecond]);

  // Probe the release line while it is checked out; the fork's main branch does
  // not carry these files, so a probe aimed at HEAD would measure the fork.
  grepProbe = runProbe(fixture, 'grep:releaseOnlySymbol@src/release-only.ts');
  absentProbe = runProbe(fixture, 'absent:releaseOnlySymbol@src/release-only.ts');
  testProbe = runProbe(fixture, 'test:packages/demo/test/release.test.ts#release line passes');
  git(['checkout', '-q', 'main']);
}

const probeOutcomes = { grepProbe, absentProbe, testProbe };

/**
 * A checkout that has the remote's release tags but not the local refs, plus a
 * locally repointed tag, to pin both halves of the fetch policy: fetch only
 * what is missing, never overwrite a tag this fork retargeted.
 */
let fetchOutcome = { missingError: '', restored: [] as string[], repointed: '', mainSha: '' };

{
  const remote = mkdtempSync(join(tmpdir(), 'release-ledger-remote-'));
  git(['clone', '--bare', '-q', fixture, remote]);
  git(['remote', 'add', 'origin', remote]);
  git(['tag', '-d', '@moonshot-ai/kimi-code@9.9.0', '@moonshot-ai/kimi-code@9.9.1']);

  let missingError = '';
  try {
    listReleaseOnlyCommits(fixture, { versions: ['9.9.0', '9.9.1'] });
  } catch (error) {
    missingError = String(error);
  }

  ensureReleaseTags(fixture, { versions: ['9.9.0', '9.9.1'], remote: 'origin' });
  const restored = listReleaseOnlyCommits(fixture, { versions: ['9.9.0', '9.9.1'] })
    .map((entry) => entry.sha)
    .toSorted();

  const mainSha = git(['rev-parse', 'main']).trim();
  git(['tag', '-f', '@moonshot-ai/kimi-code@9.9.0', 'main']);
  ensureReleaseTags(fixture, { versions: ['9.9.0', '9.9.1'], remote: 'origin' });
  const repointed = git(['rev-parse', '@moonshot-ai/kimi-code@9.9.0^{commit}']).trim();
  git(['tag', '-f', '@moonshot-ai/kimi-code@9.9.0', releaseFirst]);

  rmSync(remote, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fetchOutcome = { missingError, restored, repointed, mainSha };
}

const commits = listReleaseOnlyCommits(fixture, { versions: ['9.9.0', '9.9.1'] });
const bySha = (sha: string) => {
  const found = commits.find((entry) => entry.sha === sha);
  if (found === undefined) throw new Error(`fixture commit ${sha} was not enumerated`);
  return found;
};

const mainRow = (sha: string, pr = '-'): Record<string, string> => ({
  pr,
  sha,
  title: 'a main row',
  cluster: 'unassigned',
  verdict: 'pending',
  probe: '-',
  evidence: '-',
  batch_done: 'no',
  approved_by: '-',
  updated: '2026-12-02',
  files: '1',
});

const ledgerRowKeys = (row: Record<string, string> | undefined): string[] =>
  Object.keys(row ?? {});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('release-line enumeration', () => {
  test('a tag commit outside upstream/main is enumerated with every tag that reaches it', () => {
    expect(commits.map((entry) => entry.sha).toSorted()).toEqual(
      [releaseFirst, releaseSecond].toSorted(),
    );
    expect(bySha(releaseFirst).tags).toEqual(['9.9.0', '9.9.1']);
    expect(bySha(releaseSecond).tags).toEqual(['9.9.1']);
  });

  test('a commit upstream already carries is not release-only', () => {
    expect(commits.map((entry) => entry.sha)).not.toContain(upstreamSha);
  });

  test('the PR is only the parenthesised squash-merge suffix', () => {
    expect(releasePrOf('fix: release only (#1234)')).toBe('1234');
    expect(releasePrOf('chore: notes for #5515 and clarify #5516')).toBe('-');
    expect(releasePrOf('no suffix')).toBe('-');
    expect(releaseTitleOf('fix: release only (#1234)')).toBe('fix: release only');
  });

  test('a new row is pending, carries no probe, and names the tags', () => {
    const row = releaseRowFromCommit(bySha(releaseFirst), 2, '2026-12-02');

    expect(Object.keys(row)).toEqual(RELEASE_LEDGER_COLUMNS);
    expect(row.verdict).toBe('pending');
    expect(row.probe).toBe('-');
    expect(row.tags).toBe('9.9.0,9.9.1');
    expect(row.evidence).toContain('not yet audited');
    expect(row.files).toBe('2');
  });

  test('a tag list only grows and keeps release order', () => {
    expect(mergeReleaseTags('2.6.0,2.8.1', ['2.7.0', '2.6.0'])).toBe('2.6.0,2.7.0,2.8.1');
    expect(mergeReleaseTags('', ['9.9.1', '9.9.0'])).toBe('9.9.0,9.9.1');
  });
});

describe('release-tag fetch', () => {
  test('a checkout without the release tags fails enumeration before the fetch', () => {
    expect(fetchOutcome.missingError).toContain('git log @moonshot-ai/kimi-code@9.9.0');
  });

  test('a checkout without the release tags fetches them and enumerates the same commits', () => {
    expect(fetchOutcome.restored).toEqual([releaseFirst, releaseSecond].toSorted());
  });

  test('an existing locally repointed tag is not overwritten', () => {
    expect(fetchOutcome.repointed).toBe(fetchOutcome.mainSha);
  });
});

describe('the missing-row gate', () => {
  test('every release-only commit without a row anywhere is reported', () => {
    const coverage = collectReleaseCoverage(commits, [], []);

    expect(coverage.missing.map((entry) => entry.sha).toSorted()).toEqual(
      [releaseFirst, releaseSecond].toSorted(),
    );
    expect(coverage.owned).toEqual([]);
    expect(coverage.tracked).toEqual([]);
  });

  test('a main-ledger row by sha owns the commit', () => {
    const coverage = collectReleaseCoverage(commits, [mainRow(releaseFirst)], []);

    expect(coverage.tracked.map((entry) => [entry.commit.sha, entry.via])).toEqual([
      [releaseFirst, 'sha'],
    ]);
    expect(coverage.missing.map((entry) => entry.sha)).toEqual([releaseSecond]);
  });

  test('a main-ledger row by PR number owns the commit too', () => {
    const coverage = collectReleaseCoverage(commits, [mainRow('other-sha', '1234')], []);

    expect(coverage.tracked.map((entry) => [entry.commit.sha, entry.via])).toEqual([
      [releaseFirst, 'pr'],
    ]);
    expect(coverage.missing.map((entry) => entry.sha)).toEqual([releaseSecond]);
  });

  test('a release row owns its commit and absorbs nothing while the commit is release-only', () => {
    const rows = commits.map((entry) => releaseRowFromCommit(entry, 1, '2026-12-02'));
    const coverage = collectReleaseCoverage(commits, [], rows);

    expect(coverage.owned).toHaveLength(2);
    expect(coverage.missing).toEqual([]);
    expect(coverage.absorbed).toEqual([]);
  });

  test('a row whose commit is no longer release-only is absorbed, not silently dropped', () => {
    const rows = [releaseRowFromCommit(bySha(releaseFirst), 1, '2026-12-02')];
    const coverage = collectReleaseCoverage([bySha(releaseSecond)], [], rows);

    expect(coverage.missing.map((entry) => entry.sha)).toEqual([releaseSecond]);
    expect(coverage.absorbed.map((row) => row.sha)).toEqual([releaseFirst]);
  });
});

describe('a release row probe', () => {
  test('a release-only file answers a grep probe', () => {
    expect(probeOutcomes?.grepProbe.ok).toBe(true);
    expect(probeOutcomes?.grepProbe.detail).toContain('releaseOnlySymbol');
  });

  test('an absent probe fails while the pattern is there, so the probe is a real check', () => {
    expect(probeOutcomes?.absentProbe.ok).toBe(false);
  });

  test('a release-only test file runs under the shared probe runner', () => {
    expect(probeOutcomes?.testProbe.ok).toBe(true);
    expect(probeOutcomes?.testProbe.detail).toContain('pass');
  });
});

describe('the release ledger file', () => {
  const path = join(fixture, 'release-ledger.tsv');

  test('a row round-trips through the twelve documented columns', () => {
    const rows = commits.map((entry) => releaseRowFromCommit(entry, 1, '2026-12-02'));
    writeTsvLedger(path, rows, RELEASE_LEDGER_COLUMNS);

    const loaded = readTsvLedger(path, RELEASE_LEDGER_COLUMNS);

    expect(loaded).toEqual(rows);
  });

  test('a header with the wrong columns is an error, not an empty ledger', () => {
    writeTsvLedger(path, [], ['pr', 'sha']);
    expect(() => readTsvLedger(path, RELEASE_LEDGER_COLUMNS)).toThrow(
      'header does not match the 12 documented columns',
    );
  });

  test('a row with the wrong field count is an error', () => {
    writeFileSync(path, `${RELEASE_LEDGER_COLUMNS.join('\t')}\n1\t2\n`, 'utf8');

    expect(() => readTsvLedger(path, RELEASE_LEDGER_COLUMNS)).toThrow('has 2 fields, expected 12');
  });
});

describe('a release row verdict and probe', () => {
  const registry = () => [releaseRowFromCommit(bySha(releaseFirst), 1, '2026-12-02')];

  test('a probe is attached to the named row and no other row is touched', () => {
    const target = releaseRowFromCommit(bySha(releaseFirst), 1, '2026-12-02');
    const other = releaseRowFromCommit(bySha(releaseSecond), 1, '2026-12-02');
    const rows = [target, other];

    const row = setLedgerProbe(
      rows,
      releaseFirst.slice(0, 10),
      'grep:releaseOnlySymbol@src/release-only.ts',
      '2026-12-03',
    );

    expect(row).toBe(target);
    expect(target.probe).toBe('grep:releaseOnlySymbol@src/release-only.ts');
    expect(target.updated).toBe('2026-12-03');
    expect(other.probe).toBe('-');
    expect(other.updated).toBe('2026-12-02');
  });

  test('a probe the runner could not execute is rejected at write time', () => {
    const rows = registry();

    expect(() => setLedgerProbe(rows, releaseFirst, 'test:only-a-path', '2026-12-03')).toThrow(
      'test: probe needs <path>#<name>',
    );
    expect(() =>
      setLedgerProbe(rows, releaseFirst, 'test:a.ts#x; test:b.ts#y', '2026-12-03'),
    ).toThrow('one probe per row');
  });

  test('a row cannot be closed without a probe, and partial needs an approver', () => {
    const rows = registry();
    expect(() =>
      setLedgerVerdict(rows, releaseFirst, 'ported', { evidence: 'the port' }, '2026-12-03'),
    ).toThrow('refusing to close a row that has no probe');

    setLedgerProbe(rows, releaseFirst, 'grep:releaseOnlySymbol@src/release-only.ts', '2026-12-03');
    expect(() =>
      setLedgerVerdict(rows, releaseFirst, 'partial', { evidence: 'one half' }, '2026-12-03'),
    ).toThrow('partial requires --approved-by');
  });

  test('a closed verdict needs the file-completeness answer and refuses an incomplete port', () => {
    const rows = registry();
    setLedgerProbe(rows, releaseFirst, 'grep:releaseOnlySymbol@src/release-only.ts', '2026-12-03');

    expect(() =>
      setLedgerVerdict(rows, releaseFirst, 'ported', { evidence: 'the port' }, '2026-12-03'),
    ).toThrow('ported requires the file-completeness result');

    expect(() =>
      setLedgerVerdict(
        rows,
        releaseFirst,
        'equivalent',
        {
          evidence: 'the port',
          completeness: {
            ok: false,
            detail: '1 of 2 files were never carried by this fork',
            never: [{ status: 'A', path: 'tests/e2e/x.spec.ts' }],
          },
        },
        '2026-12-03',
      ),
    ).toThrow('tests/e2e/x.spec.ts');

    setLedgerVerdict(
      rows,
      releaseFirst,
      'ported',
      {
        evidence: 'the port',
        completeness: { ok: true, detail: '2 files, none never carried' },
      },
      '2026-12-03',
    );
    expect(rows[0]).toMatchObject({ verdict: 'ported' });
  });

  test('a verdict keeps its evidence, its approver and the tags column', () => {
    const rows = registry();
    setLedgerProbe(rows, releaseFirst, 'grep:releaseOnlySymbol@src/release-only.ts', '2026-12-03');
    setLedgerVerdict(
      rows,
      releaseFirst,
      'partial',
      {
        evidence: 'the tests/e2e half is not carried',
        approvedBy: 'M110 file-level audit',
      },
      '2026-12-03',
    );

    expect(rows[0]).toMatchObject({
      verdict: 'partial',
      evidence: 'the tests/e2e half is not carried',
      approved_by: 'M110 file-level audit',
      updated: '2026-12-03',
      tags: '9.9.0,9.9.1',
    });
    expect(Object.keys(rows[0])).toEqual(RELEASE_LEDGER_COLUMNS);
  });
});

describe('the release-ledger commands', () => {
  const cliRoot = mkdtempSync(join(tmpdir(), 'release-ledger-cli-'));
  const cliPath = join(cliRoot, 'scripts', 'upstream-ledger.mjs');
  const ledgerPath = join(cliRoot, '.upstream', 'release-ledger.tsv');
  const repoRoot = join(import.meta.dirname, '..', '..');
  const runCli = (...args: string[]) =>
    Bun.spawnSync(['bun', cliPath, ...args], { cwd: cliRoot });
  const seed = (row = releaseRowFromCommit(bySha(releaseFirst), 1, '2026-12-02')) => {
    mkdirSync(join(cliRoot, '.upstream'), { recursive: true });
    writeTsvLedger(ledgerPath, [row], RELEASE_LEDGER_COLUMNS);
  };
  const load = () => readTsvLedger(ledgerPath, RELEASE_LEDGER_COLUMNS);

  mkdirSync(join(cliRoot, 'scripts', 'lib'), { recursive: true });
  cpSync(join(repoRoot, 'scripts', 'upstream-ledger.mjs'), cliPath);
  cpSync(
    join(repoRoot, 'scripts', 'lib', 'upstream-ledger-probes.mjs'),
    join(cliRoot, 'scripts', 'lib', 'upstream-ledger-probes.mjs'),
  );

  afterAll(() => {
    rmSync(cliRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test('--release-probe writes the probe into the release ledger', () => {
    seed();
    const result = runCli(
      '--release-probe',
      releaseFirst,
      'grep:releaseOnlySymbol@src/release-only.ts',
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain('release-probe');
    expect(load()[0]?.probe).toBe('grep:releaseOnlySymbol@src/release-only.ts');
  });

  test('--release-set closes a partial row with its evidence and keeps twelve columns', () => {
    seed();
    runCli('--release-probe', releaseFirst, 'grep:releaseOnlySymbol@src/release-only.ts');
    const result = runCli(
      '--release-set',
      releaseFirst,
      'partial',
      '--evidence',
      'the tests/e2e half is not carried',
      '--approved-by',
      'fixture audit',
    );

    expect(result.exitCode).toBe(0);
    const [row] = load();
    expect(row).toMatchObject({
      verdict: 'partial',
      evidence: 'the tests/e2e half is not carried',
      approved_by: 'fixture audit',
    });
    expect(ledgerRowKeys(row)).toEqual(RELEASE_LEDGER_COLUMNS);
  });

  test('--release-set refuses to close a row as ported when file completeness cannot be answered', () => {
    seed();
    runCli('--release-probe', releaseFirst, 'grep:releaseOnlySymbol@src/release-only.ts');
    const result = runCli(
      '--release-set',
      releaseFirst,
      'ported',
      '--evidence',
      'ported in the fixture',
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('no merge base with upstream/main');
    expect(load()[0]).toMatchObject({ verdict: 'pending' });
  });

  test('--release-set refuses a release row that has no probe yet', () => {
    seed();
    const result = runCli('--release-set', releaseFirst, 'ported', '--evidence', 'no probe');

    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('refusing to close a row that has no probe');
    expect(load()[0]?.verdict).toBe('pending');
  });

  test('--release-set reports the same validation as --set for an unknown row', () => {
    seed();
    const result = runCli('--release-set', 'ffffffffffff', 'ported', '--evidence', 'nothing');

    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain('no ledger row matches');
  });
});
