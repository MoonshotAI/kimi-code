import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Paths the file-completeness check does not require the fork to carry.
 *
 * Upstream's `.changeset/` files are consumed by upstream's own release and
 * never become part of this fork's tree, so a PR that adds one is complete
 * without it. The drift check reasons the same way: a changeset deleted on one
 * line and added on the other is not drift.
 */
export const COMPLETENESS_EXEMPT_PREFIXES = ['.changeset/'];

const DRIFT_ALLOWLIST = join('tools', 'review', 'upstream-drift-allow.txt');

function git(root, args) {
  const result = Bun.spawnSync(['git', ...args], { cwd: root, maxBuffer: 1 << 28 });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/**
 * Every file one upstream commit touched, with the change status git reports
 * for it. Renames are reported as the delete plus the add git records without
 * `-M`, so a path is always classified by its own status.
 *
 * The seven PRs the ledger re-derived are single-parent commits, but a merge
 * commit prints no diff for `git show` at all, so `-m --first-parent` answers
 * "which files did this PR change" for both shapes.
 */
export function listCommitFiles(root, sha) {
  const result = git(root, [
    'diff-tree',
    '--no-commit-id',
    '--name-status',
    '-r',
    '-m',
    '--first-parent',
    '--no-renames',
    '-z',
    sha,
  ]);
  if (result.code !== 0) {
    throw new Error(`git diff-tree ${sha} failed: ${result.stderr.trim()}`);
  }
  const fields = result.stdout.split('\0');
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = fields[index];
    const path = fields[index + 1];
    if (status === undefined || status === '' || path === undefined || path === '') continue;
    entries.push({ status: status[0], path });
  }
  return entries;
}

export function listTreeFiles(root, ref = 'HEAD') {
  const result = git(root, ['ls-tree', '-r', '--name-only', '-z', ref]);
  if (result.code !== 0) {
    throw new Error(`git ls-tree ${ref} failed: ${result.stderr.trim()}`);
  }
  return new Set(result.stdout.split('\0').filter((path) => path !== ''));
}

export function readDriftAllowList(root) {
  const path = join(root, DRIFT_ALLOWLIST);
  if (!existsSync(path)) return new Set();
  return new Set(
    readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#')),
  );
}

/**
 * One file a PR touched, with the change status git reports for it.
 *
 * @typedef {{status: string, path: string}} CommitFile
 */

/**
 * What a PR did to each file, compared with what the fork carries.
 *
 * @typedef {{
 *   total: number,
 *   exempt: CommitFile[],
 *   carried: CommitFile[],
 *   allowed: CommitFile[],
 *   never: CommitFile[],
 *   removed: CommitFile[],
 *   kept: CommitFile[],
 * }} Completeness
 */

/**
 * Compare what a PR did to each file with what the fork carries now.
 *
 * A file the PR adds or modifies has to exist in the fork, or be listed in the
 * drift allow list as deliberately not carried; a file the PR deletes has to be
 * gone. Both directions are reported; only the first one fails the ledger,
 * because a path this fork still carries is a surplus the known-difference
 * table owns, not a capability that never landed.
 *
 * A path the fork does not carry is split by its history. One the fork never
 * had — absent at the merge base and never touched on this side since — is a
 * change that never landed. One the fork did carry and later removed is this
 * fork's own refactor of code the port brought in, which says nothing about
 * whether the port happened.
 *
 * @param {CommitFile[]} entries
 * @param {{files: Set<string>, baseFiles: Set<string>, touched: Set<string>, allow: Set<string>, exemptPrefixes?: string[]}} fork
 * @returns {Completeness}
 */
export function classifyCommitFiles(entries, fork) {
  const exemptPrefixes = fork.exemptPrefixes ?? COMPLETENESS_EXEMPT_PREFIXES;
  /** @type {Completeness} */
  const result = {
    total: entries.length,
    exempt: [],
    carried: [],
    allowed: [],
    never: [],
    removed: [],
    kept: [],
  };
  for (const { status, path } of entries) {
    if (exemptPrefixes.some((prefix) => path.startsWith(prefix))) {
      result.exempt.push({ status, path });
      continue;
    }
    const exists = fork.files.has(path);
    if (status === 'D') {
      (exists ? result.kept : result.carried).push({ status, path });
      continue;
    }
    if (exists) {
      result.carried.push({ status, path });
      continue;
    }
    if (fork.allow.has(path)) {
      result.allowed.push({ status, path });
      continue;
    }
    const everCarried = fork.baseFiles.has(path) || fork.touched.has(path);
    (everCarried ? result.removed : result.never).push({ status, path });
  }
  return result;
}

/**
 * The fork's side of the comparison, read once per run: what it carries now,
 * what it carried at the merge base, and every path it has touched since.
 *
 * Returns null when there is no merge base with upstream, because "never
 * carried" cannot be answered without one — and an unanswerable gate must not
 * read as a passed gate.
 */
export function loadForkState(root, options = {}) {
  const upstreamRef = options.upstreamRef ?? 'upstream/main';
  const ref = options.ref ?? 'HEAD';
  const base = options.base ?? resolveMergeBase(root, upstreamRef);
  if (base === null) return null;
  return {
    ref,
    base,
    files: listTreeFiles(root, ref),
    baseFiles: listTreeFiles(root, base),
    touched: listTouchedPaths(root, base),
    allow: readDriftAllowList(root),
    exemptPrefixes: options.exemptPrefixes ?? COMPLETENESS_EXEMPT_PREFIXES,
  };
}

export function resolveMergeBase(root, upstreamRef = 'upstream/main') {
  const result = git(root, ['merge-base', upstreamRef, 'HEAD']);
  if (result.code !== 0) return null;
  const base = result.stdout.trim();
  return base.length > 0 ? base : null;
}

/**
 * Every path this side has touched since the merge base. A deletion names its
 * path too, so a path that appears here existed in this fork at some point.
 *
 * `--diff-merges=first-parent`: a plain `git log --name-only` prints no diff for
 * a merge commit, so a path introduced only by a merge would never be listed and
 * would read as never carried.
 */
export function listTouchedPaths(root, base) {
  const result = git(root, [
    '-c',
    'core.quotePath=false',
    'log',
    '--format=',
    '--diff-merges=first-parent',
    '--name-only',
    '--no-renames',
    `${base}..HEAD`,
  ]);
  if (result.code !== 0) {
    throw new Error(`git log ${base}..HEAD failed: ${result.stderr.trim()}`);
  }
  return new Set(
    result.stdout
      .split('\n')
      .map((path) => path.trim())
      .filter((path) => path !== ''),
  );
}

export function runFileCompletenessProbe(root, sha, fork) {
  const entries = listCommitFiles(root, sha);
  const result = classifyCommitFiles(entries, fork);
  const gaps = result.never.length;
  return {
    ...result,
    ok: gaps === 0,
    detail:
      gaps === 0
        ? `${String(result.total)} files, none never carried (${String(result.removed.length)} removed later, ${String(result.kept.length)} kept, ${String(result.allowed.length)} allowlisted, ${String(result.exempt.length)} exempt)`
        : `${String(result.never.length)} of ${String(result.total)} files were never carried by this fork`,
  };
}

function resolveProbeTarget(root, target) {
  const absolute = resolve(root, target);
  if (!absolute.startsWith(root)) {
    throw new Error(`probe target escapes the repository: ${target}`);
  }
  return absolute;
}

function packageDirOf(root, target) {
  let dir = dirname(target);
  while (dir.startsWith(root)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return root;
}

/**
 * The test name a probe matches.
 *
 * Bun 1.4.4 matches `--test-name-pattern` against the leaf test name, not the
 * `describe > test` path a reviewer may have written down, so the leaf is what
 * both the runner and the output check use.
 */
export function leafTestName(name) {
  const separator = name.lastIndexOf(' > ');
  return separator === -1 ? name.trim() : name.slice(separator + 3).trim();
}

/**
 * Escape a literal for `--test-name-pattern`, which is a regular expression.
 *
 * A name such as `seeds [permission] config rules ...` otherwise becomes a
 * character class and matches nothing, which reads as a missing test.
 */
export function escapeTestNamePattern(name) {
  return name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A suite that only runs under Vitest. Its `it`/`expect` are Vitest's, so
 * running it through `bun test` measures the runner gap, not the port.
 */
export function isVitestSuite(path) {
  const text = readFileSync(path, 'utf8');
  return /@vitest-environment|from\s+['"]vitest['"]/.test(text);
}

function globToRegExp(glob) {
  let out = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        out += '.*';
        index += 1;
      } else {
        out += '[^/]*';
      }
      continue;
    }
    out += /[\\^$.|?+()[\]{}]/.test(char) ? `\\${char}` : char;
  }
  return new RegExp(`${out}$`);
}

/**
 * The package's bunfig `pathIgnorePatterns`, so a file the suite normally
 * skips can be told apart from one that fails on its own merits.
 */
export function readBunfigIgnorePatterns(root, absolute) {
  const dir = packageDirOf(root, absolute);
  const bunfig = join(dir, 'bunfig.toml');
  if (!existsSync(bunfig)) return { dir, patterns: [] };
  const text = readFileSync(bunfig, 'utf8');
  const block = /pathIgnorePatterns\s*=\s*\[([\s\S]*?)\]/.exec(text);
  if (block === null) return { dir, patterns: [] };
  const patterns = [...block[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map(
    (match) => match[1] ?? match[2],
  );
  return { dir, patterns };
}

export function runTestProbe(root, probe) {
  const body = probe.slice('test:'.length);
  const separator = body.indexOf('#');
  if (separator === -1) throw new Error(`test probe needs <path>#<name>: ${probe}`);
  const path = body.slice(0, separator).trim();
  const name = leafTestName(body.slice(separator + 1).trim());
  const absolute = resolveProbeTarget(root, path);
  if (!existsSync(absolute)) return { ok: false, detail: `missing file ${path}` };
  const cwd = packageDirOf(root, absolute);
  const target = relative(cwd, absolute).split('\\').join('/');
  const ignore = readBunfigIgnorePatterns(root, absolute);
  const excluded = ignore.patterns.some((glob) =>
    globToRegExp(glob).test(relative(ignore.dir, absolute).split('\\').join('/')),
  );
  // `--path-ignore-patterns ""` clears the package's bunfig exclusions for this
  // one explicit target, so a probe of a normally-skipped file still runs.
  const result = Bun.spawnSync(
    [
      'bun',
      'test',
      '--isolate',
      '--path-ignore-patterns',
      '',
      '--test-name-pattern',
      escapeTestNamePattern(name),
      target,
    ],
    { cwd },
  );
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  if (result.exitCode !== 0) {
    const executed = output.includes(name);
    // A suite that imports a foreign test runner never ran under bun, so its
    // failure says nothing about the port; one that passes under bun is a real
    // pass and is handled below.
    if (isVitestSuite(absolute)) {
      return {
        ok: true,
        skipped: true,
        detail: `skipped: ${path} imports a foreign test runner and bun exited ${result.exitCode}`,
      };
    }
    // A bunfig exclusion only excuses a run that did not execute the target.
    // An excluded `bun:test` file that ran and failed must fail here: turning
    // #4538's deterministic assertion failure into a skip hid a real gap.
    if (excluded && !executed) {
      return {
        ok: true,
        skipped: true,
        detail: `skipped: ${target} is excluded by the package bunfig pathIgnorePatterns and the named test did not run (bun exited ${result.exitCode})`,
      };
    }
    return {
      ok: false,
      detail: executed ? `test failed: ${name}` : `test exited ${result.exitCode}`,
    };
  }
  if (!output.includes(name)) return { ok: false, detail: `test name never ran: ${name}` };
  const passed = /(\d+)\s+pass/.exec(output);
  if (passed && Number(passed[1]) === 0) return { ok: false, detail: 'zero tests passed' };
  return { ok: true, detail: passed ? `${passed[1]} pass` : 'pass' };
}

function runRipgrep(root, pattern, target) {
  // `-F`: every ledger pattern is a literal. As a regex, `provider?.type` or
  // `context.compare(...)` is consumed as metacharacters and matches nothing,
  // which reads as a missing capability.
  const result = Bun.spawnSync(
    ['rg', '--no-config', '-n', '--no-messages', '-F', '-e', pattern, target],
    {
      cwd: root,
    },
  );
  if (result.exitCode === 0) {
    return { status: 'found', detail: result.stdout.toString().trim().split('\n')[0] };
  }
  if (result.exitCode === 1) return { status: 'absent', detail: '' };
  return { status: 'unavailable', detail: `rg exited ${result.exitCode}` };
}

export function runPatternProbe(root, probe, shouldExist) {
  const kind = shouldExist ? 'grep:' : 'absent:';
  const body = probe.slice(kind.length);
  const separator = body.lastIndexOf('@');
  if (separator === -1) throw new Error(`${kind} probe needs <pattern>@<path>: ${probe}`);
  const pattern = body.slice(0, separator).trim();
  const target = resolveProbeTarget(root, body.slice(separator + 1).trim());
  const hit = runRipgrep(root, pattern, target);
  if (hit.status === 'unavailable') {
    return { ok: false, detail: `probe could not run (${hit.detail})` };
  }
  if (hit.status === 'found') {
    return shouldExist
      ? { ok: true, detail: hit.detail }
      : { ok: false, detail: `pattern still present at ${hit.detail}` };
  }
  return shouldExist ? { ok: false, detail: 'pattern not found' } : { ok: true, detail: 'absent' };
}

/** The probe kinds a run executes; `manual:` is a note, not a check. */
export const EXECUTABLE_PROBE_KINDS = ['test:', 'grep:', 'absent:', 'historical:'];

export function isExecutableProbe(probe) {
  return EXECUTABLE_PROBE_KINDS.some((kind) => probe.startsWith(kind));
}

/**
 * Run one probe of any executable kind.
 *
 * A `historical:` probe wraps a probe whose target this fork has since removed.
 * A probe asserts a current state while a verdict describes a historical port,
 * so a row whose ported code a later refactor deleted has no live probe left to
 * pass; the wrapper states that instead of pretending the row is still checked.
 *
 * What it asserts is that the wrapped probe no longer resolves. If it resolves
 * again, the row belongs back on a live probe and this fails, so a restored
 * target cannot sit behind a historical label.
 */
export function runProbe(root, probe) {
  if (probe.startsWith('historical:')) {
    const inner = probe.slice('historical:'.length);
    if (!isExecutableProbe(inner) || inner.startsWith('historical:')) {
      throw new Error(`historical: probe needs an executable probe inside it: ${probe}`);
    }
    let outcome;
    try {
      outcome = runProbe(root, inner);
    } catch (error) {
      outcome = { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
    return outcome.ok
      ? {
          ok: false,
          detail: `the wrapped probe resolves again (${outcome.detail}); restore the live probe`,
        }
      : { ok: true, detail: `historical: the wrapped probe no longer resolves (${outcome.detail})` };
  }
  if (probe.startsWith('test:')) return runTestProbe(root, probe);
  if (probe.startsWith('grep:')) return runPatternProbe(root, probe, true);
  if (probe.startsWith('absent:')) return runPatternProbe(root, probe, false);
  throw new Error(`not an executable probe: ${probe}`);
}

/**
 * Apply a passing probe to a ledger row.
 *
 * A row that already carries a verdict keeps its evidence: the probe output is
 * printed by the caller, not written over the prose a person wrote when the
 * port was reviewed. Only an open row is promoted, and only when the PR's files
 * are accounted for — a passing probe alone used to close rows whose PR was
 * never in the tree.
 *
 * `not-applicable` is a closed verdict too. Its probe usually asserts the
 * reason it does not apply (for example `absent:jscpd@package.json`), so a
 * passing probe confirms that reason; promoting the row to `ported` would
 * invert the verdict and erase the evidence that explained it.
 *
 * @param {{verdict: string, evidence: string, updated: string}} row
 * @param {{ok: boolean}} completeness
 * @param {string} detail
 * @param {string} today
 * @returns {boolean} whether the row changed
 */
export function applyProbeOutcome(row, completeness, detail, today) {
  if (row.verdict !== 'pending' && row.verdict !== 'in_progress') return false;
  if (!completeness.ok) return false;
  row.verdict = 'ported';
  row.evidence = detail || '-';
  row.updated = today;
  return true;
}

/** Every verdict a row of either ledger may carry. */
export const LEDGER_VERDICTS = new Set([
  'pending',
  'in_progress',
  'ported',
  'equivalent',
  'partial',
  'blocked',
  'not-applicable',
]);

/** Every probe kind a row may carry; `manual:` is a note, not a check. */
export const LEDGER_PROBE_KINDS = ['test:', 'grep:', 'absent:', 'historical:', 'manual:'];

/**
 * The row a --set/--probe key names: an exact sha, a sha prefix, or nothing.
 * Both ledgers write their verdicts through the helpers below, so the two
 * commands cannot drift apart on validation or on which columns they touch.
 */
export function findLedgerRow(rows, key) {
  return rows.find((row) => row.sha === key || row.sha.startsWith(key)) ?? null;
}

/**
 * Reject a probe the runner could not execute, at write time rather than at
 * verify time. A `test:` probe with no `#<name>` and a `grep:`/`absent:` probe
 * with no `@<path>` both reached the runner and killed the whole verification;
 * the second kind still exists in the ledger and is caught by `runProbe` now.
 */
export function assertLedgerProbeShape(probe) {
  if (!LEDGER_PROBE_KINDS.some((kind) => probe.startsWith(kind))) {
    throw new Error(`probe must start with one of ${LEDGER_PROBE_KINDS.join(' ')} or be -`);
  }
  if (probe.startsWith('test:') && !probe.includes('#')) {
    throw new Error(`test: probe needs <path>#<name>: ${probe}`);
  }
  if ((probe.startsWith('grep:') || probe.startsWith('absent:')) && !probe.includes('@')) {
    throw new Error(`probe needs <pattern>@<path>: ${probe}`);
  }
  // Two test probes joined by `; test:` ran as one name and matched nothing.
  // Keep one probe per row; a second test belongs in the evidence.
  if (/;\s*test:/.test(probe)) {
    throw new Error(`one probe per row: split the joined probes at "; test:": ${probe}`);
  }
  if (probe.startsWith('historical:')) {
    const inner = probe.slice('historical:'.length);
    if (!isExecutableProbe(inner) || inner.startsWith('historical:')) {
      throw new Error(`historical: probe needs an executable probe inside it: ${probe}`);
    }
    assertLedgerProbeShape(inner);
  }
}

/**
 * Attach a probe to a row, or clear it with `-`. The row is mutated in place;
 * the caller owns saving the ledger it came from.
 */
export function setLedgerProbe(rows, sha, probe, today) {
  if (probe !== '-') assertLedgerProbeShape(probe);
  const row = findLedgerRow(rows, sha);
  if (row === null) throw new Error(`no ledger row matches ${sha}`);
  row.probe = probe;
  row.updated = today;
  return row;
}

/**
 * Write a verdict and its evidence onto a row.
 *
 * A closed verdict needs a probe to stand on, and `partial`, `blocked` and
 * `not-applicable` need a named approver: those three say the port is not a
 * plain success, so the person who accepted that reading is recorded.
 */
export function setLedgerVerdict(rows, sha, verdict, options, today) {
  if (!LEDGER_VERDICTS.has(verdict)) throw new Error(`unknown verdict ${verdict}`);
  const row = findLedgerRow(rows, sha);
  if (row === null) throw new Error(`no ledger row matches ${sha}`);
  const evidence = options.evidence;
  const approvedBy = options.approvedBy;
  if (verdict === 'pending' || verdict === 'in_progress') {
    if (row.probe !== '-' && isExecutableProbe(row.probe)) {
      throw new Error('an executable probe already exists; use --verify instead of --set');
    }
  } else if (row.probe === '-') {
    throw new Error('refusing to close a row that has no probe; set probe first with --probe');
  }
  if (!evidence) throw new Error('--evidence is required');
  if ((verdict === 'partial' || verdict === 'blocked') && !approvedBy) {
    throw new Error(`${verdict} requires --approved-by`);
  }
  if (verdict === 'not-applicable' && !approvedBy) {
    throw new Error('not-applicable requires --approved-by');
  }
  if (verdict === 'ported' || verdict === 'equivalent') {
    const completeness =
      typeof options.completeness === 'function' ? options.completeness() : options.completeness;
    if (completeness === undefined) {
      throw new Error(`${verdict} requires the file-completeness result of the PR`);
    }
    if (!completeness.ok) {
      const never = (completeness.never ?? []).map((entry) => entry.path);
      throw new Error(
        `${verdict} needs every file of the PR: ${completeness.detail}` +
          (never.length > 0 ? ` (${never.join(', ')})` : '') +
          '; carry the files, allowlist them, or record the row as partial',
      );
    }
  }
  row.verdict = verdict;
  row.evidence = evidence;
  row.approved_by = approvedBy ?? row.approved_by;
  row.updated = today;
  if (verdict === 'not-applicable' || verdict === 'blocked') row.batch_done = 'yes';
  return row;
}

/**
 * The release line the main ledger cannot see.
 *
 * `upstream-ledger --refresh` reads `upstream/main ^main`, so a commit that only
 * ever existed on a `@moonshot-ai/kimi-code@<version>` release branch is never
 * enumerated and never gets a row. The release ledger closes that gap: one row
 * per release-only commit the main ledger does not already track, with the
 * release versions that reach it recorded in a twelfth `tags` column.
 *
 * The functions below are the testable half of both entries: `--release-refresh`
 * and `--release-verify` only read and write files, print, and exit.
 */
const RELEASE_TAG_PREFIX = '@moonshot-ai/kimi-code@';

/** The release line the fork tracks: 2.6.0 is where the release branch diverged. */
export const RELEASE_VERSIONS = [
  '2.6.0',
  '2.6.1',
  '2.6.2',
  '2.6.3',
  '2.7.0',
  '2.7.1',
  '2.7.2',
  '2.7.3',
  '2.8.0',
  '2.8.1',
  '2.9.0',
];

/** The main ledger's columns, in its order, plus the release line's tag list. */
export const RELEASE_LEDGER_COLUMNS = [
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
  'tags',
];

/**
 * Read a tab-separated ledger.
 *
 * A missing file is an empty ledger; a header that does not match `columns`, or
 * a line with the wrong field count, is an error rather than a silently partial
 * read, because both would hide rows from the verify gate.
 *
 * @param {string} path
 * @param {string[]} columns
 * @returns {Array<Record<string, string>>}
 */
export function readTsvLedger(path, columns) {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
  if (lines.length === 0) return [];
  const header = lines[0].split('\t');
  if (header.join('\t') !== columns.join('\t')) {
    throw new Error(`${path} header does not match the ${columns.length} documented columns`);
  }
  return lines.slice(1).map((line, index) => {
    const fields = line.split('\t');
    if (fields.length !== columns.length) {
      throw new Error(`${path} line ${index + 2} has ${fields.length} fields, expected ${columns.length}`);
    }
    const row = {};
    columns.forEach((column, position) => {
      row[column] = fields[position];
    });
    return row;
  });
}

/**
 * Write a tab-separated ledger. A field carrying a tab or a newline would split
 * its own row, so it fails instead of writing a file the reader cannot parse.
 *
 * @param {string} path
 * @param {Array<Record<string, string>>} rows
 * @param {string[]} columns
 */
export function writeTsvLedger(path, rows, columns) {
  const lines = [columns.join('\t')];
  for (const row of rows) {
    lines.push(
      columns
        .map((column) => {
          const value = row[column] ?? '';
          if (value.includes('\t') || value.includes('\n')) {
            throw new Error(`field ${column} of ${row.sha} contains a tab or newline`);
          }
          return value;
        })
        .join('\t'),
    );
  }
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
}

/**
 * One commit's row on the release line.
 *
 * `pr` is only the parenthesised PR number a squash-merged subject ends with.
 * A release commit often ends with a number that is not its PR (a changeset
 * note naming two PRs), and reading that as the PR would match the wrong main
 * row, so the bare `#NNNN` form is not accepted here.
 */
export function releasePrOf(subject) {
  const match = /\(#(\d+)\)\s*$/.exec(subject);
  return match === null ? '-' : match[1];
}

export function releaseTitleOf(subject) {
  return subject.replace(/\s*\(#\d+\)\s*$/, '').slice(0, 80);
}

/**
 * Make the tracked release tags resolvable before enumeration.
 *
 * `git fetch --tags` cannot be used here: this fork carries locally repointed
 * tags, so a bulk tag fetch aborts with "would clobber existing tag", and
 * force-updating a tag a reviewed row rests on is worse than keeping it. Only a
 * tag that is missing locally is fetched, one at a time, which is what lets
 * `--release-refresh` run on a checkout that has no release tags yet.
 *
 * @param {string} root
 * @param {{versions?: string[], remote?: string}} [options]
 */
export function ensureReleaseTags(root, options = {}) {
  const versions = options.versions ?? RELEASE_VERSIONS;
  const remote = options.remote ?? 'upstream';
  for (const version of versions) {
    const tag = `${RELEASE_TAG_PREFIX}${version}`;
    const ref = `refs/tags/${tag}`;
    if (git(root, ['show-ref', '--verify', '--quiet', ref]).code === 0) continue;
    const fetched = git(root, ['fetch', '--quiet', remote, 'tag', tag]);
    if (fetched.code !== 0) {
      const detail = fetched.stderr.trim();
      const reason = detail === '' ? `exit ${fetched.code}` : detail;
      throw new Error(`git fetch ${remote} tag ${tag} failed: ${reason}`);
    }
  }
}

/**
 * The union of `git log --no-merges <tag> ^<upstreamRef>` over the tracked
 * release versions, deduped by commit sha and carrying every version that
 * reaches the commit.
 *
 * @param {string} root
 * @param {{versions?: string[], upstreamRef?: string}} [options]
 * @returns {Array<{sha: string, subject: string, tags: string[]}>}
 */
export function listReleaseOnlyCommits(root, options = {}) {
  const versions = options.versions ?? RELEASE_VERSIONS;
  const upstreamRef = options.upstreamRef ?? 'upstream/main';
  const bySha = new Map();
  for (const version of versions) {
    const tag = `${RELEASE_TAG_PREFIX}${version}`;
    const result = git(root, ['log', '--no-merges', '--format=%H%x1f%s', tag, `^${upstreamRef}`]);
    if (result.code !== 0) {
      throw new Error(`git log ${tag} ^${upstreamRef} failed: ${result.stderr.trim()}`);
    }
    for (const line of result.stdout.split('\n')) {
      if (line === '') continue;
      const separator = line.indexOf('\u001F');
      if (separator === -1) continue;
      const sha = line.slice(0, separator);
      const subject = line.slice(separator + 1);
      let commit = bySha.get(sha);
      if (commit === undefined) {
        commit = { sha, subject, tags: [] };
        bySha.set(sha, commit);
      }
      if (!commit.tags.includes(version)) commit.tags.push(version);
    }
  }
  return [...bySha.values()].toSorted((left, right) => left.sha.localeCompare(right.sha));
}

/**
 * Merge a row's existing tag list with the versions that reach the commit now,
 * in release order. A tag list only grows: a version that no longer reaches the
 * commit means the commit was rewritten, which the refresh reports instead of
 * silently dropping evidence.
 */
export function mergeReleaseTags(existing, tags) {
  const merged = new Set(
    String(existing ?? '')
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ''),
  );
  for (const tag of tags) merged.add(tag);
  return [...merged]
    .toSorted((left, right) => {
      const leftIndex = RELEASE_VERSIONS.indexOf(left);
      const rightIndex = RELEASE_VERSIONS.indexOf(right);
      if (leftIndex !== -1 && rightIndex !== -1) return leftIndex - rightIndex;
      if (leftIndex !== -1) return -1;
      if (rightIndex !== -1) return 1;
      return left.localeCompare(right);
    })
    .join(',');
}

/**
 * A new row for a release-only commit. It is `pending` with no probe: nothing
 * has been audited yet, and the evidence says exactly that instead of leaving
 * the cell empty.
 */
export function releaseRowFromCommit(commit, files, today) {
  return {
    pr: releasePrOf(commit.subject),
    sha: commit.sha,
    title: releaseTitleOf(commit.subject),
    cluster: 'unassigned',
    verdict: 'pending',
    probe: '-',
    evidence: `not yet audited: release-line-only commit reachable from ${commit.tags.join(', ')}, absent from upstream/main`,
    batch_done: 'no',
    approved_by: '-',
    updated: today,
    files: String(files),
    tags: mergeReleaseTags('', commit.tags),
  };
}

/**
 * Who owns each release-only commit.
 *
 * A commit is owned by the release ledger when it has a row there, or by the
 * main ledger when the main ledger carries its sha or the PR its subject ends
 * with. Anything else is `missing` — the state the verify gate exists to make
 * impossible. `absorbed` lists release rows whose commit is no longer
 * release-only (upstream merged it, or a tag moved); those rows are reported,
 * never deleted, because a reviewed row is evidence.
 *
 * @param {Array<{sha: string, subject: string, tags: string[]}>} commits
 * @param {Array<Record<string, string>>} mainRows
 * @param {Array<Record<string, string>>} releaseRows
 */
export function collectReleaseCoverage(commits, mainRows, releaseRows) {
  const mainBySha = new Map(mainRows.map((row) => [row.sha, row]));
  const mainByPr = new Map(mainRows.map((row) => [row.pr, row]));
  const releaseBySha = new Map(releaseRows.map((row) => [row.sha, row]));
  const owned = [];
  const tracked = [];
  const missing = [];
  for (const commit of commits) {
    const releaseRow = releaseBySha.get(commit.sha);
    if (releaseRow !== undefined) {
      owned.push({ commit, row: releaseRow });
      continue;
    }
    const bySha = mainBySha.get(commit.sha);
    if (bySha !== undefined) {
      tracked.push({ commit, row: bySha, via: 'sha' });
      continue;
    }
    const pr = releasePrOf(commit.subject);
    const byPr = pr === '-' ? undefined : mainByPr.get(pr);
    if (byPr !== undefined) {
      tracked.push({ commit, row: byPr, via: 'pr' });
      continue;
    }
    missing.push(commit);
  }
  const live = new Set(commits.map((commit) => commit.sha));
  const absorbed = releaseRows.filter((row) => !live.has(row.sha));
  return { owned, tracked, missing, absorbed };
}
