import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'bun:test';

import {
  analyzeCommit,
  analyzeUpstream,
  createAnalysisContext,
  setGitRunner,
  type AnalysisContext,
  type CommitAnalysis,
  type GitResult,
  type GitRunner,
} from '../upstream-drift';

function git(cwd: string, args: readonly string[], stdin?: string): string {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    stdin: stdin === undefined ? undefined : new TextEncoder().encode(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

/**
 * Real git output, captured once and replayed per case.
 *
 * Every case below analyses one commit against a shared context, and each
 * analysis is a handful of git processes. Spawning them per case does not fit
 * in the one-second per-test budget when the suite runs eight files at a time,
 * so the same calls run once here — against the real repository, on every run —
 * and each test replays them. The classification under test still runs inside
 * the test; only the subprocess is moved out. A call the recorder never saw
 * throws, so a changed call sequence fails instead of passing quietly.
 */
const cassette = new Map<string, GitResult>();

function cassetteKey(
  cwd: string,
  args: readonly string[],
  stdin: Uint8Array | undefined,
  env: Record<string, string | undefined> | undefined,
): string {
  // `analyzeUpstream` mints a fresh scratch directory per call; the index and
  // patch paths inside it are the same file names every time.
  const normalize = (value: string): string =>
    value.replaceAll(/upstream-drift-index-[^/\\]+/g, 'upstream-drift-index-*');
  // `git apply` takes its patch as a path, so two different patches share the
  // same argument list; the file's content has to be part of the key.
  const withContent = (arg: string): string => {
    if (arg.startsWith('-')) return arg;
    const path = resolve(cwd, arg);
    return existsSync(path) && statSync(path).isFile()
      ? `${normalize(arg)}\u0000${readFileSync(path, 'utf8')}`
      : normalize(arg);
  };
  return JSON.stringify([
    normalize(cwd),
    args.map(withContent),
    stdin === undefined ? null : new TextDecoder().decode(stdin),
    env === undefined
      ? null
      : Object.entries(env).map(([name, value]) => [
          name,
          value === undefined ? null : normalize(value),
        ]),
  ]);
}

const realRunner: GitRunner = (cwd, args, stdin, env) => {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    stdin,
    env: env === undefined ? undefined : { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
};

const recordingRunner: GitRunner = (cwd, args, stdin, env) => {
  const result = realRunner(cwd, args, stdin, env);
  cassette.set(cassetteKey(cwd, args, stdin, env), result);
  return result;
};

const replayRunner: GitRunner = (cwd, args, stdin, env) => {
  const recorded = cassette.get(cassetteKey(cwd, args, stdin, env));
  if (recorded === undefined) {
    throw new Error(`no recorded git output for: git ${args.join(' ')}`);
  }
  return recorded;
};

/**
 * The two-branch fixture, as a `git fast-import` stream.
 *
 * One import process writes the whole history — base, seven upstream commits
 * and the fork's three — instead of one `git add`/`git commit`/`git rev-parse`
 * per commit. Every commit is still a real git object, so the patch-id, apply
 * and rename detection the analyzer relies on are exercised for real.
 */
const BASE = 1;
const MISSING = 2;
const EQUIVALENT = 3;
const ADAPTED = 4;
const TEST = 5;
const PLATFORM = 6;
const RENAME = 7;
const MIXED = 8;

const SUBJECTS: Readonly<Record<number, string>> = {
  [BASE]: 'base',
  [MISSING]: 'feat: change m to m2 (#1)',
  [EQUIVALENT]: 'feat: add b (#2)',
  [ADAPTED]: 'feat: change a to a3 (#3)',
  [TEST]: 'test: change the test (#4)',
  [PLATFORM]: 'chore: bump package (#5)',
  [RENAME]: 'refactor: rename old to new (#6)',
  [MIXED]: 'feat: change p and add a changeset (#7)',
};

function blob(content: string): string {
  return `data <<EOF\n${content}EOF\n`;
}

function file(path: string, content: string): string {
  return `M 100644 inline ${path}\n${blob(content)}`;
}

function commit(
  ref: string,
  mark: number,
  parent: number | undefined,
  message: string,
  operations: string,
): string {
  const lines = [`commit ${ref}`, `mark :${String(mark)}`];
  // Distinct, increasing timestamps keep `--reverse` log order deterministic.
  const stamp = String(1_700_000_000 + mark);
  lines.push(`author Test <test@example.com> ${stamp} +0000`);
  lines.push(`committer Test <test@example.com> ${stamp} +0000`);
  lines.push(`data <<EOF\n${message}\nEOF`);
  // `from` belongs after the message data, ahead of the file operations.
  if (parent !== undefined) lines.push(`from :${String(parent)}`);
  if (operations.length > 0) lines.push(operations);
  return `${lines.join('\n')}\n`;
}

function fixtureStream(): string {
  return [
    commit('refs/heads/upstream', BASE, undefined, 'base', [
      file('src/a.ts', 'a1\n'),
      file('src/m.ts', 'm1\n'),
      file('src/p.ts', 'p1\n'),
      file('src/old.ts', 'old\n'),
      file('test/a.test.ts', 'test1\n'),
      file('package.json', '{"name":"x"}\n'),
    ].join('')),
    commit('refs/heads/upstream', MISSING, BASE, 'feat: change m to m2 (#1)', file('src/m.ts', 'm2\n')),
    commit('refs/heads/upstream', EQUIVALENT, MISSING, 'feat: add b (#2)', file('src/b.ts', 'b1\n')),
    commit('refs/heads/upstream', ADAPTED, EQUIVALENT, 'feat: change a to a3 (#3)', file('src/a.ts', 'a3\n')),
    commit('refs/heads/upstream', TEST, ADAPTED, 'test: change the test (#4)', file('test/a.test.ts', 'test2\n')),
    commit(
      'refs/heads/upstream',
      PLATFORM,
      TEST,
      'chore: bump package (#5)',
      file('package.json', '{"name":"x","v":2}\n'),
    ),
    // A delete plus an identical add is what `git mv` records; `-M` reports it
    // as a rename.
    commit('refs/heads/upstream', RENAME, PLATFORM, 'refactor: rename old to new (#6)', [
      'D src/old.ts\n',
      file('src/new.ts', 'old\n'),
    ].join('')),
    commit('refs/heads/upstream', MIXED, RENAME, 'feat: change p and add a changeset (#7)', [
      file('src/p.ts', 'p2\n'),
      file('.changeset/p.md', '---\n"kimi-code-app": patch\n---\n'),
    ].join('')),
    // The fork: base, the cherry-pick of #2, then two ports of its own.
    commit('refs/heads/fork', 9, BASE, 'feat: add b (#2)', file('src/b.ts', 'b1\n')),
    commit('refs/heads/fork', 10, 9, 'refactor: adapt a', file('src/a.ts', 'aX\n')),
    commit('refs/heads/fork', 11, 10, 'feat: p port', file('src/p.ts', 'p2\n')),
  ].join('');
}

const OPTIONS = {
  upstream: 'upstream',
  pathsPath: '.upstream/drift-paths.json',
} as const;

const shas = new Map<number, string>();

function shaOf(mark: number): string {
  const sha = shas.get(mark);
  if (sha === undefined) throw new Error(`no sha for mark ${String(mark)}`);
  return sha;
}

/**
 * The fixture and the shared analysis context are built while the module is
 * evaluated, not in a hook: this bun build applies the per-test timeout to
 * hooks too, and five git processes do not fit in one second when the suite
 * runs eight files at a time.
 */
const root = mkdtempSync(join(tmpdir(), 'upstream-drift-'));
const work = mkdtempSync(join(tmpdir(), 'upstream-drift-index-'));

{
  const config = join(root, '.upstream', 'drift-paths.json');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(
    config,
    JSON.stringify({
      platform: ['package.json', '.changeset/**'],
      tests: ['test/**'],
      forkOnly: [],
    }),
    'utf8',
  );

  // `-b fork` leaves HEAD on the fork branch, so no checkout is needed: the
  // analyzer reads HEAD and the refs, never the working tree.
  git(root, ['init', '-q', '-b', 'fork']);
  const marksPath = join(root, 'marks');
  git(root, ['fast-import', '--quiet', `--export-marks=${marksPath}`], fixtureStream());
  for (const line of readFileSync(marksPath, 'utf8').split('\n')) {
    const [mark, sha] = line.trim().split(' ');
    if (mark?.startsWith(':') && sha !== undefined) shas.set(Number(mark.slice(1)), sha);
  }
}

const base = shaOf(BASE);

function analyzeOne(mark: number, fast = false): CommitAnalysis {
  return analyzeCommit(
    { ...OPTIONS, cwd: root, base, fast },
    { sha: shaOf(mark), subject: SUBJECTS[mark] ?? '' },
    context,
  );
}

function analyzeRange() {
  return analyzeUpstream({ ...OPTIONS, cwd: root, base: shaOf(PLATFORM), fast: true });
}

function analyzeExplain() {
  return analyzeUpstream({ ...OPTIONS, cwd: root, base, onlySha: shaOf(MISSING) });
}

// The fork tree, blob set and subject index are the same for every commit, so
// the cases below share one context instead of rebuilding it per case.
setGitRunner(recordingRunner);
const context: AnalysisContext = createAnalysisContext(
  { ...OPTIONS, cwd: root, base },
  join(work, 'index'),
  join(work, 'change.patch'),
);

for (const mark of [MISSING, EQUIVALENT, ADAPTED, TEST, PLATFORM, RENAME, MIXED]) {
  analyzeOne(mark, false);
  analyzeOne(mark, true);
}
analyzeRange();
analyzeExplain();
setGitRunner(replayRunner);

afterAll(() => {
  setGitRunner(undefined);
  // A git child killed mid-run can still hold the directory for a moment.
  for (const dir of [work, root]) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('upstream-drift', () => {
  it('classifies a source change the fork never took as missing', () => {
    const analysis = analyzeOne(MISSING);
    expect(analysis.status).toBe('missing');
    expect(analysis.kind).toBe('source');
  });

  it('classifies a cherry-picked commit as equivalent by patch id', () => {
    const analysis = analyzeOne(EQUIVALENT);
    expect(analysis.status).toBe('equivalent');
    expect(analysis.evidence).toContain('patch-id');
  });

  it('classifies a commit the fork reworked as adapted', () => {
    expect(analyzeOne(ADAPTED).status).toBe('adapted');
  });

  it('classifies a test-only change as test-missing', () => {
    expect(analyzeOne(TEST).status).toBe('test-missing');
  });

  it('classifies a platform-only change as platform-missing', () => {
    expect(analyzeOne(PLATFORM).status).toBe('platform-missing');
  });

  it('classifies a rename the fork never took as missing and keeps the rename status', () => {
    const analysis = analyzeOne(RENAME);
    expect(analysis.status).toBe('missing');
    expect(analysis.changes[0]?.status.startsWith('R')).toBe(true);
  });

  it('keeps a source commit present when only its platform file is missing', () => {
    const analysis = analyzeOne(MIXED);
    expect(analysis.status).toBe('present');
    expect(analysis.kind).toBe('source');
    expect(analysis.evidence).toContain('platform present=0 missing=1');
  });

  it('reaches the missing verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(MISSING, true).status).toBe('missing');
  });

  it('reaches the equivalent verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(EQUIVALENT, true).status).toBe('equivalent');
  });

  it('reaches the adapted verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(ADAPTED, true).status).toBe('adapted');
  });

  it('reaches the test-missing verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(TEST, true).status).toBe('test-missing');
  });

  it('reaches the platform-missing verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(PLATFORM, true).status).toBe('platform-missing');
  });

  it('reaches the rename verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(RENAME, true).status).toBe('missing');
  });

  it('reaches the mixed verdict from blob evidence in fast mode', () => {
    expect(analyzeOne(MIXED, true).status).toBe('present');
  });

  it('analyzes every commit of a range when no sha is named', () => {
    // A range short enough to stay inside one test's budget; the point is that
    // the whole range is walked and returned oldest first.
    const result = analyzeRange();

    expect(result.analyses.map((analysis) => analysis.sha)).toEqual([
      shaOf(RENAME),
      shaOf(MIXED),
    ]);
    expect(result.analyses.map((analysis) => analysis.status)).toEqual(['missing', 'present']);
  });

  it('scopes an explain run to the one commit it names', () => {
    const only = analyzeExplain();

    expect(only.analyses).toHaveLength(1);
    expect(only.analyses[0]?.sha).toBe(shaOf(MISSING));
    expect(only.analyses[0]?.status).toBe('missing');
  });
});
