import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const METRICS_SCHEMA = 1;
const USAGE = 'Usage: node scripts/release-smoke/metrics.mjs --results <dir> --expect cli[,vscode][,desktop] --source <name> --out <file>';

function metric(name, value, unit, kind, labels) {
  return { name, value, unit, kind, baseline: null, labels };
}

export function smokeMetrics(results, expected) {
  return expected.flatMap((kind) => {
    const result = results.find((entry) => entry.artifact?.kind === kind);
    if (result === undefined) return [metric('artifacts.errors', 1, 'errors', 'count', { artifact: kind, reason: 'no results file' })];
    const labels = typeof result.artifact.version === 'string' ? { artifact: kind, version: result.artifact.version } : { artifact: kind };
    const failed = result.failures.length;
    return [
      metric('artifacts.checks.ran', result.ran, 'checks', 'count', labels),
      metric('artifacts.checks.failed', failed, 'checks', 'count', labels),
      ...(result.ran > 0 ? [metric('artifacts.checks.pass_rate', (result.ran - failed) / result.ran, 'ratio', 'ratio', labels)] : []),
      metric('artifacts.errors', result.errors.length, 'errors', 'count', labels),
    ];
  });
}

function parsed(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function artifactResults(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => parsed(join(dir, name)))
    .filter((results) => results?.suite === 'artifacts');
}

function main() {
  const { values } = parseArgs({
    options: {
      results: { type: 'string' },
      expect: { type: 'string' },
      source: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (values.results === undefined || values.expect === undefined || values.source === undefined || values.out === undefined) throw new Error(USAGE);
  const document = {
    schema: METRICS_SCHEMA,
    source: values.source,
    commit: process.env.GITHUB_SHA ?? '',
    platform: process.platform,
    metrics: smokeMetrics(artifactResults(values.results), values.expect.split(',')),
  };
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(document, null, 2)}\n`);
  for (const entry of document.metrics) console.log(`${entry.name} ${JSON.stringify(entry.labels)} = ${entry.value}`);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
