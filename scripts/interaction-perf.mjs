import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readMetricDocuments } from './nightly-scorecard.mjs';

const groups = {
  daily: ['stream', 'terminal'],
  web: ['history', 'reading', 'background', 'recovery'],
  desktop: ['history', 'stream', 'reading', 'background', 'recovery'],
  sessions: ['long', 'editor'],
  windows: ['cost', 'stream'],
  macos: ['terminal', 'history'],
};

const weekly = ['web', 'desktop', 'sessions', 'windows', 'web', 'macos', 'sessions'];

export function interactionJobs(day, selection = 'scheduled') {
  if (!Number.isSafeInteger(day) || day < 0) throw new Error('Expected the UTC day from the E2E gate');
  const names = selection === 'scheduled' ? ['daily', weekly[day % weekly.length]] : selection === 'all' ? Object.keys(groups) : [selection];
  return names.map(name => {
    if (!Object.hasOwn(groups, name)) throw new Error(`Unknown interaction profile: ${name}`);
    return {
      name, os: name === 'windows' ? 'windows-latest' : name === 'macos' ? 'macos-15' : 'ubuntu-latest',
      browser: name !== 'sessions', desktop: name === 'desktop',
      files: groups[name].join(' '),
    };
  });
}

export function checkMeasurements(profile, commit, results, metrics, platform = process.platform) {
  const [{ files }] = interactionJobs(0, profile);
  if (!commit || results.suite !== 'perf' || results.platform !== platform || results.status !== 'passed') throw new Error('Missing or unsuccessful performance results');
  if (metrics.problems.length) throw new Error(metrics.problems.join('\n'));
  const expected = files.split(' ');
  const problems = [];
  for (const test of expected) {
    const records = results.files.filter(row => row.project === 'interaction-perf' && row.file === `${test}.perf.ts`);
    if (records.length !== 1 || records[0].skipped || records[0].failed || records[0].passed !== (test === 'background' ? 2 : 1)) problems.push(test);
  }
  const cases = expected.flatMap(name => name === 'background' ? ['agents', 'output'] : [name]);
  const lines = [];
  for (const name of cases) {
    const prefix = `interaction.${name}.`;
    const matches = metrics.documents.filter(doc => doc.source === 'perf' && doc.platform === platform && doc.commit === commit &&
      doc.metrics.some(item => item.name.startsWith(prefix)));
    if (matches.length !== 1) {
      problems.push(name);
      continue;
    }
    const rows = matches[0].metrics;
    if (name === 'cost') {
      const types = new Set(rows.filter(item => item.name === 'interaction.cost.bytes' && item.value > 0 && item.baseline > 0).map(item => item.labels.type));
      if (types.size !== 5) problems.push(name);
      lines.push(`${types.size} providers compared on ${platform}`);
      continue;
    }
    const timings = rows.filter(item => item.kind === 'wallclock' && item.name.startsWith(prefix));
    if (!timings.length) problems.push(name);
    for (const timing of timings) {
      const hits = rows.find(row => row.name === timing.name + '.hits');
      const ratio = rows.find(row => row.name === timing.name + '.ratio');
      if (!hits || !ratio || timing.baseline <= 0 || timing.value <= 0 || timing.labels.mode !== 'compare' || hits.value > 2) {
        problems.push(timing.name);
        continue;
      }
      lines.push(`${timing.name}: ${timing.baseline.toFixed(1)} → ${timing.value.toFixed(1)} ms (${ratio.value.toFixed(2)}×, ${hits.value}/4 over both limits)`);
    }
  }
  if (problems.length) throw new Error(`Missing, incomplete or suspect interaction evidence: ${problems.join(', ')}`);
  return lines;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, profile, day] = process.argv.slice(2);
  if (mode === 'plan') {
    const jobs = interactionJobs(Number(day), profile);
    appendFileSync(process.env.GITHUB_OUTPUT, `jobs=${JSON.stringify(jobs)}\n`);
  } else if (mode === 'verify') {
    const root = process.env.RUNNER_TEMP;
    const results = JSON.parse(readFileSync(join(root, 'e2e-results', 'interaction.json'), 'utf8'));
    const lines = checkMeasurements(profile, process.env.GITHUB_SHA, results, readMetricDocuments(join(root, 'nightly-metrics')));
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Performance · ${profile}\n\n- ${lines.join('\n- ')}\n`);
  } else {
    throw new Error('Expected plan or verify');
  }
}
