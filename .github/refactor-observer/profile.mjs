import { appendFileSync, existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const dir = process.env.E2E_CODE_COVERAGE_DIR;
const root = process.cwd();
const read = path => readFileSync(path, 'utf8');
const { emptyLines, reduceRaw, toRanges } = await import(pathToFileURL(join(root, 'scripts/e2e-code-coverage.mjs')));
const sha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim();
if (sha !== process.env.TREE) throw new Error('Unexpected checkout');
const report = JSON.parse(read(join(dir, 'report.json')));
const order = read(join(dir, 'order.jsonl')).trim().split('\n').map(line => JSON.parse(line));
const key = (file, project, title) => JSON.stringify([file, project, title]);
const lookup = new Map(order.map(e => [key(e.file, e.project, e.title), e]));
const extra = readdirSync(dir).filter(name => /^coverage-.+\.json$/.test(name));
if (lookup.size !== order.length || extra.length || report.errors.length) throw new Error('Incomplete coverage boundaries');
const known = new Set();
let processes = 0;
let passed = 0;
for (const suite of report.suites) {
  if (suite.suites?.length || !suite.file.startsWith('scenarios/')) throw new Error('Unexpected suite');
  for (const spec of suite.specs) {
    for (const test of spec.tests) {
      const [result] = test.results;
      const id = key(suite.file, test.projectName, spec.title);
      const event = lookup.get(id);
      if (!event || test.results.length !== 1 || result.status !== event.status || result.duration !== event.ms || known.has(id)) throw new Error('Case mismatch');
      known.add(id);
      const rawDir = join(dir, event.slot);
      const data = emptyLines();
      const raw = reduceRaw({ rawDir, data, root, readSource: file => existsSync(file) ? read(file) : undefined });
      const files = Object.fromEntries([...data.files].map(([p, f]) => [p, [toRanges(f.lines), toRanges(f.executed)]]));
      const row = { sha, file: suite.file, project: test.projectName, status: result.status, ms: result.duration,
        processes: data.processes, unreadable: data.unreadable, files };
      processes += data.processes;
      passed += Number(result.status === 'passed');
      appendFileSync(join(dir, 'cases.jsonl'), JSON.stringify(row)+'\n');
      for (const file of raw) unlinkSync(file);
    }
  }
}
if (lookup.size !== known.size || !processes || report.stats.expected !== passed) throw new Error('Missing results');
const summary = { sha, count: known.size, passed, processes, stats: report.stats };
console.log(summary);
appendFileSync(process.env.GITHUB_STEP_SUMMARY, JSON.stringify(summary)+'\n');
