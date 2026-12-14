import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const destination = new URL('../tests/e2e/support/shard-times.json', import.meta.url);
const groups = ['linux/desktop', 'linux/web', 'win32/desktop', 'win32/web', 'darwin/desktop', 'darwin/web'];

function median(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return Math.round((sorted[half] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
}

export function timings(records) {
  const runs = new Set();
  const files = new Map();
  const followers = { tui: [], acp: [] };
  for (const { run, results } of records) {
    if (runs.has(run.id)) throw new Error(`Repeated run ${run.id}`);
    runs.add(run.id);
    const totals = new Map();
    for (const report of results) {
      if (!report.source?.startsWith('e2e-results-') || report.source.startsWith('e2e-results-artifacts-') || report.repeatEach !== 1) continue;
      for (const { projectName, file, duration, status, repeat } of report.cases) {
        if (repeat !== 0 || !Number.isFinite(duration) || duration < 0) continue;
        const group = `${report.platform}/${projectName === 'web-insecure' ? 'web' : projectName}`;
        if (!groups.includes(group) && !['darwin/tui', 'darwin/acp'].includes(group)) continue;
        if (!files.has(file)) files.set(file, groups.map(() => []));
        if (status !== 'passed') continue;
        if (!totals.has(group)) totals.set(group, new Map());
        const bucket = totals.get(group);
        bucket.set(file, (bucket.get(file) ?? 0) + duration);
      }
    }
    for (const [name, samples] of Object.entries(followers)) {
      const group = totals.get(`darwin/${name}`);
      if (!group) throw new Error(`Missing macOS ${name} in run ${run.id}`);
      samples.push([...group.values()].reduce((sum, value) => sum + value, 0));
    }
    for (const [index, name] of groups.entries()) {
      const group = totals.get(name);
      if (!group) throw new Error(`Missing ${name} in run ${run.id}`);
      for (const [file, value] of group) {
        files.get(file)[index].push(value);
      }
    }
  }
  if (runs.size < 3) throw new Error('At least three complete runs are needed');
  return {
    runs: [...runs].toSorted((a, b) => a - b),
    groups,
    followMs: { desktop: median(followers.tui), web: median(followers.acp) },
    files: Object.fromEntries([...files.keys()].toSorted((a, b) => a < b ? -1 : a > b ? 1 : 0).map(file =>
      [file, files.get(file).map(samples => samples.length ? median(samples) : null)])),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const data = timings(process.argv.slice(2).map(path => JSON.parse(readFileSync(path, 'utf8'))));
  const rows = Object.entries(data.files).map(([file, row]) => `    ${JSON.stringify(file)}: ${JSON.stringify(row)}`);
  writeFileSync(destination, [
    '{', `  "runs": ${JSON.stringify(data.runs)},`, `  "groups": ${JSON.stringify(data.groups)},`,
    `  "followMs": ${JSON.stringify(data.followMs)},`, '  "files": {', rows.join(',\n'), '  }', '}', '',
  ].join('\n'));
}
