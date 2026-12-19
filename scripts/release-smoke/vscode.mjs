import { mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { assertVsixTarget } from '../../apps/vscode/scripts/vsix-targets.mjs';
import { report, resultsOf, run } from './results.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const EXTENSION = join(REPO, 'apps', 'vscode');
const PACKAGE_SCRIPT = join(EXTENSION, 'scripts', 'vsix-package.mjs');
const HOST_SMOKE = join(EXTENSION, 'scripts', 'extension-host-smoke.mjs');
const DOWNLOAD_FAILED = /failed to download|getaddrinfo|ECONNRESET|ETIMEDOUT|socket hang up|status code 5\d\d/i;

export function vsixTarget(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`;
  assertVsixTarget(target);
  return target;
}

export function hostSmokeOutcome(version, result) {
  const title = `extension host smoke on VS Code ${version}`;
  if (result.ok) return { check: { title, passed: true, note: '' } };
  if (version === 'stable' && DOWNLOAD_FAILED.test(result.output)) return { error: `could not download VS Code stable, so the extension was not checked on it: ${result.note}` };
  return { check: { title, passed: false, note: result.note } };
}

function checkExtension({ work, versions }) {
  const checks = [];
  const errors = [];
  const out = join(work, 'vsix');
  mkdirSync(out, { recursive: true });
  const target = vsixTarget();
  const packed = run(process.execPath, [PACKAGE_SCRIPT, '--target', target, '--out-dir', out], { cwd: EXTENSION });
  checks.push({ title: `package and verify the ${target} VSIX`, passed: packed.ok, note: packed.note });
  if (!packed.ok) return { checks, errors };
  const [vsix] = readdirSync(out).filter((name) => name.endsWith('.vsix'));
  if (vsix === undefined) return { checks, errors: [`${PACKAGE_SCRIPT} wrote no .vsix into ${out}`] };
  for (const version of versions) {
    const outcome = hostSmokeOutcome(version, run(process.execPath, [HOST_SMOKE, '--vsix', join(out, vsix), '--version', version, '--cache-path', join(work, 'vscode-cache')], { cwd: EXTENSION }));
    if (outcome.error !== undefined) errors.push(outcome.error);
    else checks.push(outcome.check);
  }
  return { checks, errors, vsix: join(out, vsix) };
}

async function main() {
  const { values } = parseArgs({ options: { work: { type: 'string' }, results: { type: 'string' }, versions: { type: 'string', default: '1.100.0,stable' } } });
  if (values.work === undefined) throw new Error('Usage: node scripts/release-smoke/vscode.mjs --work <dir> [--versions 1.100.0,stable] [--results <file>]');
  const work = resolve(values.work);
  mkdirSync(work, { recursive: true });
  const version = JSON.parse(readFileSync(join(EXTENSION, 'package.json'), 'utf8')).version;
  let outcome = { checks: [], errors: [] };
  try {
    outcome = checkExtension({ work, versions: values.versions.split(',').map((entry) => entry.trim()).filter(Boolean) });
  } catch (error) {
    outcome.errors.push(error instanceof Error ? error.message : String(error));
  }
  for (const check of outcome.checks.filter((entry) => entry.passed)) console.log(`PASS ${check.title}`);
  const artifact = { kind: 'vscode', version, file: outcome.vsix === undefined ? null : relative(work, outcome.vsix) };
  const results = resultsOf({ project: 'vscode-extension', platform: process.platform, artifact, errors: outcome.errors, checks: outcome.checks });
  report(results, values.results);
  process.exitCode = results.status === 'passed' ? 0 : 1;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
