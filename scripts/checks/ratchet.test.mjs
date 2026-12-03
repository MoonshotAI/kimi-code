import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compareCounts, countFindings, exitMatchesFindings, ratchetBaseline, ratchetConfigProblems, ratchetRules, reportChanges, ruleOf, runCountCheck, trackedFiles } from './ratchet.mjs';

const OXLINT = join(import.meta.dirname, '../../node_modules/oxlint/bin/oxlint');

await test('ruleOf turns an oxlint diagnostic code into the config rule name', () => {
  assert.equal(ruleOf('typescript(no-explicit-any)'), 'typescript/no-explicit-any');
  assert.equal(ruleOf('eslint(no-empty)'), 'eslint/no-empty');
  assert.equal(ruleOf('react-hooks(exhaustive-deps)'), 'react/exhaustive-deps');
  assert.equal(ruleOf(undefined), undefined);
  assert.equal(ruleOf(''), undefined);
});

await test('ratchetRules collects the rules that a config turns on at the root and in overrides', () => {
  const rules = ratchetRules({
    rules: { 'eslint/no-empty': 'error', 'eslint/no-console': 'off' },
    overrides: [
      { rules: { 'eslint/no-console': 'error', 'vitest/valid-title': 'allow' } },
      { rules: { 'typescript/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: false }] } },
    ],
  });
  assert.deepEqual(
    rules,
    new Set(['eslint/no-console', 'eslint/no-empty', 'typescript/switch-exhaustiveness-check']),
  );
});

const UNUSED = {
  message: 'Unused oxlint-disable directive (no problems were reported).',
  severity: 'error',
  filename: 'packages/core/src/a.ts',
};

await test('countFindings counts the warnings of frozen rules per file and keeps enforced findings, unused directives and unmatched warnings apart', () => {
  const frozen = (code, filename) => ({ code, severity: 'warning', message: 'Frozen finding.', filename });
  const ENFORCED = { code: 'eslint(eqeqeq)', severity: 'error', message: 'Expected ===.', filename: 'packages/core/src/a.ts' };
  const ENFORCED_WHERE_NOT_FROZEN = { code: 'eslint(no-empty)', severity: 'error', message: 'Unexpected empty block.', filename: 'packages/core/src/a.ts' };
  const PARSE_ERROR = { severity: 'error', message: 'Unexpected token', filename: 'packages/core/src/c.ts' };
  const NOT_FROZEN = { code: 'eslint(no-var)', severity: 'warning', message: 'Unexpected var.', filename: 'packages/core/src/a.ts' };
  const NO_CODE = { severity: 'warning', message: 'Expected a semicolon.', filename: 'packages/core/src/c.ts' };
  const { counts, unused, enforced, unmatched } = countFindings(
    [
      frozen('eslint(no-empty)', 'apps/desktop/src/a.ts'),
      frozen('eslint(no-empty)', 'apps/desktop/src/a.ts'),
      frozen('eslint(no-empty)', 'apps/desktop/src/b.ts'),
      frozen('react-hooks(exhaustive-deps)', 'apps/vis/web/src/a.tsx'),
      ENFORCED,
      ENFORCED_WHERE_NOT_FROZEN,
      PARSE_ERROR,
      NOT_FROZEN,
      NO_CODE,
      UNUSED,
    ],
    new Set(['eslint/no-empty', 'react/exhaustive-deps']),
  );
  assert.deepEqual(counts, {
    'eslint/no-empty': { 'apps/desktop/src/a.ts': 2, 'apps/desktop/src/b.ts': 1 },
    'react/exhaustive-deps': { 'apps/vis/web/src/a.tsx': 1 },
  });
  assert.deepEqual(unused, [UNUSED]);
  assert.deepEqual(enforced, [ENFORCED, ENFORCED_WHERE_NOT_FROZEN, PARSE_ERROR]);
  assert.deepEqual(unmatched, [NOT_FROZEN, NO_CODE]);
});

await test('exitMatchesFindings accepts a failing exit only when an error was reported, and a clean exit only when none was', () => {
  const warning = { severity: 'warning', message: 'Frozen finding.' };
  const error = { severity: 'error', message: 'Expected ===.' };
  assert.equal(exitMatchesFindings(0, []), true);
  assert.equal(exitMatchesFindings(0, [warning]), true);
  assert.equal(exitMatchesFindings(1, [warning, error]), true);
  assert.equal(exitMatchesFindings(1, [UNUSED]), true);
  assert.equal(exitMatchesFindings(1, []), false);
  assert.equal(exitMatchesFindings(1, [warning]), false);
  assert.equal(exitMatchesFindings(null, [warning]), false);
  assert.equal(exitMatchesFindings(0, [error]), false);
});

const MAIN_CONFIG = {
  plugins: ['typescript', 'vitest'],
  ignorePatterns: ['dist/'],
  options: { typeAware: true },
  rules: { eqeqeq: 'deny', 'no-var': 'deny', 'import/extensions': ['deny', 'ignorePackages'], 'no-console': 'allow' },
  overrides: [
    { files: ['**/*.test.ts'], rules: { 'vitest/no-focused-tests': 'deny', 'no-var': 'allow' } },
    { files: ['legacy/**'], rules: { eqeqeq: 'allow', 'vitest/no-focused-tests': 'allow' } },
  ],
};

function ratchetConfig({ rules = {}, overrides = [], ...root } = {}) {
  return {
    ...structuredClone(MAIN_CONFIG),
    ...root,
    options: { ...MAIN_CONFIG.options, reportUnusedDisableDirectives: 'deny', ...root.options },
    rules: { ...MAIN_CONFIG.rules, ...rules },
    overrides: [...structuredClone(MAIN_CONFIG.overrides), ...overrides],
  };
}

await test('ratchetConfigProblems accepts a ratchet config that only adds warnings and re-enables rules where the main config turns them off', () => {
  const ratchet = ratchetConfig({
    rules: { 'prefer-const': 'warn', 'no-console': 'warn', 'no-empty': ['warn', { allowEmptyCatch: true }] },
    overrides: [
      { files: ['src/**'], rules: { 'typescript/no-explicit-any': 'warn', 'no-console': 'allow' } },
      { files: ['**/*.test.ts'], rules: { 'no-var': 'warn' } },
      { files: ['legacy/**'], rules: { eqeqeq: 'warn', 'vitest/no-focused-tests': 'warn' } },
    ],
  });
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchet), []);
});

await test('ratchetConfigProblems reports root settings that differ from the main config', () => {
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ ignorePatterns: [] })), ['ignorePatterns differs from .oxlintrc.json']);
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ plugins: ['typescript'] })), ['plugins differs from .oxlintrc.json']);
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ options: { typeAware: false } })), ['options.typeAware differs from .oxlintrc.json']);
});

await test('ratchetConfigProblems reports a root rule that turns off, downgrades or re-tunes a rule the main config enforces', () => {
  const changed = (rule) => [`${rule} is enforced by .oxlintrc.json and changed at the root`];
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ rules: { eqeqeq: 'allow' } })), changed('eqeqeq'));
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ rules: { 'no-var': 'warn' } })), changed('no-var'));
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ rules: { 'import/extensions': 'deny' } })), changed('import/extensions'));
});

await test('ratchetConfigProblems reports a frozen rule set to error, because its findings would count as enforced', () => {
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ rules: { 'prefer-const': 'deny' } })), ['prefer-const is set to error at the root']);
  assert.deepEqual(
    ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ overrides: [{ files: ['src/**'], rules: { 'prefer-const': 'deny' } }] })),
    ['override src/**: prefer-const is set to error'],
  );
});

await test('ratchetConfigProblems reports an override that touches an enforced rule outside the files where the main config turns it off', () => {
  const enforced = (scope) => [`override ${scope} is enforced by .oxlintrc.json for some of these files`];
  const withOverride = (override) => ratchetConfigProblems(MAIN_CONFIG, ratchetConfig({ overrides: [override] }));
  assert.deepEqual(withOverride({ files: ['src/**'], rules: { eqeqeq: 'allow' } }), enforced('src/**: eqeqeq'));
  assert.deepEqual(withOverride({ files: ['src/**'], rules: { eqeqeq: 'warn' } }), enforced('src/**: eqeqeq'));
  assert.deepEqual(withOverride({ files: ['legacy/**'], rules: { 'no-var': 'warn' } }), enforced('legacy/**: no-var'));
  assert.deepEqual(
    withOverride({ files: ['**/*.test.ts'], rules: { 'vitest/no-focused-tests': 'warn' } }),
    enforced('**/*.test.ts: vitest/no-focused-tests'),
  );
});

await test('ratchetConfigProblems reports a rule that a later main override enforces again for files it was turned off for', () => {
  const main = {
    rules: { eqeqeq: 'deny' },
    overrides: [
      { files: ['legacy/**'], rules: { eqeqeq: 'allow' } },
      { files: ['legacy/new/**'], rules: { eqeqeq: 'deny' } },
    ],
  };
  const ratchet = { ...main, overrides: [...main.overrides, { files: ['legacy/**'], rules: { eqeqeq: 'warn' } }] };
  assert.deepEqual(ratchetConfigProblems(main, ratchet), ['override legacy/**: eqeqeq is enforced by .oxlintrc.json for some of these files']);
});

await test('ratchetConfigProblems reports main overrides that the ratchet config changes or no longer puts first', () => {
  const reordered = ratchetConfig();
  reordered.overrides.reverse();
  const dropped = ratchetConfig();
  dropped.overrides.shift();
  const expected = ['the overrides of .oxlintrc.json no longer come first and unchanged'];
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, reordered), expected);
  assert.deepEqual(ratchetConfigProblems(MAIN_CONFIG, dropped), expected);
});

await test('oxlint reports a frozen rule as a warning only where the main config turns the rule off', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-oxlint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'main.json'), JSON.stringify({
    categories: { correctness: 'off' },
    rules: { 'eslint/eqeqeq': 'error' },
    overrides: [{ files: ['legacy/**'], rules: { 'eslint/eqeqeq': 'off' } }],
  }));
  writeFileSync(join(dir, 'ratchet.json'), JSON.stringify({
    extends: ['./main.json'],
    rules: { 'eslint/no-var': 'warn' },
    overrides: [{ files: ['legacy/**'], rules: { 'eslint/eqeqeq': 'warn' } }],
  }));
  for (const folder of ['src', 'legacy']) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, 'a.js'), 'var a = 1;\nexport const b = a == 2;\n');
  }
  let output;
  try {
    output = execFileSync(process.execPath, [OXLINT, '-c', 'ratchet.json', '--format', 'json', '.'], { cwd: dir, encoding: 'utf8' });
  } catch (error) {
    if (error.status !== 1) throw error;
    output = error.stdout;
  }
  const findings = JSON.parse(output).diagnostics.map((diagnostic) => `${diagnostic.filename} ${diagnostic.code} ${diagnostic.severity}`);
  assert.deepEqual(findings.toSorted(), [
    'legacy/a.js eslint(eqeqeq) warning',
    'legacy/a.js eslint(no-var) warning',
    'src/a.js eslint(eqeqeq) error',
    'src/a.js eslint(no-var) warning',
  ]);
});

const describeChange = (change) => `${change.kind} ${change.rule} ${change.file} ${change.from}→${change.to}`;

await test('compareCounts reports nothing when every file holds its count', () => {
  const counts = { 'eslint/no-empty': { 'a.ts': 2 } };
  assert.deepEqual(compareCounts(counts, structuredClone(counts)), []);
});

await test('compareCounts reports a file that gains findings, including a file the baseline does not list', () => {
  const changes = compareCounts(
    { 'eslint/no-empty': { 'a.ts': 2 } },
    { 'eslint/no-empty': { 'a.ts': 3, 'b.ts': 1 } },
  );
  assert.deepEqual(changes.map(describeChange), [
    'added eslint/no-empty a.ts 2→3',
    'added eslint/no-empty b.ts 0→1',
  ]);
});

await test('compareCounts reports fixed findings and rules that left the ratchet so the baseline shrinks', () => {
  const changes = compareCounts(
    { 'eslint/no-empty': { 'a.ts': 2 }, 'unicorn/no-array-sort': { 'c.ts': 1 } },
    { 'eslint/no-empty': { 'a.ts': 1 } },
  );
  assert.deepEqual(changes.map(describeChange), [
    'removed eslint/no-empty a.ts 2→1',
    'removed unicorn/no-array-sort c.ts 1→0',
  ]);
});

await test('compareCounts lists new findings before stale ones', () => {
  const changes = compareCounts(
    { 'eslint/no-empty': { 'b.ts': 1 } },
    { 'eslint/no-empty': { 'a.ts': 1 } },
  );
  assert.deepEqual(changes.map((change) => change.kind), ['added', 'removed']);
});

await test('ratchetBaseline only compares by default, refuses to raise the baseline on --update, and writes it sorted otherwise', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'baselines', 'counts.json');
  const raised = { 'eslint/no-empty': { 'b.ts': 1, 'a.ts': 2 } };
  const added = [
    { kind: 'added', rule: 'eslint/no-empty', file: 'a.ts', from: 0, to: 2 },
    { kind: 'added', rule: 'eslint/no-empty', file: 'b.ts', from: 0, to: 1 },
  ];

  assert.deepEqual(ratchetBaseline(path, raised, []), { status: 'compared', changes: added });
  assert.deepEqual(ratchetBaseline(path, raised, ['--update']), { status: 'refused', changes: added });
  assert.equal(existsSync(path), false);

  assert.equal(ratchetBaseline(path, raised, ['--update', '--allow-increase']).status, 'written');
  assert.equal(readFileSync(path, 'utf8'), `${JSON.stringify({ 'eslint/no-empty': { 'a.ts': 2, 'b.ts': 1 } }, null, 2)}\n`);

  writeFileSync(path, JSON.stringify(raised));
  const lowered = ratchetBaseline(path, { 'eslint/no-empty': { 'b.ts': 1, 'a.ts': 1 } }, ['--update']);
  assert.deepEqual(lowered, { status: 'written', changes: [{ kind: 'removed', rule: 'eslint/no-empty', file: 'a.ts', from: 2, to: 1 }] });
  assert.equal(readFileSync(path, 'utf8'), `${JSON.stringify({ 'eslint/no-empty': { 'a.ts': 1, 'b.ts': 1 } }, null, 2)}\n`);
});

await test('runCountCheck rejects unknown arguments, fails on any change, and writes the baseline only on --update', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'count-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = [];
  t.mock.method(process.stdout, 'write', (text) => output.push(text));
  t.mock.method(process.stderr, 'write', (text) => output.push(text));
  const run = (args, counts) => runCountCheck({
    name: 'demo',
    root,
    checkFile: 'scripts/checks/demo.mjs',
    baselineFile: 'baselines/demo.json',
    args,
    measure: () => counts,
    formatReport: (changes) => changes.map((change) => `${change.file}: ${change.from} → ${change.to}`),
    summary: () => 'everything frozen',
  });
  const counts = { 'demo-rule': { 'a.ts': 1 } };

  assert.equal(run(['--bogus'], counts), 2);
  assert.equal(run(['--allow-increase'], counts), 2);
  assert.equal(run([], counts), 1);
  assert.equal(run(['--update'], counts), 1);
  assert.equal(existsSync(join(root, 'baselines/demo.json')), false);
  assert.equal(run(['--update', '--allow-increase'], counts), 0);
  assert.equal(run([], counts), 0);
  assert.equal(run([], {}), 1);
  assert.equal(run(['--update'], {}), 0);

  const text = output.join('');
  assert.match(text, /✗ demo: unsupported arguments --bogus/);
  assert.match(text, /a\.ts: 0 → 1/);
  assert.match(text, /✓ demo: wrote baselines\/demo\.json/);
  assert.match(text, /✓ demo: everything frozen/);
  assert.match(text, /a\.ts: 1 → 0/);
});

await test('trackedFiles lists tracked and untracked files, skips ignored ones, and narrows to the given paths', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tracked-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'kept'));
  writeFileSync(join(root, '.gitignore'), 'ignored.ts\n');
  writeFileSync(join(root, 'top.ts'), '');
  writeFileSync(join(root, 'ignored.ts'), '');
  writeFileSync(join(root, 'kept/inner.ts'), '');
  writeFileSync(join(root, 'kept/notes.md'), '');
  execFileSync('git', ['add', 'top.ts'], { cwd: root });

  const sources = (file) => file.endsWith('.ts');
  assert.deepEqual(trackedFiles(root, sources).toSorted(), ['kept/inner.ts', 'top.ts']);
  assert.deepEqual(trackedFiles(root, sources, ['kept/']), ['kept/inner.ts']);
});

await test('reportChanges describes new findings before fixed ones and stays silent when nothing changed', () => {
  const describe = {
    added: (added) => [`added ${added.map((change) => change.file).join(',')}`],
    removed: (removed) => [`removed ${removed.map((change) => change.file).join(',')}`],
  };
  const changes = [
    { kind: 'removed', rule: 'r', file: 'b.ts', from: 2, to: 1 },
    { kind: 'added', rule: 'r', file: 'a.ts', from: 0, to: 1 },
  ];
  assert.deepEqual(reportChanges(changes, describe), ['added a.ts', 'removed b.ts']);
  assert.deepEqual(reportChanges(changes.slice(0, 1), describe), ['removed b.ts']);
  assert.deepEqual(reportChanges([], describe), []);
});
