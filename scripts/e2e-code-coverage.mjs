import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { coverageFiles, packageOf } from './unit-coverage-summary.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const SOURCE = 'e2e-code-coverage';
export const LINES_SCHEMA = 1;
export const LINES_ARTIFACT_PREFIX = 'e2e-code-coverage-lines-';
const RAW_FILE = /^coverage-.+\.json$/;
const PRODUCT_SOURCE = /^(?:apps\/vis\/[^/]+|apps\/[^/]+|packages\/[^/]+)\/src\/.+\.(?:[cm]?[jt]s|tsx|vue)$/;
const NOT_SOURCE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/;
const NOT_PRODUCT = /^packages\/(?:testkit|vite-preset)\//;
const NOT_COLLECTED = /^apps\/(?:desktop|vscode|vis)\//;
const PLAIN_SCRIPT = /\.[cm]?js$/;
const CLASSES = ['both', 'e2e_only', 'unit_only', 'neither'];
const CLASS_WORDS = { both: 'E2E 和单测都执行到', e2e_only: '只有 E2E 执行到', unit_only: '只有单测执行到', neither: '都没执行到', not_collected: 'E2E 没有采集' };
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);
const LISTED = 50;
const BASE64 = new Map('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').map((char, index) => [char, index]));

function metric(name, value, unit, kind, labels = {}) {
  return { name, value, unit, kind, baseline: null, labels };
}

const byText = (left, right) => left.localeCompare(right);

export function isProductFile(file) {
  return PRODUCT_SOURCE.test(file) && !NOT_SOURCE.test(file) && !NOT_PRODUCT.test(file);
}

export function decodeMappings(mappings) {
  const lines = [[]];
  let generated = 0;
  let source = 0;
  let line = 0;
  let column = 0;
  let fields = [];
  let value = 0;
  let shift = 0;
  const finish = () => {
    if (fields.length === 0) return;
    generated += fields[0];
    if (fields.length >= 4) {
      source += fields[1];
      line += fields[2];
      column += fields[3];
      lines.at(-1).push([generated, source, line, column]);
    }
    fields = [];
  };
  for (const char of mappings) {
    if (char === ',' || char === ';') {
      if (shift !== 0) throw new Error('source map mappings end a segment in the middle of a number');
      finish();
      if (char === ';') {
        lines.push([]);
        generated = 0;
      }
      continue;
    }
    const digit = BASE64.get(char);
    if (digit === undefined) throw new Error(`source map mappings contain ${JSON.stringify(char)}, which is not base64`);
    value += (digit % 32) * 2 ** shift;
    if (digit >= 32) {
      shift += 5;
      continue;
    }
    fields.push(value % 2 === 1 ? -(value - 1) / 2 : value / 2);
    value = 0;
    shift = 0;
  }
  if (shift !== 0) throw new Error('source map mappings end in the middle of a number');
  finish();
  return lines;
}

export function countsAt(functions, offsets) {
  const ranges = functions
    .flatMap((item) => item.ranges)
    .map((range, index) => ({ start: range.startOffset, end: range.endOffset, count: range.count, index }))
    .toSorted((left, right) => left.start - right.start || right.end - left.end || left.index - right.index);
  const order = offsets.map((_, index) => index).toSorted((left, right) => offsets[left] - offsets[right]);
  const counts = Array.from(offsets, () => 0);
  const open = [];
  let next = 0;
  for (const index of order) {
    const offset = offsets[index];
    while (next < ranges.length && ranges[next].start <= offset) {
      const range = ranges[next];
      next += 1;
      while (open.length > 0 && open.at(-1).end <= range.start) open.pop();
      open.push(range);
    }
    while (open.length > 0 && open.at(-1).end <= offset) open.pop();
    counts[index] = open.length === 0 ? 0 : open.at(-1).count;
  }
  return counts;
}

function lineStarts(lengths) {
  const starts = [];
  let offset = 0;
  for (const length of lengths) {
    starts.push(offset);
    offset += length + 1;
  }
  return starts;
}

function productPath(url, root) {
  if (url.protocol !== 'file:') return undefined;
  const file = relative(root, fileURLToPath(url)).split(sep).join('/');
  return isProductFile(file) ? file : undefined;
}

function entryOf(files, file) {
  let entry = files.get(file);
  if (entry === undefined) {
    entry = { lines: new Set(), executed: new Set(), functions: new Map() };
    files.set(file, entry);
  }
  return entry;
}

function mark(files, file, line, executed) {
  const entry = entryOf(files, file);
  entry.lines.add(line);
  if (executed) entry.executed.add(line);
}

function markFunction(files, file, key, called) {
  const entry = entryOf(files, file);
  entry.functions.set(key, entry.functions.get(key) === true || called);
}

function firstAtOrAfter(sorted, value) {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

function namedFunctions(script) {
  return (script.functions ?? []).filter((item) => item.functionName !== '' && item.ranges.length > 0).map((item) => item.ranges[0]);
}

function decodedMap(url, map, root, decoded) {
  const known = decoded.get(url);
  if (known !== undefined && known.mappings === map.mappings) return known;
  const sourceRoot = map.sourceRoot ?? '';
  const base = new URL(sourceRoot === '' || sourceRoot.endsWith('/') ? sourceRoot : `${sourceRoot}/`, url);
  const entry = { mappings: map.mappings, lines: decodeMappings(map.mappings), sources: (map.sources ?? []).map((source) => (source === null ? undefined : productPath(new URL(source, base), root))) };
  decoded.set(url, entry);
  return entry;
}

function addMapped(script, cached, root, files, decoded) {
  const { lines, sources } = decodedMap(script.url, cached.data, root, decoded);
  if (!sources.some((file) => file !== undefined)) return;
  const starts = lineStarts(cached.lineLengths);
  const offsets = [];
  const targets = [];
  for (const [line, segments] of lines.entries()) {
    if (line >= starts.length) break;
    for (const [column, source, originalLine, originalColumn] of segments) {
      if (sources[source] === undefined) continue;
      offsets.push(starts[line] + column);
      targets.push(source, originalLine + 1, originalColumn);
    }
  }
  const counts = countsAt(script.functions ?? [], offsets);
  for (const [index, count] of counts.entries()) mark(files, sources[targets[index * 3]], targets[index * 3 + 1], count > 0);
  for (const range of namedFunctions(script)) {
    const first = firstAtOrAfter(offsets, range.startOffset);
    if (first >= offsets.length || offsets[first] >= range.endOffset) continue;
    markFunction(files, sources[targets[first * 3]], `${targets[first * 3 + 1]}:${targets[first * 3 + 2]}`, range.count > 0);
  }
}

function addPlain(script, root, files, readSource) {
  const file = productPath(new URL(script.url), root);
  if (file === undefined || !PLAIN_SCRIPT.test(file)) return;
  const text = readSource(file);
  if (text === undefined) return;
  const offsets = [];
  const lines = [];
  const starts = [];
  let offset = 0;
  for (const [index, content] of text.split('\n').entries()) {
    starts.push(offset);
    const column = content.search(/\S/);
    if (column >= 0) {
      offsets.push(offset + column);
      lines.push(index + 1);
    }
    offset += content.length + 1;
  }
  const counts = countsAt(script.functions ?? [], offsets);
  for (const [index, count] of counts.entries()) mark(files, file, lines[index], count > 0);
  for (const range of namedFunctions(script)) {
    const line = firstAtOrAfter(starts, range.startOffset + 1) - 1;
    markFunction(files, file, `${line + 1}:${range.startOffset - starts[line]}`, range.count > 0);
  }
}

export function reduceProcess(document, { root, files, decoded = new Map(), readSource }) {
  const rootUrl = `${pathToFileURL(root).href}/`;
  const cache = document['source-map-cache'] ?? {};
  for (const script of document.result ?? []) {
    const url = script.url;
    if (typeof url !== 'string' || !url.startsWith(rootUrl) || url.includes('?') || url.includes('/node_modules/')) continue;
    const cached = cache[url];
    if (typeof cached?.data?.mappings === 'string' && Array.isArray(cached.lineLengths)) addMapped(script, cached, root, files, decoded);
    else addPlain(script, root, files, readSource);
  }
}

export function toRanges(numbers) {
  const ranges = [];
  for (const value of [...numbers].toSorted((left, right) => left - right)) {
    const last = ranges.at(-1);
    if (last !== undefined && value === last[1] + 1) last[1] = value;
    else ranges.push([value, value]);
  }
  return ranges;
}

export function fromRanges(ranges) {
  return ranges.flatMap(([start, end]) => Array.from({ length: end - start + 1 }, (_, index) => start + index));
}

export function emptyLines() {
  return { processes: 0, unreadable: 0, tests: { ran: 0, failed: 0 }, runsWithoutResults: 0, files: new Map() };
}

export function readLinesDocument(document) {
  if (document?.schema !== LINES_SCHEMA || typeof document.files !== 'object' || document.files === null) throw new Error(`not a schema ${LINES_SCHEMA} E2E line coverage file`);
  return {
    processes: document.processes,
    unreadable: document.unreadable,
    tests: { ran: document.tests.ran, failed: document.tests.failed },
    runsWithoutResults: document.runsWithoutResults,
    files: new Map(
      Object.entries(document.files).map(([file, entry]) => [
        file,
        { lines: new Set(fromRanges(entry.lines)), executed: new Set(fromRanges(entry.executed)), functions: new Map(entry.functions.map(([line, column, called]) => [`${line}:${column}`, called === 1])) },
      ]),
    ),
  };
}

function functionList(functions) {
  return [...functions]
    .map(([key, called]) => [...key.split(':').map(Number), called ? 1 : 0])
    .toSorted((left, right) => left[0] - right[0] || left[1] - right[1]);
}

export function linesDocument(data) {
  const files = Object.fromEntries(
    [...data.files].toSorted(([left], [right]) => byText(left, right)).map(([file, entry]) => [file, { lines: toRanges(entry.lines), executed: toRanges(entry.executed), functions: functionList(entry.functions) }]),
  );
  return { schema: LINES_SCHEMA, processes: data.processes, unreadable: data.unreadable, tests: data.tests, runsWithoutResults: data.runsWithoutResults, files };
}

export function mergeLines(target, source) {
  target.processes += source.processes;
  target.unreadable += source.unreadable;
  target.tests = { ran: target.tests.ran + source.tests.ran, failed: target.tests.failed + source.tests.failed };
  target.runsWithoutResults += source.runsWithoutResults;
  for (const [file, entry] of source.files) {
    for (const line of entry.lines) mark(target.files, file, line, entry.executed.has(line));
    for (const [key, called] of entry.functions) markFunction(target.files, file, key, called);
  }
  return target;
}

export function testCounts(results) {
  const cases = Array.isArray(results?.cases) ? results.cases : undefined;
  if (cases === undefined) return undefined;
  return { ran: cases.filter((entry) => entry.status !== 'skipped').length, failed: cases.filter((entry) => FAILED.has(entry.status)).length };
}

export function reduceRaw({ rawDir, data, root, readSource, results }) {
  const decoded = new Map();
  const read = [];
  const names = existsSync(rawDir) ? readdirSync(rawDir).filter((name) => RAW_FILE.test(name)).toSorted(byText) : [];
  for (const name of names) {
    const path = join(rawDir, name);
    read.push(path);
    let document;
    try {
      document = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      data.unreadable += 1;
      continue;
    }
    reduceProcess(document, { root, files: data.files, decoded, readSource });
    data.processes += 1;
  }
  if (results !== undefined) {
    const counts = testCounts(results);
    if (counts === undefined) data.runsWithoutResults += 1;
    else data.tests = { ran: data.tests.ran + counts.ran, failed: data.tests.failed + counts.failed };
  }
  return read;
}

function ranInE2e(entry) {
  if (entry === undefined) return false;
  return entry.functions.size > 0 ? [...entry.functions.values()].some(Boolean) : entry.executed.size > 0;
}

function ranInUnitTests(entry) {
  if (entry === undefined) return false;
  return (entry.functions?.total ?? 0) > 0 ? entry.functions.covered > 0 : entry.lines.covered > 0;
}

function classOf(unitRan, e2eRan) {
  if (unitRan) return e2eRan ? 'both' : 'unit_only';
  return e2eRan ? 'e2e_only' : 'neither';
}

export function codeCoverageReport({ jobs, unitSummary, root, commit }) {
  const e2e = jobs.filter((job) => job.data !== undefined).reduce((merged, job) => mergeLines(merged, job.data), emptyLines());
  const missing = jobs.filter((job) => !(job.data?.processes > 0)).map((job) => job.name);
  const partial = jobs.filter(job => job.partial).map(job => job.partial);
  const incomplete = jobs.filter(job => job.partial || !(job.data?.processes > 0));
  const unit = unitSummary === undefined ? undefined : new Map(coverageFiles(unitSummary, root).map((entry) => [entry.file, entry]));
  const collected = [...e2e.files].filter(([file]) => !NOT_COLLECTED.test(file));
  const lines = collected.reduce((sum, [, entry]) => sum + entry.lines.size, 0);
  const executed = collected.reduce((sum, [, entry]) => sum + entry.executed.size, 0);
  const files =
    unit === undefined
      ? []
      : [...new Set([...unit.keys(), ...e2e.files.keys()])]
          .filter(isProductFile)
          .toSorted(byText)
          .map((file) => {
            const unitEntry = unit.get(file);
            const e2eEntry = e2e.files.get(file);
            const kind = NOT_COLLECTED.test(file) ? 'not_collected' : classOf(ranInUnitTests(unitEntry), ranInE2e(e2eEntry));
            const e2eSummary = e2eEntry === undefined ? undefined : { lines: e2eEntry.lines.size, executed: e2eEntry.executed.size, functions: e2eEntry.functions.size, called: [...e2eEntry.functions.values()].filter(Boolean).length };
            return { file, package: packageOf(file), class: kind, unit: unitEntry, e2e: e2eSummary };
          });
  const packages = [...new Set(files.map((entry) => entry.package))].toSorted(byText);
  const kinds = [...CLASSES, 'not_collected'];
  const metrics = [
    metric('e2e.code_coverage.tests_ran', e2e.tests.ran, 'tests', 'count'),
    metric('e2e.code_coverage.tests_failed', e2e.tests.failed, 'tests', 'count'),
    metric('e2e.code_coverage.processes', e2e.processes, 'processes', 'count'),
    metric('e2e.code_coverage.unreadable_processes', e2e.unreadable, 'processes', 'count'),
    metric('e2e.code_coverage.jobs_missing', incomplete.length, 'jobs', 'count'),
    ...(partial.length ? [metric('e2e.code_coverage.jobs_partial', partial.length, 'jobs', 'count')] : []),
    metric('e2e.code_coverage.loaded_files', collected.length, 'files', 'count'),
    ...(lines === 0 ? [] : [metric('e2e.code_coverage.loaded_lines', executed / lines, 'ratio', 'ratio')]),
    ...(unit === undefined
      ? []
      : [
          ...kinds.map((kind) => metric('e2e.code_coverage.files', files.filter((entry) => entry.class === kind).length, 'files', 'count', { class: kind })),
          ...packages.flatMap((name) =>
            kinds
              .map((kind) => [kind, files.filter((entry) => entry.package === name && entry.class === kind).length])
              .filter(([, count]) => count > 0)
              .map(([kind, count]) => metric('e2e.code_coverage.files', count, 'files', 'count', { class: kind, package: name })),
          ),
        ]),
  ];
  return { document: { schema: 1, source: SOURCE, commit, platform: 'linux', metrics }, e2e, missing, partial, unitMissing: unit === undefined, files, packages, lines, executed, loaded: collected.length };
}

function count(files, kind, name) {
  return files.filter((entry) => entry.class === kind && (name === undefined || entry.package === name)).length;
}

export function codeCoverageMarkdown(report) {
  const { e2e, missing, files, packages } = report;
  const out = [
    '## E2E 代码覆盖（Linux；TUI、ACP 和 Web 服务端的 CLI 进程）',
    '',
    `跑了 ${e2e.tests.ran} 条用例，${e2e.tests.failed} 条没通过（插桩让产品变慢，这里只记数，E2E 通不通过以正常作业为准）；收了 ${e2e.processes} 个进程的覆盖率，${e2e.unreadable} 个没读出来。`,
  ];
  if (missing.length > 0) out.push('', `这些作业没交来覆盖数据（没跑完，或者一个产品进程都没采到），下面的「没执行到」会偏多：${missing.map((name) => `\`${name}\``).join('、')}。`);
  if (report.partial.length) {
    const batches = report.partial.map(({ job, completed, total }) => `\`${job}\` ${completed}/${total} 批`);
    out.push('', '**覆盖率不完整。** 以下作业已恢复的部分结果计入上方用例数和失败数，未采到的代码可能被误列为未执行。', '', ...batches.map(line => `- ${line}`));
  }
  if (e2e.runsWithoutResults > 0) out.push('', `有 ${e2e.runsWithoutResults} 批用例没写出结果文件，用例数会偏少。`);
  if (report.unitMissing) {
    out.push('', `这晚没拿到单测覆盖率，分不出四类；E2E 加载了 ${report.loaded} 个产品文件。`);
    return `${out.join('\n')}\n`;
  }
  out.push(
    '',
    `按文件分（文件里有函数被调用过算执行到，没有函数的文件加载过就算）：${CLASSES.map((kind) => `${CLASS_WORDS[kind]} ${count(files, kind)} 个`).join('；')}。Desktop、Web 页面、VS Code 扩展和 vis 的代码 E2E 没有采集，${count(files, 'not_collected')} 个文件只按单测算。只看缺口和趋势，不设目标。`,
    '',
    `| 包 | ${CLASSES.map((kind) => CLASS_WORDS[kind]).join(' | ')} |`,
    `|---|${CLASSES.map(() => '---').join('|')}|`,
    ...packages.filter((name) => files.some((entry) => entry.package === name && entry.class !== 'not_collected')).map((name) => `| \`${name}\` | ${CLASSES.map((kind) => count(files, kind, name)).join(' | ')} |`),
  );
  const never = files.filter((entry) => entry.class === 'neither');
  if (never.length > 0) {
    out.push('', `都没执行到的文件${never.length > LISTED ? `（前 ${LISTED} 个，完整的在 artifact \`e2e-code-coverage-report\` 的 \`classes.tsv\` 里）` : ''}：`, '', ...never.slice(0, LISTED).map((entry) => `- \`${entry.file}\``));
  }
  return `${out.join('\n')}\n`;
}

export function classList(files) {
  const rows = files.map((entry) =>
    [
      entry.file,
      entry.package,
      entry.class,
      entry.unit?.functions?.covered ?? '',
      entry.unit?.functions?.total ?? '',
      entry.unit?.lines.covered ?? '',
      entry.unit?.lines.total ?? '',
      entry.e2e?.called ?? '',
      entry.e2e?.functions ?? '',
      entry.e2e?.executed ?? '',
      entry.e2e?.lines ?? '',
    ].join('\t'),
  );
  const header = ['file', 'package', 'class', 'unit_called_functions', 'unit_functions', 'unit_covered_lines', 'unit_lines', 'e2e_called_functions', 'e2e_functions', 'e2e_executed_lines', 'e2e_lines'].join('\t');
  return `${[header, ...rows].join('\n')}\n`;
}

function writeOut(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function readSourceFrom(root) {
  return (file) => {
    try {
      return readFileSync(join(root, file), 'utf8');
    } catch {
      return undefined;
    }
  };
}

function batchStamp(job, completed, total, attempt = process.env.GITHUB_RUN_ATTEMPT) {
  if (!job || !Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || completed < 1 || completed > total) {
    throw new Error('Invalid coverage batch position');
  }
  const { GITHUB_RUN_ID: run, GITHUB_SHA: commit } = process.env;
  if (!run || !attempt || !commit) throw new Error('Missing coverage run identity');
  return { job, run, attempt, commit, completed, total };
}

function matchesBatch(stamp, expected) {
  return Object.entries(expected).every(([key, value]) => stamp?.[key] === value);
}

function reduceCommand(args) {
  const { values } = parseArgs({ args, options: {
    raw: { type: 'string' }, into: { type: 'string' }, results: { type: 'string' }, root: { type: 'string', default: ROOT },
    job: { type: 'string' }, batch: { type: 'string' }, total: { type: 'string' },
  } });
  if (values.raw === undefined || values.into === undefined) throw new Error('reduce needs --raw <NODE_V8_COVERAGE directory> and --into <lines.json>');
  const root = resolve(values.root);
  const previous = existsSync(values.into) ? JSON.parse(readFileSync(values.into, 'utf8')) : undefined;
  const progress = values.job === undefined ? undefined : batchStamp(values.job, Number(values.batch), Number(values.total));
  if (progress && (progress.completed === 1 ? previous !== undefined
    : !matchesBatch(previous?.progress, { ...progress, completed: progress.completed - 1 }))) {
    throw new Error('Coverage batches must belong to one job and run consecutively');
  }
  const data = previous === undefined ? emptyLines() : readLinesDocument(previous);
  const results = values.results === undefined ? undefined : existsSync(values.results) ? JSON.parse(readFileSync(values.results, 'utf8')) : null;
  const read = reduceRaw({ rawDir: values.raw, data, root, readSource: readSourceFrom(root), results });
  writeOut(values.into, `${JSON.stringify({ ...linesDocument(data), progress })}\n`);
  for (const path of read) rmSync(path, { force: true });
  console.log(`Reduced ${read.length} coverage files into ${values.into}: ${data.processes} processes, ${data.unreadable} unreadable, ${data.files.size} product files, ${data.tests.ran} tests ran, ${data.tests.failed} failed.`);
}

function verifyCommand(args) {
  const { values } = parseArgs({ args, options: { lines: { type: 'string' } } });
  if (values.lines === undefined) throw new Error('verify needs --lines <lines.json>');
  const document = existsSync(values.lines) ? JSON.parse(readFileSync(values.lines, 'utf8')) : undefined;
  if (document?.progress && document.progress.completed !== document.progress.total) {
    throw new Error('Incomplete coverage batch sequence');
  }
  const data = document === undefined ? undefined : readLinesDocument(document);
  if (data === undefined) throw new Error(`No product process wrote V8 coverage in this job: ${values.lines} was never written`);
  if (data.processes === 0) {
    throw new Error(
      `No product process wrote V8 coverage in this job (${data.tests.ran} tests ran, ${data.tests.failed} failed, ${data.runsWithoutResults} batches wrote no results): check that E2E_CODE_COVERAGE_DIR reaches the product processes`,
    );
  }
  console.log(`${values.lines}: ${data.processes} product processes wrote coverage.`);
}

function producerAttempts() {
  const attempts = new Map();
  const executions = new Set();
  const jobs = JSON.parse(process.env.COVERAGE_PRODUCERS || '[]');
  for (const { name, run_attempt: attempt, started_at: start, completed_at: end } of jobs.toSorted((a, b) => a.run_attempt - b.run_attempt)) {
    const match = /^E2E code coverage \((\w+)(?: (\d+)\/\d+)?\)$/.exec(name);
    if (!match || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > Number(process.env.GITHUB_RUN_ATTEMPT)) continue;
    const id = match[1].toLowerCase() + (match[2] ? '-' + match[2] : '');
    if (start && end) {
      const execution = `${id}/${start}/${end}`;
      if (executions.has(execution)) continue;
      executions.add(execution);
    }
    attempts.set(id, attempt);
  }
  return attempts;
}

function readJob(dir, name, entries, attempt) {
  const prefix = LINES_ARTIFACT_PREFIX + name;
  const start = `${prefix}-checkpoint-${process.env.GITHUB_RUN_ID}-${attempt}-`;
  const candidates = entries.flatMap(entry => {
    if (entry === prefix) return [{ entry, rank: Infinity }];
    if (entry === 'lines.json' && entries.length === 1) return [{ entry, rank: 0 }];
    if (!entry.startsWith(start)) return [];
    const parts = /^([1-9]\d*)-of-([1-9]\d*)$/.exec(entry.slice(start.length));
    if (!parts || Number(parts[1]) >= Number(parts[2])) return [];
    return [{ entry, rank: Number(parts[1]) }];
  });
  for (const { entry } of candidates.toSorted((a, b) => b.rank - a.rank)) {
    try {
      const single = entry === 'lines.json';
      const path = single ? join(dir, entry) : join(dir, entry, 'lines.json');
      const document = JSON.parse(readFileSync(path, 'utf8'));
      const { progress } = document;
      if (single && progress?.job !== name) continue;
      let partial;
      const legacyFinal = entry === prefix && progress === undefined;
      if (!legacyFinal) {
        const stamp = batchStamp(name, progress?.completed, progress?.total, attempt);
        if (!matchesBatch(progress, stamp)) throw new Error('coverage identity mismatch');
        if (stamp.completed < stamp.total) partial = stamp;
        const expected = partial ? `${start}${stamp.completed}-of-${stamp.total}` : prefix;
        if (!single && entry !== expected) throw new Error('unexpected coverage batch position');
      }
      const data = readLinesDocument(document);
      const counters = [data.processes, data.unreadable, data.tests.ran, data.tests.failed, data.runsWithoutResults];
      if (counters.some(value => !Number.isSafeInteger(value) || value < 0) || data.tests.ran < data.tests.failed) {
        throw new Error('invalid coverage counts');
      }
      return { name, data, partial };
    } catch (error) {
      console.warn(`Ignoring unusable coverage artifact ${entry}: ${error.message}`);
    }
  }
  return { name };
}

function reportCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      e2e: { type: 'string' },
      jobs: { type: 'string' },
      'unit-summary': { type: 'string' },
      root: { type: 'string', default: ROOT },
      'metrics-out': { type: 'string' },
      'list-out': { type: 'string' },
      'lines-out': { type: 'string' },
    },
  });
  if (values.e2e === undefined || values.jobs === undefined || values['metrics-out'] === undefined || values['list-out'] === undefined || values['lines-out'] === undefined) {
    throw new Error('report needs --e2e, --jobs, --metrics-out, --list-out and --lines-out');
  }
  const entries = existsSync(values.e2e) ? readdirSync(values.e2e) : [];
  const attempts = producerAttempts();
  const jobs = [...new Set(values.jobs.split(','))].map(name =>
    readJob(values.e2e, name, entries, attempts.get(name)?.toString() ?? process.env.GITHUB_RUN_ATTEMPT));
  const unitPath = values['unit-summary'];
  const unitSummary = unitPath !== undefined && existsSync(unitPath) ? JSON.parse(readFileSync(unitPath, 'utf8')) : undefined;
  const report = codeCoverageReport({ jobs, unitSummary, root: resolve(values.root), commit: process.env.GITHUB_SHA ?? '' });
  writeOut(values['metrics-out'], `${JSON.stringify(report.document)}\n`);
  writeOut(values['list-out'], classList(report.files));
  const lines = linesDocument(report.e2e);
  if (report.partial.length) lines.partial = report.partial;
  writeOut(values['lines-out'], `${JSON.stringify(lines)}\n`);
  const markdown = codeCoverageMarkdown(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
  if (report.missing.length === jobs.length) throw new Error('No E2E code coverage job handed in coverage from a product process; every coverage job failed or collected nothing');
}

function main([command, ...args]) {
  if (command === 'reduce') return reduceCommand(args);
  if (command === 'report') return reportCommand(args);
  if (command === 'verify') return verifyCommand(args);
  throw new Error('Usage: node scripts/e2e-code-coverage.mjs reduce --raw <dir> --into <lines.json> [--results <e2e-results.json>] | report --e2e <dir> --jobs <names> [--unit-summary <coverage-summary.json>] --metrics-out <file> --list-out <file> --lines-out <file> | verify --lines <lines.json>');
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
