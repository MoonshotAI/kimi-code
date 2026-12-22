import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

import {
  classList,
  codeCoverageMarkdown,
  codeCoverageReport,
  countsAt,
  decodeMappings,
  emptyLines,
  fromRanges,
  linesDocument,
  readLinesDocument,
  reduceProcess,
  reduceRaw,
  testCounts,
  toRanges,
} from './e2e-code-coverage.mjs';

const ROOT = '/repo';
const SCRIPT = join(import.meta.dirname, 'e2e-code-coverage.mjs');
const SOURCE_FILE = 'packages/core/src/a.ts';
const byNumber = (left, right) => left - right;

await test('splits TUI coverage across runners, samples each variant once and accounts for every shard in the report', () => {
  const { jobs } = parse(readFileSync(new URL('../.github/workflows/e2e.yml', import.meta.url), 'utf8'));
  const matrix = jobs['code-coverage'].strategy.matrix.include;
  const tui = matrix.filter((job) => job.projects === '--project=tui');
  assert.ok(tui.length > 1, 'the full TUI run and all variants exhaust a single runner’s time budget');
  const parts = tui.flatMap(({ first, last, of }) => {
    assert.equal(of, tui[0].of);
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  });
  assert.deepEqual(parts.toSorted(byNumber), Array.from({ length: tui[0].of }, (_, i) => i + 1));
  assert.deepEqual(tui.flatMap((job) => job.variants?.split(' ') ?? []).toSorted(), ['tui-dom', 'tui-kitty', 'tui-regular']);

  assert.deepEqual(matrix.filter(job => job.projects === '--project=acp').map(job => job.variants), ['acp-bare']);
  const report = jobs['code-coverage-report'].steps.find((step) => step.run?.includes('--jobs'));
  const ids = matrix.map((job) => job.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(/--jobs (\S+)/.exec(report.run)[1].split(',').toSorted(), ids.toSorted());
});

function covered(data, file) {
  const entry = data.files.get(file);
  return { lines: [...entry.lines].toSorted(byNumber), executed: [...entry.executed].toSorted(byNumber), functions: Object.fromEntries(entry.functions) };
}

function compiledScript(file, functions) {
  return {
    script: { url: `file://${ROOT}/${file}`, functions },
    cache: { lineLengths: [50, 30], data: { version: 3, sources: [`file://${ROOT}/${file}`], sourceRoot: '', names: [], mappings: 'AAAA,UACA,eACA,UACA,UACA' } },
  };
}

function processDocument(scripts) {
  return {
    result: scripts.map(({ script }) => script),
    'source-map-cache': Object.fromEntries(scripts.filter(({ cache }) => cache !== undefined).map(({ script, cache }) => [script.url, cache])),
  };
}

function loadedWithHelper(helperCount) {
  return [
    { functionName: '', ranges: [{ startOffset: 0, endOffset: 80, count: 1 }], isBlockCoverage: true },
    { functionName: '__name', ranges: [{ startOffset: 2, endOffset: 9, count: 4 }], isBlockCoverage: true },
    { functionName: 'helper', ranges: [{ startOffset: 20, endOffset: 40, count: helperCount }], isBlockCoverage: true },
  ];
}

await test('decodes base64 VLQ source map mappings into absolute segments per generated line', () => {
  assert.deepEqual(decodeMappings('AAAA,EAAE;AACA'), [
    [
      [0, 0, 0, 0],
      [2, 0, 0, 2],
    ],
    [[0, 0, 1, 2]],
  ]);
  assert.deepEqual(decodeMappings('gBAAA,DCAD'), [
    [
      [16, 0, 0, 0],
      [15, 1, 0, -1],
    ],
  ]);
  assert.deepEqual(decodeMappings('C,AAAA;;A'), [[[1, 0, 0, 0]], [], []]);
  assert.throws(() => decodeMappings('AA*A'), /not base64/);
  assert.throws(() => decodeMappings('g'), /middle of a number/);
});

await test('counts each offset by the innermost V8 range around it', () => {
  const functions = [
    { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }] },
    { ranges: [{ startOffset: 10, endOffset: 20, count: 0 }] },
    {
      ranges: [
        { startOffset: 30, endOffset: 60, count: 2 },
        { startOffset: 40, endOffset: 50, count: 0 },
      ],
    },
  ];
  assert.deepEqual(countsAt(functions, [100, 55, 5, 45, 15, 35, 70]), [0, 2, 1, 0, 0, 2, 1]);
});

await test('maps V8 ranges through the source map onto the product file, with each named function and whether it was called', () => {
  const files = new Map();
  reduceProcess(processDocument([compiledScript(SOURCE_FILE, loadedWithHelper(0))]), { root: ROOT, files, readSource: () => undefined });
  assert.deepEqual(covered({ files }, SOURCE_FILE), { lines: [1, 2, 3, 4, 5], executed: [1, 2, 5], functions: { '3:0': false } });
});

await test('resolves the sources of a source map under its source root as a directory', () => {
  const url = `file://${ROOT}/packages/core/src/generated.js`;
  const loaded = [{ functionName: '', ranges: [{ startOffset: 0, endOffset: 80, count: 1 }], isBlockCoverage: true }];
  const mapped = (sourceRoot) => {
    const files = new Map();
    const cache = { lineLengths: [50, 30], data: { version: 3, sources: ['a.ts'], sourceRoot, names: [], mappings: 'AAAA,UACA' } };
    reduceProcess(processDocument([{ script: { url, functions: loaded }, cache }]), { root: ROOT, files, readSource: () => undefined });
    return [...files.keys()];
  };
  assert.deepEqual(mapped('nested'), ['packages/core/src/nested/a.ts']);
  assert.deepEqual(mapped('nested/'), ['packages/core/src/nested/a.ts']);
  assert.deepEqual(mapped(''), ['packages/core/src/a.ts']);
});

await test('leaves out dependencies, test infrastructure, raw text modules and files outside the repository', () => {
  const files = new Map();
  const outside = ['node_modules/zod/index.js', 'packages/testkit/src/fixtures/network-preload.ts', 'packages/core/src/a.test.ts', 'build/raw-text-loader.mjs'];
  const scripts = [
    ...outside.map((file) => compiledScript(file, loadedWithHelper(1))),
    { script: { url: `file://${ROOT}/packages/agent-core-v2/src/prompt.md?raw`, functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: 10, count: 1 }], isBlockCoverage: true }] } },
    { script: { url: 'file:///elsewhere/packages/core/src/a.ts', functions: [] } },
    { script: { url: 'node:internal/bootstrap/realm', functions: [] } },
  ];
  reduceProcess(processDocument(scripts), { root: ROOT, files, readSource: () => 'unused' });
  assert.deepEqual([...files.keys()], []);
});

await test('reads a product script that has no source map line by line from the file itself', () => {
  const files = new Map();
  const text = 'export const a = 1;\n\nexport function b() {\n  return a;\n}\n';
  const script = {
    url: `file://${ROOT}/packages/core/src/plain.mjs`,
    functions: [
      { functionName: '', ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] },
      { functionName: 'b', ranges: [{ startOffset: text.indexOf('function'), endOffset: text.lastIndexOf('}') + 1, count: 0 }] },
    ],
  };
  reduceProcess({ result: [script] }, { root: ROOT, files, readSource: (file) => (file === 'packages/core/src/plain.mjs' ? text : undefined) });
  assert.deepEqual(covered({ files }, 'packages/core/src/plain.mjs'), { lines: [1, 3, 4, 5], executed: [1, 3], functions: { '3:7': false } });
});

await test('keeps a line or function covered when any process ran it, counts unreadable files, and adds the case counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-code-coverage-'));
  try {
    writeFileSync(join(dir, 'coverage-1-1-0.json'), JSON.stringify(processDocument([compiledScript(SOURCE_FILE, loadedWithHelper(0))])));
    writeFileSync(join(dir, 'coverage-2-1-0.json'), JSON.stringify(processDocument([compiledScript(SOURCE_FILE, loadedWithHelper(3))])));
    writeFileSync(join(dir, 'coverage-3-1-0.json'), '{"result": [');
    writeFileSync(join(dir, 'notes.txt'), 'not coverage');
    const data = emptyLines();
    const results = { cases: [{ status: 'passed' }, { status: 'timedOut' }, { status: 'skipped' }] };
    const read = reduceRaw({ rawDir: dir, data, root: ROOT, readSource: () => undefined, results });
    assert.deepEqual(
      read.map((path) => path.slice(dir.length + 1)),
      ['coverage-1-1-0.json', 'coverage-2-1-0.json', 'coverage-3-1-0.json'],
    );
    assert.equal(data.processes, 2);
    assert.equal(data.unreadable, 1);
    assert.deepEqual(data.tests, { ran: 2, failed: 1 });
    assert.deepEqual(covered(data, SOURCE_FILE), { lines: [1, 2, 3, 4, 5], executed: [1, 2, 3, 4, 5], functions: { '3:0': true } });
    reduceRaw({ rawDir: join(dir, 'missing'), data, root: ROOT, readSource: () => undefined, results: null });
    assert.equal(data.runsWithoutResults, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('stores line sets as ranges and functions as triples, and reads them back unchanged', () => {
  assert.deepEqual(toRanges(new Set([7, 1, 2, 3, 5])), [
    [1, 3],
    [5, 5],
    [7, 7],
  ]);
  assert.deepEqual(
    fromRanges([
      [1, 3],
      [5, 5],
    ]),
    [1, 2, 3, 5],
  );
  const data = emptyLines();
  reduceProcess(processDocument([compiledScript(SOURCE_FILE, loadedWithHelper(0))]), { root: ROOT, files: data.files, readSource: () => undefined });
  const document = JSON.parse(JSON.stringify(linesDocument(data)));
  assert.deepEqual(document.files[SOURCE_FILE], {
    lines: [[1, 5]],
    executed: [
      [1, 2],
      [5, 5],
    ],
    functions: [[3, 0, 0]],
  });
  assert.deepEqual(covered(readLinesDocument(document), SOURCE_FILE), covered(data, SOURCE_FILE));
  assert.throws(() => readLinesDocument({ schema: 2, files: {} }), /schema 1/);
});

function jobData(files) {
  const data = emptyLines();
  data.processes = 1;
  data.tests = { ran: 2, failed: 0 };
  for (const [file, called] of Object.entries(files)) data.files.set(file, { lines: new Set([1, 2]), executed: new Set([1]), functions: new Map([['2:2', called]]) });
  return data;
}

function unitFile(lines, functions) {
  return { lines: { total: lines[0], covered: lines[1] }, functions: { total: functions[0], covered: functions[1] } };
}

const UNIT_SUMMARY = {
  total: unitFile([31, 13], [10, 3]),
  [`${ROOT}/packages/core/src/a.ts`]: unitFile([10, 5], [2, 1]),
  [`${ROOT}/packages/core/src/b.ts`]: unitFile([4, 0], [1, 0]),
  [`${ROOT}/packages/core/src/c.ts`]: unitFile([3, 2], [1, 1]),
  [`${ROOT}/packages/core/src/d.ts`]: unitFile([3, 0], [1, 0]),
  [`${ROOT}/packages/core/src/e.ts`]: unitFile([3, 0], [1, 0]),
  [`${ROOT}/packages/core/src/f.ts`]: unitFile([3, 2], [2, 0]),
  [`${ROOT}/packages/core/src/g.ts`]: unitFile([2, 2], [0, 0]),
  [`${ROOT}/packages/core/src/types.ts`]: unitFile([0, 0], [0, 0]),
  [`${ROOT}/apps/desktop/packages/app-core/src/button.ts`]: unitFile([3, 0], [1, 0]),
  [`${ROOT}/packages/testkit/src/model.ts`]: unitFile([3, 3], [1, 1]),
};

const JOBS = () => [
  {
    name: 'tui',
    data: jobData({ 'packages/core/src/a.ts': true, 'packages/core/src/b.ts': true, 'packages/core/src/e.ts': true, 'packages/core/src/f.ts': false, 'apps/desktop/packages/app-core/src/button.ts': true }),
  },
  { name: 'acp', data: jobData({ 'packages/core/src/b.ts': true }) },
];

function classes(report) {
  return Object.fromEntries(report.files.map((entry) => [entry.file, entry.class]));
}

function classCount(report, kind) {
  return report.document.metrics.find((entry) => entry.name === 'e2e.code_coverage.files' && entry.labels.class === kind && entry.labels.package === undefined).value;
}

await test('sorts every product file by whether E2E and the unit tests called a function in it, and leaves out what E2E does not collect', () => {
  const report = codeCoverageReport({ jobs: JOBS(), unitSummary: UNIT_SUMMARY, root: ROOT, commit: 'abc' });
  assert.deepEqual(classes(report), {
    'apps/desktop/packages/app-core/src/button.ts': 'not_collected',
    'packages/core/src/a.ts': 'both',
    'packages/core/src/b.ts': 'e2e_only',
    'packages/core/src/c.ts': 'unit_only',
    'packages/core/src/d.ts': 'neither',
    'packages/core/src/e.ts': 'e2e_only',
    'packages/core/src/f.ts': 'neither',
    'packages/core/src/g.ts': 'unit_only',
  });
  assert.equal(report.document.source, 'e2e-code-coverage');
  assert.equal(classCount(report, 'neither'), 2);
  assert.ok(report.document.metrics.some((entry) => entry.name === 'e2e.code_coverage.files' && entry.labels.package === 'packages/core' && entry.labels.class === 'e2e_only' && entry.value === 2));
  assert.equal(report.document.metrics.find((entry) => entry.name === 'e2e.code_coverage.loaded_lines').value, 0.5);
  assert.equal(report.document.metrics.find((entry) => entry.name === 'e2e.code_coverage.loaded_files').value, 4);
  assert.match(classList(report.files), /^packages\/core\/src\/f\.ts\tpackages\/core\tneither\t0\t2\t2\t3\t0\t1\t1\t2$/m);
});

await test('moves the files only a missing job called into to the unexecuted classes and names the job', () => {
  const [tui, acp] = JOBS();
  const report = codeCoverageReport({ jobs: [{ name: tui.name }, acp], unitSummary: UNIT_SUMMARY, root: ROOT, commit: 'abc' });
  assert.equal(classes(report)['packages/core/src/a.ts'], 'unit_only');
  assert.equal(classes(report)['packages/core/src/b.ts'], 'e2e_only');
  assert.equal(classes(report)['packages/core/src/e.ts'], 'neither');
  assert.deepEqual(report.missing, ['tui']);
  assert.equal(report.document.metrics.find((entry) => entry.name === 'e2e.code_coverage.jobs_missing').value, 1);
  assert.match(codeCoverageMarkdown(report), /这些作业没交来覆盖数据（没跑完，或者一个产品进程都没采到），下面的「没执行到」会偏多：`tui`。/);
});

await test('counts a job whose lines hold no product process as missing, keeping its case counts', () => {
  const [tui, acp] = JOBS();
  const empty = emptyLines();
  empty.tests = { ran: 3, failed: 3 };
  const report = codeCoverageReport({ jobs: [{ name: tui.name, data: empty }, acp], unitSummary: UNIT_SUMMARY, root: ROOT, commit: 'abc' });
  assert.deepEqual(report.missing, ['tui']);
  assert.equal(classes(report)['packages/core/src/e.ts'], 'neither');
  assert.deepEqual(report.e2e.tests, { ran: 5, failed: 3 });
  assert.equal(report.document.metrics.find((entry) => entry.name === 'e2e.code_coverage.jobs_missing').value, 1);
});

await test('writes the classes per package and the files nothing executed', () => {
  const markdown = codeCoverageMarkdown(codeCoverageReport({ jobs: JOBS(), unitSummary: UNIT_SUMMARY, root: ROOT, commit: 'abc' }));
  assert.match(markdown, /E2E 和单测都执行到 1 个；只有 E2E 执行到 2 个；只有单测执行到 2 个；都没执行到 2 个。/);
  assert.match(markdown, /1 个文件只按单测算/);
  assert.match(markdown, /\| `packages\/core` \| 1 \| 2 \| 2 \| 2 \|/);
  assert.doesNotMatch(markdown, /packages\/app-core` \|/);
  assert.match(markdown, /都没执行到的文件：\n\n- `packages\/core\/src\/d\.ts`\n- `packages\/core\/src\/f\.ts`/);
});

await test('reports only what E2E loaded when the unit coverage of the night is missing', () => {
  const report = codeCoverageReport({ jobs: JOBS(), unitSummary: undefined, root: ROOT, commit: 'abc' });
  assert.deepEqual(report.files, []);
  assert.equal(
    report.document.metrics.some((entry) => entry.name === 'e2e.code_coverage.files'),
    false,
  );
  assert.match(codeCoverageMarkdown(report), /这晚没拿到单测覆盖率，分不出四类；E2E 加载了 4 个产品文件。/);
});

await test('counts the cases that ran and failed in a results file, and nothing in a file without cases', () => {
  assert.deepEqual(testCounts({ cases: [{ status: 'passed' }, { status: 'failed' }, { status: 'interrupted' }, { status: 'skipped' }] }), { ran: 3, failed: 2 });
  assert.equal(testCounts({ failures: [] }), undefined);
});

function writeLines(dir, name, data) {
  mkdirSync(join(dir, `e2e-code-coverage-lines-${name}`), { recursive: true });
  const path = join(dir, `e2e-code-coverage-lines-${name}`, 'lines.json');
  writeFileSync(path, JSON.stringify(linesDocument(data)));
  return path;
}

await test('fails a coverage job that collected no product process, and a report that got coverage from no job', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-code-coverage-'));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  try {
    const empty = emptyLines();
    empty.tests = { ran: 4, failed: 1 };
    const emptyPath = writeLines(dir, 'tui', empty);
    const verified = run('verify', '--lines', emptyPath);
    assert.equal(verified.status, 1);
    assert.match(verified.stderr, /No product process wrote V8 coverage in this job \(4 tests ran, 1 failed, 0 batches wrote no results\)/);
    assert.equal(run('verify', '--lines', join(dir, 'absent.json')).status, 1);
    assert.equal(run('verify', '--lines', writeLines(dir, 'acp', jobData({ 'packages/core/src/a.ts': true }))).status, 0);
    const outputs = ['--metrics-out', join(dir, 'out/metrics.json'), '--list-out', join(dir, 'out/classes.tsv'), '--lines-out', join(dir, 'out/lines.json')];
    rmSync(join(dir, 'e2e-code-coverage-lines-acp'), { recursive: true });
    const onlyEmpty = run('report', '--e2e', dir, '--jobs', 'tui,acp', ...outputs);
    assert.equal(onlyEmpty.status, 1);
    assert.match(onlyEmpty.stderr, /No E2E code coverage job handed in coverage from a product process/);
    writeLines(dir, 'acp', jobData({ 'packages/core/src/a.ts': true }));
    assert.equal(run('report', '--e2e', dir, '--jobs', 'tui,acp', ...outputs).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
