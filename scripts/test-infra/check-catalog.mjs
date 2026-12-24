import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { main } from '../e2e-catalog.mjs';
import { targetProblems } from '../e2e-targets.mjs';
import { expectedCases, smokeProblems } from './plan.mjs';

const dir = mkdtempSync(join(tmpdir(), 'test-infra-catalog-'));
try {
  const out = join(dir, 'catalog.json');
  if (main(['--out', out]) !== 0) throw new Error('Playwright discovery failed');
  const catalog = JSON.parse(readFileSync(out, 'utf8'));
  const { expected, combinations, problems } = expectedCases(catalog);
  problems.push(...targetProblems(catalog), ...smokeProblems(catalog));
  const planned = new Set(catalog.reports.flatMap(report => report.projects));
  for (const { name } of catalog.projects) {
    if (!planned.has(name)) problems.push(`No nightly job covers project ${name}`);
  }
  if (problems.length || !combinations) throw new Error(`Invalid E2E plan: ${problems.join('\n') || 'no positive/negative pairs'}`);
  const counts = Object.groupBy([...expected.values()], kind => kind);
  const lines = ['### Nightly plan (discovery only)', '', `${catalog.reports.length} reports, ${combinations} action/platform/project combinations with both positive and negative cases.`, ''];
  for (const [kind, values] of Object.entries(counts)) lines.push(`- ${kind}: ${values.length} planned executions`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
