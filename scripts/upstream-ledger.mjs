#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  applyProbeOutcome,
  collectReleaseCoverage,
  ensureReleaseTags,
  isExecutableProbe,
  LEDGER_VERDICTS,
  listCommitFiles,
  listReleaseOnlyCommits,
  loadForkState,
  mergeReleaseTags,
  readTsvLedger,
  releasePrOf,
  releaseRowFromCommit,
  runFileCompletenessProbe,
  runProbe,
  setLedgerProbe,
  setLedgerVerdict,
  writeTsvLedger,
  RELEASE_LEDGER_COLUMNS,
  RELEASE_VERSIONS,
} from './lib/upstream-ledger-probes.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const LEDGER = join(ROOT, '.upstream', 'ledger.tsv');
const RELEASE_LEDGER = join(ROOT, '.upstream', 'release-ledger.tsv');
const COLUMNS = [
  'pr',
  'sha',
  'title',
  'cluster',
  'verdict',
  'probe',
  'evidence',
  'batch_done',
  'approved_by',
  'updated',
  'files',
];
const BATCHES = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12'];

function fail(message) {
  process.stderr.write(`upstream-ledger: ${message}\n`);
  process.exit(1);
}

function git(args) {
  const result = Bun.spawnSync(['git', ...args], { cwd: ROOT });
  if (result.exitCode !== 0) {
    fail(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function emptyLedger() {
  return [];
}

function loadLedger() {
  if (!existsSync(LEDGER)) return emptyLedger();
  const text = readFileSync(LEDGER, 'utf8');
  const lines = text.split('\n').filter((line) => line.length > 0);
  if (lines.length === 0) return emptyLedger();
  const header = lines[0].split('\t');
  if (header.join('\t') !== COLUMNS.join('\t')) {
    fail(`ledger header does not match the ${COLUMNS.length} documented columns`);
  }
  return lines.slice(1).map((line, index) => {
    const fields = line.split('\t');
    if (fields.length !== COLUMNS.length) {
      fail(`ledger line ${index + 2} has ${fields.length} fields, expected ${COLUMNS.length}`);
    }
    const row = {};
    COLUMNS.forEach((column, position) => {
      row[column] = fields[position];
    });
    return row;
  });
}

function saveLedger(rows) {
  const lines = [COLUMNS.join('\t')];
  for (const row of rows) {
    const fields = COLUMNS.map((column) => {
      const value = String(row[column] ?? '');
      if (value.includes('\t') || value.includes('\n')) {
        fail(`field ${column} of ${row.sha} contains a tab or newline`);
      }
      return value;
    });
    lines.push(fields.join('\t'));
  }
  writeFileSync(LEDGER, `${lines.join('\n')}\n`, 'utf8');
}

function loadReleaseLedger() {
  try {
    return readTsvLedger(RELEASE_LEDGER, RELEASE_LEDGER_COLUMNS);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function saveReleaseLedger(rows) {
  try {
    writeTsvLedger(RELEASE_LEDGER, rows, RELEASE_LEDGER_COLUMNS);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function releaseCommits() {
  try {
    return listReleaseOnlyCommits(ROOT);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function clusterIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    if (!index.has(row.sha)) index.set(row.sha, row.cluster);
  }
  return index;
}

function clusterOf(sha, hints) {
  return hints.get(sha) ?? 'unassigned';
}

function refresh() {
  git(['fetch', '--quiet', 'upstream']);
  const commitLines = git([
    'log',
    '--no-merges',
    '--reverse',
    '--format=%H%x1f%s',
    'upstream/main',
    '^main',
  ])
    .split('\n')
    .filter((line) => line.length > 0);
  const existing = loadLedger();
  const hints = clusterIndex(existing);
  const kept = new Map(existing.map((row) => [row.sha, row]));
  const added = [];
  for (const line of commitLines) {
    const [sha, subject] = line.split('\x1f');
    if (kept.has(sha)) continue;
    const match = /#(\d+)\)?\s*$/.exec(subject);
    const files = git([
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      '-m',
      '--first-parent',
      sha,
    ])
      .split('\n')
      .filter((path) => path.length > 0).length;
    added.push({
      pr: match ? match[1] : '-',
      sha,
      title: subject.replace(/\s*\(#\d+\)$/, '').slice(0, 80),
      cluster: clusterOf(sha, hints),
      verdict: 'pending',
      probe: '-',
      evidence: '-',
      batch_done: 'no',
      approved_by: '-',
      updated: today(),
      files: String(files),
    });
  }
  const rows = [...existing, ...added].sort((a, b) => a.sha.localeCompare(b.sha));
  saveLedger(rows);
  process.stdout.write(
    `refresh: ${commitLines.length} open upstream commits, ${added.length} new rows\n`,
  );
}

/**
 * Add a row for every release-only commit that no ledger owns.
 *
 * The main ledger reads `upstream/main ^main` and is structurally blind to the
 * release branch, so a commit that only ever existed on a
 * `@moonshot-ai/kimi-code@<version>` tag would never be enumerated. This reads
 * the tags instead, keeps every existing row, refreshes its tag list, and adds
 * a pending row for each commit neither ledger owns.
 *
 * Rows whose commit is no longer release-only are reported, never deleted: a
 * row carries a reviewed verdict and its evidence, and upstream merging the
 * commit does not make that review wrong.
 */
function releaseRefresh() {
  // Fetch the moving baseline, then only the release tags this checkout lacks.
  // A bulk `--tags` fetch aborts when this fork has repointed a tag locally.
  git(['fetch', '--quiet', 'upstream', 'main']);
  try {
    ensureReleaseTags(ROOT);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const commits = releaseCommits();
  const main = loadLedger();
  const release = loadReleaseLedger();
  const coverage = collectReleaseCoverage(commits, main, release);
  const kept = new Map(release.map((row) => [row.sha, row]));
  let retagged = 0;
  for (const { commit } of coverage.owned) {
    const row = kept.get(commit.sha);
    const merged = mergeReleaseTags(row.tags, commit.tags);
    if (merged === row.tags) continue;
    row.tags = merged;
    row.updated = today();
    retagged += 1;
  }
  const added = [];
  for (const commit of coverage.missing) {
    kept.set(commit.sha, releaseRowFromCommit(commit, listCommitFiles(ROOT, commit.sha).length, today()));
    added.push(commit.sha);
  }
  const rows = [...kept.values()].toSorted((left, right) => left.sha.localeCompare(right.sha));
  saveReleaseLedger(rows);
  process.stdout.write(
    `release-refresh: ${String(commits.length)} release-only commits over ${String(RELEASE_VERSIONS.length)} tags, ${String(coverage.tracked.length)} tracked by the main ledger, ${String(rows.length)} rows (${String(added.length)} added, ${String(retagged)} tag lists updated)\n`,
  );
  if (coverage.absorbed.length > 0) {
    process.stdout.write(
      `release-refresh: ${String(coverage.absorbed.length)} rows are no longer release-only and were kept: ${coverage.absorbed.map((row) => row.sha.slice(0, 10)).join(' ')}\n`,
    );
  }
  const mainShas = new Set(main.map((row) => row.sha));
  const duplicated = rows.filter((row) => mainShas.has(row.sha));
  if (duplicated.length > 0) {
    process.stdout.write(
      `release-refresh: ${String(duplicated.length)} release rows duplicate a main-ledger sha: ${duplicated.map((row) => row.sha.slice(0, 10)).join(' ')}\n`,
    );
  }
}

/**
 * The release line's gate: every release-only commit has an owner, every probe
 * runs, and every `ported` row carries every file its commit touched.
 *
 * The missing-row check is the reason this ledger exists. A release tag commit
 * with no row in either ledger is a capability nobody tracks, so it fails the
 * run by name instead of disappearing into a count. A commit owned by the main
 * ledger also has its live probe run here, which keeps the three known-present
 * release commits (#4875, #4905, #4922) on their probes rather than on a
 * duplicated row.
 */
function releaseVerify(rows) {
  const commits = releaseCommits();
  const main = loadLedger();
  const coverage = collectReleaseCoverage(commits, main, rows);

  const fork = loadForkState(ROOT);
  if (fork === null) {
    process.stdout.write(
      'FAIL completeness no merge base with upstream/main; run `git fetch upstream main`\n',
    );
    process.stdout.write('release-verify: not run; no merge base means no file evidence\n');
    process.exit(1);
  }

  const failures = [];
  let passes = 0;
  let historical = 0;
  let skipped = 0;
  let probeFailures = 0;
  const completeness = new Map();
  const completenessOf = (sha) => {
    if (!completeness.has(sha)) {
      try {
        completeness.set(sha, runFileCompletenessProbe(ROOT, sha, fork));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        completeness.set(sha, { ok: false, detail, never: [], total: 0 });
      }
    }
    return completeness.get(sha);
  };

  for (const commit of coverage.missing) {
    const label = `#${releasePrOf(commit.subject)} ${commit.sha.slice(0, 10)}`;
    const detail = `release-only commit reachable from ${commit.tags.join(',')} has no row in .upstream/ledger.tsv or .upstream/release-ledger.tsv`;
    failures.push({ label, detail });
    process.stdout.write(`MISSING ${label} ${commit.subject}\n`);
  }

  for (const { row } of coverage.owned) {
    if (!isExecutableProbe(row.probe)) continue;
    const isHistorical = row.probe.startsWith('historical:');
    if (isHistorical) historical += 1;
    let outcome;
    try {
      outcome = runProbe(ROOT, row.probe);
    } catch (error) {
      outcome = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    const label = `#${row.pr} ${row.sha.slice(0, 10)}${isHistorical ? ' [historical]' : ''}`;
    if (outcome.skipped) {
      skipped += 1;
      process.stdout.write(`SKIP ${label} ${outcome.detail}\n`);
      continue;
    }
    if (!outcome.ok) {
      probeFailures += 1;
      failures.push({ label, detail: outcome.detail });
      process.stdout.write(`FAIL ${label} ${outcome.detail}\n`);
      continue;
    }
    passes += 1;
    const held = row.verdict !== 'pending' && row.verdict !== 'in_progress';
    if (held) {
      process.stdout.write(`PASS ${label} ${outcome.detail} (verdict held: ${row.verdict})\n`);
      continue;
    }
    const complete = completenessOf(row.sha);
    if (!complete.ok) {
      process.stdout.write(`PASS ${label} ${outcome.detail} (verdict held: ${complete.detail})\n`);
      continue;
    }
    const promoted = applyProbeOutcome(row, complete, outcome.detail, today());
    process.stdout.write(
      `PASS ${label} ${outcome.detail}${promoted ? ` (closed as ${row.verdict})` : ''}\n`,
    );
  }

  const closedRows = rows.filter(
    (row) => row.verdict === 'ported' || row.verdict === 'equivalent',
  );
  let completeRows = 0;
  for (const row of closedRows) {
    const result = completenessOf(row.sha);
    if (result.ok) {
      completeRows += 1;
      continue;
    }
    const label = `#${row.pr} ${row.sha.slice(0, 10)}`;
    failures.push({ label, detail: result.detail });
    process.stdout.write(`FAIL ${label} completeness: ${result.detail}\n`);
  }
  process.stdout.write(
    `completeness: ${String(closedRows.length)} closed rows, ${String(completeRows)} carry every file of their commit\n`,
  );

  for (const { commit, row, via } of coverage.tracked) {
    if (!isExecutableProbe(row.probe)) continue;
    let outcome;
    try {
      outcome = runProbe(ROOT, row.probe);
    } catch (error) {
      outcome = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    const label = `TRACKED #${row.pr} ${commit.sha.slice(0, 10)} main-row-by-${via} ${row.verdict}`;
    if (outcome.skipped) {
      skipped += 1;
      process.stdout.write(`SKIP ${label} ${outcome.detail}\n`);
      continue;
    }
    if (!outcome.ok) {
      probeFailures += 1;
      failures.push({ label, detail: outcome.detail });
      process.stdout.write(`FAIL ${label} ${outcome.detail}\n`);
      continue;
    }
    passes += 1;
    process.stdout.write(`PASS ${label} ${outcome.detail}\n`);
  }

  saveReleaseLedger(rows);
  process.stdout.write(
    `release-ledger: ${String(commits.length)} release-only commits over ${String(RELEASE_VERSIONS.length)} tags, ${String(rows.length)} rows, ${String(coverage.tracked.length)} tracked by the main ledger\n`,
  );
  process.stdout.write(
    `release-verify: ${String(passes)} probes pass (${String(historical)} of them historical), ${String(skipped)} skipped, ${String(probeFailures)} probe fail, ${String(failures.length - probeFailures)} completeness/missing-row fail\n`,
  );
  if (failures.length > 0) process.exit(1);
}

/**
 * Run every executable probe, then hold every closed verdict to the files its
 * PR touched.
 *
 * A probe answers one question about one symbol. It cannot tell "the PR landed"
 * from "this symbol existed before the PR", which is how a single-symbol probe
 * closed rows whose PRs were never ported. So a `ported` or `equivalent` row
 * now also has to account for every file of its PR: one this fork never carried
 * at all fails the run.
 *
 * A malformed probe fails its own row and the run continues. It used to abort
 * the whole verification, which meant one bad probe left every later row
 * unchecked and the ledger unsaved — the gate looked like it had run.
 */
function verify(rows, onlyBatch) {
  const inScope = (row) => onlyBatch === undefined || row.cluster === onlyBatch;
  const probeRows = rows.filter((row) => inScope(row) && isExecutableProbe(row.probe));
  const closedRows = rows.filter(
    (row) => inScope(row) && (row.verdict === 'ported' || row.verdict === 'equivalent'),
  );

  // An unanswerable gate must not run. Without a merge base there is no file
  // evidence, so no probe may close an open row and nothing is saved; a save
  // here would persist promotions the run could not justify.
  const fork = loadForkState(ROOT);
  if (fork === null) {
    process.stdout.write(
      'FAIL completeness no merge base with upstream/main; run `git fetch upstream main`\n',
    );
    process.stdout.write('verify: not run; no merge base means no file evidence\n');
    process.exit(1);
  }

  const failures = [];
  let probeFailures = 0;
  let historical = 0;
  let skipped = 0;
  let passes = 0;
  const completeness = new Map();
  const completenessOf = (row) => {
    if (!completeness.has(row.sha)) {
      try {
        completeness.set(row.sha, runFileCompletenessProbe(ROOT, row.sha, fork));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        completeness.set(row.sha, { ok: false, detail, never: [], total: 0 });
      }
    }
    return completeness.get(row.sha);
  };

  for (const row of probeRows) {
    const isHistorical = row.probe.startsWith('historical:');
    if (isHistorical) historical += 1;
    let outcome;
    try {
      outcome = runProbe(ROOT, row.probe);
    } catch (error) {
      outcome = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    const label = `#${row.pr} ${row.cluster}${isHistorical ? ' [historical]' : ''}`;
    // Only an open row can be closed by a probe. `partial`, `blocked` and
    // `not-applicable` already carry a reviewed verdict with evidence, so a
    // passing probe is printed but never written over them.
    const held = row.verdict !== 'pending' && row.verdict !== 'in_progress';
    if (outcome.skipped) {
      // A runner mismatch is not a verdict on the port: Vitest-only suites and
      // bunfig-excluded files are printed and counted apart from pass/fail.
      skipped += 1;
      process.stdout.write(`SKIP ${label} ${outcome.detail}\n`);
      continue;
    }
    if (!outcome.ok) {
      probeFailures += 1;
      failures.push({ label, detail: outcome.detail });
      process.stdout.write(`FAIL ${label} ${outcome.detail}\n`);
      continue;
    }
    passes += 1;
    if (held) {
      process.stdout.write(`PASS ${label} ${outcome.detail} (verdict held: ${row.verdict})\n`);
      continue;
    }
    const complete = completenessOf(row);
    if (complete !== null && !complete.ok) {
      // The probe passing is not enough to close a row whose PR is not in the
      // tree, so the verdict stays where it is and the gap is named.
      process.stdout.write(
        `PASS ${label} ${outcome.detail} (verdict held: ${complete.detail})\n`,
      );
      continue;
    }
    const promoted = applyProbeOutcome(
      row,
      complete ?? { ok: true },
      outcome.detail,
      today(),
    );
    process.stdout.write(
      `PASS ${label} ${outcome.detail}${promoted ? ` (closed as ${row.verdict})` : ''}\n`,
    );
  }

  let complete = 0;
  for (const row of closedRows) {
    const result = completenessOf(row);
    if (result.ok) {
      complete += 1;
      continue;
    }
    const label = `#${row.pr} ${row.cluster}`;
    failures.push({ label, detail: result.detail });
    process.stdout.write(`FAIL ${label} completeness: ${result.detail}\n`);
  }
  process.stdout.write(
    `completeness: ${String(closedRows.length)} closed rows, ${String(complete)} carry every file of their PR\n`,
  );

  saveLedger(rows);
  process.stdout.write(
    `verify: ${String(passes)} probes pass (${String(historical)} of them historical), ${String(skipped)} skipped, ${String(probeFailures)} probe fail, ${String(failures.length - probeFailures)} completeness fail\n`,
  );
  if (failures.length > 0) process.exit(1);
}

/**
 * Print what one PR did to each file and what the fork carries now. This is the
 * evidence behind a completeness verdict, so it names paths rather than counts.
 */
function showFiles(rows, key) {
  const row =
    rows.find((candidate) => candidate.sha === key || candidate.sha.startsWith(key)) ??
    rows.find((candidate) => candidate.pr === key.replace(/^#/, ''));
  if (!row) fail(`no ledger row matches ${key}`);
  const fork = loadForkState(ROOT);
  if (fork === null) fail('no merge base with upstream/main; run `git fetch upstream main`');
  const result = runFileCompletenessProbe(ROOT, row.sha, fork);
  process.stdout.write(
    `#${row.pr} ${row.verdict} ${row.sha} — ${String(result.total)} files, base ${fork.base}\n`,
  );
  /** @type {Array<{title: string, entries: Array<{status: string, path: string}>}>} */
  const sections = [
    { title: 'never carried by this fork', entries: result.never },
    { title: 'carried and removed later', entries: result.removed },
    { title: 'kept after upstream deleted them', entries: result.kept },
    { title: 'allowlisted as deliberately not carried', entries: result.allowed },
    { title: 'exempt', entries: result.exempt },
  ];
  for (const section of sections) {
    process.stdout.write(`  ${section.title}: ${String(section.entries.length)}\n`);
    for (const entry of section.entries) {
      process.stdout.write(`    ${entry.status} ${entry.path}\n`);
    }
  }
  process.stdout.write(`  carried: ${String(result.carried.length)}\n`);
}

function report(rows) {
  const counts = new Map();
  const verdicts = new Set();
  for (const row of rows) {
    const key = row.cluster;
    if (!counts.has(key)) counts.set(key, new Map());
    const bucket = counts.get(key);
    bucket.set(row.verdict, (bucket.get(row.verdict) ?? 0) + 1);
    verdicts.add(row.verdict);
  }
  const ordered = [...verdicts];
  const header = ['batch', 'rows', ...ordered, 'closed', 'remaining'];
  process.stdout.write(`${header.join('\t')}\n`);
  let totalRemaining = 0;
  let totalRows = 0;
  for (const batch of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
    const bucket = counts.get(batch);
    const rowCount = [...bucket.values()].reduce((sum, value) => sum + value, 0);
    const cells = ordered.map((verdict) => String(bucket.get(verdict) ?? 0));
    const closed =
      (bucket.get('ported') ?? 0) +
      (bucket.get('equivalent') ?? 0) +
      (bucket.get('not-applicable') ?? 0);
    const remaining = rowCount - closed;
    totalRows += rowCount;
    totalRemaining += remaining;
    process.stdout.write(
      [batch, String(rowCount), ...cells, String(closed), String(remaining)].join('\t'),
    );
    process.stdout.write('\n');
  }
  process.stdout.write(
    `total\t${totalRows}\tclosed=${totalRows - totalRemaining}\tremaining=${totalRemaining}\n`,
  );
  if (totalRemaining > 0) process.stdout.write('STATUS: open\n');
  else process.stdout.write('STATUS: clear\n');
}

/**
 * The file-completeness answer a `ported`/`equivalent` closure needs, computed
 * only after the verdict's own validation has passed.
 *
 * `--set` used to write a closed verdict without ever asking whether the fork
 * carries the PR's files, so a row could read `ported` while whole files were
 * never carried; `--verify` caught that later, if it ran at all. The write path
 * now asks the same question, and an unanswerable one (no merge base) refuses
 * the closure instead of reading as a pass.
 */
function closureCompleteness(sha, verdict) {
  if (verdict !== 'ported' && verdict !== 'equivalent') return;
  return () => {
    const fork = loadForkState(ROOT);
    if (fork === null) {
      fail(
        `cannot close ${sha} as ${verdict}: no merge base with upstream/main, so file completeness cannot be answered`,
      );
    }
    try {
      return runFileCompletenessProbe(ROOT, sha, fork);
    } catch (error) {
      fail(`cannot close ${sha} as ${verdict}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

function setRow(rows, sha, verdict, options) {
  let row;
  try {
    row = setLedgerVerdict(rows, sha, verdict, options, today());
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  saveLedger(rows);
  process.stdout.write(`set ${row.pr} (${row.cluster}) -> ${verdict}\n`);
}

function setProbe(rows, sha, probe) {
  let row;
  try {
    row = setLedgerProbe(rows, sha, probe, today());
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  saveLedger(rows);
  process.stdout.write(`probe ${row.pr} (${row.cluster}) -> ${probe}\n`);
}

function releaseSetRow(rows, sha, verdict, options) {
  let row;
  try {
    row = setLedgerVerdict(rows, sha, verdict, options, today());
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  saveReleaseLedger(rows);
  process.stdout.write(`release-set ${row.pr} (${row.cluster}) -> ${verdict}\n`);
}

function releaseSetProbe(rows, sha, probe) {
  let row;
  try {
    row = setLedgerProbe(rows, sha, probe, today());
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  saveReleaseLedger(rows);
  process.stdout.write(`release-probe ${row.pr} (${row.cluster}) -> ${probe}\n`);
}

function setBatch(rows, batch) {
  const affected = rows.filter((row) => row.cluster === batch);
  if (affected.length === 0) fail(`no rows in ${batch}`);
  const unfinished = affected.filter(
    (row) =>
      row.verdict === 'pending' || row.verdict === 'in_progress' || row.verdict === 'partial',
  );
  if (unfinished.length > 0) fail(`${batch} still has ${unfinished.length} unfinished rows`);
  for (const row of affected) {
    row.batch_done = 'yes';
    row.updated = today();
  }
  saveLedger(rows);
  process.stdout.write(`batch ${batch} marked done (${affected.length} rows)\n`);
}

function setCluster(rows, sha, cluster) {
  if (cluster !== 'unassigned' && !BATCHES.includes(cluster)) {
    fail(`cluster must be one of ${BATCHES.join(' ')} or unassigned`);
  }
  const row = rows.find((candidate) => candidate.sha === sha || candidate.sha.startsWith(sha));
  if (!row) fail(`no ledger row matches ${sha}`);
  row.cluster = cluster;
  row.updated = today();
  saveLedger(rows);
  process.stdout.write(`cluster ${row.pr} -> ${cluster}\n`);
}

function usage() {
  process.stdout.write(
    [
      'usage: bun scripts/upstream-ledger.mjs <command>',
      '',
      '  --refresh                  fetch upstream and add open commits as pending rows',
      '  --verify [--batch B4]      run every executable probe and the per-PR file completeness gate',
      '  --release-refresh          fetch upstream main and any missing release tags, then add pending rows',
      '  --release-verify           fail when a release tag commit has no row in either ledger; run its probes',
      '  --files <sha|pr>           list what one PR did to each file and what the fork carries',
      '  --report                   batch x verdict matrix, plus remaining count',
      '  --set <sha> <verdict> --evidence <text> [--approved-by <who>]',
      '  --probe <sha> <probe>     attach test:/grep:/absent:/historical:/manual:  to a row',
      '  --release-set <sha> <verdict> --evidence <text> [--approved-by <who>]',
      '                            the same verdict write against the release ledger',
      '  --release-probe <sha> <probe>',
      '                            the same probe write against the release ledger',
      '  --cluster <sha> <batch>   move a row into B1..B12 or unassigned',
      '  --batch-done <B4>          mark a batch finished once nothing is open in it',
      '',
      `verdicts: ${[...LEDGER_VERDICTS].join(' ')}`,
      `batches: ${BATCHES.join(' ')}`,
    ].join('\n'),
  );
  process.stdout.write('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (!command || command === '--help') {
    usage();
    return;
  }
  const rows = loadLedger();
  const readOption = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  if (command === '--refresh') {
    refresh();
    return;
  }
  if (command === '--release-refresh') {
    releaseRefresh();
    return;
  }
  if (command === '--release-verify') {
    releaseVerify(loadReleaseLedger());
    return;
  }
  if (command === '--release-set') {
    const sha = argv[1];
    const verdict = argv[2];
    if (!sha || !verdict) fail('--release-set needs <sha> <verdict>');
    releaseSetRow(loadReleaseLedger(), sha, verdict, {
      evidence: readOption('--evidence'),
      approvedBy: readOption('--approved-by'),
      completeness: closureCompleteness(sha, verdict),
    });
    return;
  }
  if (command === '--release-probe') {
    const sha = argv[1];
    const probe = argv[2];
    if (!sha || !probe) fail('--release-probe needs <sha> <probe>');
    releaseSetProbe(loadReleaseLedger(), sha, probe);
    return;
  }
  if (rows.length === 0 && command !== '--refresh') fail('ledger is empty; run --refresh first');
  if (command === '--report') {
    report(rows);
    return;
  }
  if (command === '--verify') {
    const index = argv.indexOf('--batch');
    verify(rows, index === -1 ? undefined : argv[index + 1]);
    return;
  }
  if (command === '--files') {
    const key = argv[1];
    if (!key) fail('--files needs <sha|pr>');
    showFiles(rows, key);
    return;
  }
  if (command === '--set') {
    const sha = argv[1];
    const verdict = argv[2];
    if (!sha || !verdict) fail('--set needs <sha> <verdict>');
    setRow(rows, sha, verdict, {
      evidence: readOption('--evidence'),
      approvedBy: readOption('--approved-by'),
      completeness: closureCompleteness(sha, verdict),
    });
    return;
  }
  if (command === '--probe') {
    const sha = argv[1];
    const probe = argv[2];
    if (!sha || !probe) fail('--probe needs <sha> <probe>');
    setProbe(rows, sha, probe);
    return;
  }
  if (command === '--batch-done') {
    const batch = argv[1];
    if (!batch) fail('--batch-done needs a batch id');
    setBatch(rows, batch);
    return;
  }
  if (command === '--cluster') {
    const sha = argv[1];
    const cluster = argv[2];
    if (!sha || !cluster) fail('--cluster needs <sha> <batch|unassigned>');
    setCluster(rows, sha, cluster);
    return;
  }
  fail(`unknown command ${command}`);
}

main();
