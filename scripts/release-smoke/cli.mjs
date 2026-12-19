import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { outputTail, report, resultsOf, run } from './results.mjs';

export const PACKAGE = '@moonshot-ai/kimi-code';
export const POSTINSTALL_WARNING = '[kimi-code] postinstall warning';
export const POSTINSTALL_COMMAND = 'node scripts/postinstall.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const APP = join(REPO, 'apps', 'kimi-code');
const SMOKE = join(APP, 'scripts', 'smoke.mjs');
const USAGE = 'Usage: node scripts/release-smoke/cli.mjs --work <dir outside the repository> [--global] [--previous <npm spec>] [--export-entry] [--results <file>]\n--export-entry writes TESTKIT_CLI_ENTRY to $GITHUB_ENV once the installed package passes the bundle smoke, even if a later check fails.';

export function installedPackageDir(prefix, layout, platform = process.platform) {
  const modules = layout === 'global' && platform !== 'win32' ? join(prefix, 'lib', 'node_modules') : join(prefix, 'node_modules');
  return join(modules, ...PACKAGE.split('/'));
}

export function installedBin(prefix, layout, platform = process.platform) {
  const name = platform === 'win32' ? 'kimi.cmd' : 'kimi';
  if (layout === 'local') return join(prefix, 'node_modules', '.bin', name);
  return platform === 'win32' ? join(prefix, name) : join(prefix, 'bin', name);
}

export function globalBinDir(prefix, platform = process.platform) {
  return platform === 'win32' ? prefix : join(prefix, 'bin');
}

export function isOutside(root, path) {
  const fromRoot = relative(realpathSync(root), realpathSync(path));
  return fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
}

export function withPathFirst(env, dir) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: `${dir}${delimiter}${env[key] ?? ''}` };
}

function onlyTarball(dir) {
  const tarballs = readdirSync(dir).filter((name) => name.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new Error(`Expected one .tgz in ${dir}, found ${tarballs.length}: ${tarballs.join(', ')}`);
  return join(dir, tarballs[0]);
}

function digestOf(file) {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : undefined;
}

function isolatedHome(work) {
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share') };
}

function versionCheck(title, command, args, expected, options) {
  const result = run(command, args, options);
  if (!result.ok) return { title, passed: false, note: result.note };
  const passed = result.output.includes(expected);
  return { title, passed, note: passed ? '' : `printed ${JSON.stringify(outputTail(result.output, 5))} instead of version ${expected}` };
}

export function globalInstallProblem(result) {
  if (!result.ok) return result.note;
  if (result.output.includes(POSTINSTALL_WARNING)) return `postinstall warned:\n${outputTail(result.output)}`;
  const ran = result.output.split(/\r?\n/).some(line =>
    line.trim() === `> ${POSTINSTALL_COMMAND}` || line.trim() === `npm notice run ${POSTINSTALL_COMMAND}`);
  if (!ran) return `npm did not run the postinstall:\n${outputTail(result.output)}`;
  return '';
}

function globalInstallChecks({ work, tarball, version, localEntry, previous }) {
  const prefix = join(work, 'global');
  mkdirSync(prefix, { recursive: true });
  const env = withPathFirst({ ...process.env, NODE_PATH: '', ...isolatedHome(work) }, globalBinDir(prefix));
  const installs = previous === undefined ? [] : [{ title: `global install of ${previous}`, spec: previous }];
  installs.push({ title: previous === undefined ? 'global install' : `global install over ${previous}`, spec: tarball });
  const checks = [];
  for (const install of installs) {
    const result = run('npm', ['install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', '--foreground-scripts', '--dangerously-allow-all-scripts', install.spec], { cwd: work, env });
    const note = globalInstallProblem(result);
    checks.push({ title: install.title, passed: note === '', note });
    if (!result.ok) return checks;
  }
  const globalEntry = join(installedPackageDir(prefix, 'global'), 'dist', 'main.mjs');
  const same = digestOf(globalEntry) !== undefined && digestOf(globalEntry) === digestOf(localEntry);
  checks.push({ title: 'global install holds the packed dist/main.mjs', passed: same, note: same ? '' : `${globalEntry} is missing or differs from the packed one` });
  checks.push(versionCheck('global kimi command prints the packed version', join(globalBinDir(prefix), process.platform === 'win32' ? 'kimi.cmd' : 'kimi'), ['--version'], version, { cwd: work, env }));
  return checks;
}

function packAndInstall({ work, global, previous }) {
  const checks = [];
  const packDir = join(work, 'pack');
  mkdirSync(packDir, { recursive: true });
  const packed = run('pnpm', ['pack', '--pack-destination', packDir], { cwd: APP });
  checks.push({ title: 'pnpm pack', passed: packed.ok, note: packed.note });
  if (!packed.ok) return { checks };
  const tarball = onlyTarball(packDir);
  const version = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version;
  const localPrefix = join(work, 'local');
  mkdirSync(localPrefix, { recursive: true });
  const installed = run('npm', ['install', '--prefix', localPrefix, '--no-audit', '--no-fund', tarball], { cwd: work });
  checks.push({ title: 'npm install of the packed tarball', passed: installed.ok, note: installed.note });
  if (!installed.ok) return { checks, tarball, version };
  const entry = join(installedPackageDir(localPrefix, 'local'), 'dist', 'main.mjs');
  if (!existsSync(entry)) {
    checks.push({ title: 'installed package has dist/main.mjs', passed: false, note: `${entry} is missing` });
    return { checks, tarball, version };
  }
  const smoke = run(process.execPath, [SMOKE, '--entry', entry], { cwd: work });
  checks.push({ title: 'installed package passes the bundle smoke (--version, --help, export --help, web --help)', passed: smoke.ok, note: smoke.note });
  checks.push(versionCheck('installed bin shim prints the packed version', installedBin(localPrefix, 'local'), ['--version'], version, { cwd: work }));
  if (global) checks.push(...globalInstallChecks({ work, tarball, version, localEntry: entry, previous }));
  return { checks, tarball, entry: smoke.ok ? entry : undefined, version };
}

async function main() {
  const { values } = parseArgs({
    options: {
      work: { type: 'string' },
      results: { type: 'string' },
      global: { type: 'boolean', default: false },
      previous: { type: 'string' },
      'export-entry': { type: 'boolean', default: false },
    },
  });
  if (values.work === undefined) throw new Error(USAGE);
  const work = resolve(values.work);
  mkdirSync(work, { recursive: true });
  if (!isOutside(REPO, work)) throw new Error(`${work} is inside the repository; Node would find the workspace node_modules from there`);
  const errors = [];
  let outcome = { checks: [] };
  try {
    outcome = packAndInstall({ work, global: values.global, previous: values.previous });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  for (const check of outcome.checks.filter((entry) => entry.passed)) console.log(`PASS ${check.title}`);
  const artifact = { kind: 'cli', version: outcome.version ?? null, file: outcome.tarball === undefined ? null : relative(work, outcome.tarball) };
  const results = resultsOf({ project: 'cli-package', platform: process.platform, artifact, errors, checks: outcome.checks });
  report(results, values.results);
  if (values['export-entry'] && outcome.entry !== undefined && process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TESTKIT_CLI_ENTRY=${outcome.entry}\n`);
  console.log(`${results.status === 'passed' ? 'Verified' : 'Could not verify'} ${PACKAGE}@${outcome.version ?? '?'} packed as ${outcome.tarball ?? 'nothing'}${outcome.entry === undefined ? '' : `, installed at ${outcome.entry}`}`);
  process.exitCode = results.status === 'passed' ? 0 : 1;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
