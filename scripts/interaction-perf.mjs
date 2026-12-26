import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkMeasurements, interactionJobs } from './interaction-evidence.mjs';
import { readMetricDocuments } from './nightly-scorecard.mjs';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, profile, day] = process.argv.slice(2);
  if (mode === 'plan') {
    const jobs = interactionJobs(Number(day), profile);
    appendFileSync(process.env.GITHUB_OUTPUT, `jobs=${JSON.stringify(jobs)}\n`);
  } else if (mode === 'verify') {
    const root = process.env.RUNNER_TEMP;
    const results = JSON.parse(readFileSync(join(root, 'e2e-results', 'interaction.json'), 'utf8'));
    const [{ reference }] = interactionJobs(0, profile);
    if (process.env.REFERENCE_COMMIT !== reference) throw new Error('Unexpected interaction performance reference for ' + profile);
    const lines = checkMeasurements(profile, process.env.GITHUB_SHA, results, readMetricDocuments(join(root, 'nightly-metrics')));
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Performance · ${profile}\n\nReference: ${reference}\n\n- ${lines.join('\n- ')}\n`);
  } else {
    throw new Error('Expected plan or verify');
  }
}
