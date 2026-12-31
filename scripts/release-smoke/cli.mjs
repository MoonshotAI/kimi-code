import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { inspectArchive, integrityOf, stageArchive, verifyInstalled } from './cli-archive.mjs';
import { exerciseInstalled } from './cli-exercise.mjs';
import { outputTail, report, resultsOf, run } from './results.mjs';

export const PACKAGE = '@moonshot-ai/kimi-code';
export const POSTINSTALL_WARNING = '[kimi-code] postinstall warning';
export const POSTINSTALL_COMMAND = 'node scripts/postinstall.mjs';

const REPO = resolve(import.meta.dirname, '../..');
const APP = join(REPO, 'apps', 'kimi-code');
const SMOKE = join(APP, 'scripts', 'smoke.mjs');
const USAGE = 'Usage: node scripts/release-smoke/cli.mjs --work <dir outside the repository> [--tarball <file> --expected-version <version> --integrity <sha512-SRI>] [--exercise] [--global] [--previous <npm spec>] [--export-entry] [--results <file>]\n--export-entry writes TESTKIT_CLI_ENTRY to $GITHUB_ENV once the installed package passes the bundle smoke, even if a later check fails.';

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

export function prepareWorkDirectory(path) {
  const requested = resolve(path);
  mkdirSync(requested, { recursive: true });
  const work = realpathSync(requested);
  if (!isOutside(REPO, work)) throw new Error(`${work} is inside the repository; Node would find the workspace node_modules from there`);
  return work;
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

export function programDigest(entry) {
  if (!existsSync(entry)) return undefined;
  const hash = createHash('sha256').update(readFileSync(entry));
  const app = join(dirname(entry), 'app.mjs');
  if (existsSync(app)) hash.update(readFileSync(app));
  return hash.digest('hex');
}

export function installTools(work) {
  const windows = process.platform === 'win32';
  const found = windows ? run('where.exe', ['npm.cmd']) : run('/bin/sh', ['-c', 'command -v npm']);
  if (!found.ok) throw new Error(found.note);
  const npm = resolve(found.stdout.trim().split(/\r?\n/)[0]);
  const tools = join(work, 'tools');
  mkdirSync(tools);
  if (windows) {
    copyFileSync(process.execPath, join(tools, 'node.exe'));
  } else {
    symlinkSync(process.execPath, join(tools, 'node'));
    symlinkSync('/bin/sh', join(tools, 'sh'));
  }
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: work, TEMP: work, TMP: work, PATH: tools, NODE_PATH: '',
    KIMI_CODE_HOME: join(home, 'kimi-code'), KIMI_DISABLE_TELEMETRY: '1', KIMI_CODE_NO_AUTO_UPDATE: '1',
    npm_config_userconfig: join(home, '.npmrc'), npm_config_globalconfig: join(home, 'global.npmrc'),
    npm_config_update_notifier: 'false',
  };
  if (windows) {
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
      APPDATA: home, LOCALAPPDATA: home,
    });
  }
  return { npm, env };
}

function versionCheck(title, command, args, expected, options) {
  const result = run(command, args, options);
  if (!result.ok) return { title, passed: false, note: result.note };
  const passed = result.stdout.trim() === expected;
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

function globalInstallChecks({ work, tarball, version, localEntry, previous, tools }) {
  const prefix = join(work, 'global');
  mkdirSync(prefix, { recursive: true });
  const env = withPathFirst(tools.env, globalBinDir(prefix));
  const installs = previous === undefined ? [] : [{ title: `global install of ${previous}`, spec: previous }];
  installs.push({ title: previous === undefined ? 'global install' : `global install over ${previous}`, spec: tarball });
  const checks = [];
  for (const install of installs) {
    const result = run(tools.npm, ['install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', '--foreground-scripts', '--dangerously-allow-all-scripts', install.spec], { cwd: work, env });
    const note = globalInstallProblem(result);
    checks.push({ title: install.title, passed: note === '', note });
    if (!result.ok) return checks;
  }
  const globalEntry = join(installedPackageDir(prefix, 'global'), 'dist', 'main.mjs');
  const digest = programDigest(globalEntry);
  const same = digest !== undefined && digest === programDigest(localEntry);
  checks.push({ title: 'global install holds the packed program', passed: same, note: same ? '' : `${globalEntry} or the app.mjs beside it is missing or differs from the packed one` });
  checks.push(versionCheck('global kimi command prints the packed version', join(globalBinDir(prefix), process.platform === 'win32' ? 'kimi.cmd' : 'kimi'), ['--version'], version, { cwd: work, env }));
  return checks;
}

function packAndInstall({ work, global, previous, tarball: source, integrity, exercise, 'expected-version': expected }) {
  const checks = [];
  let tarball;
  const version = expected ?? JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version;
  if (source !== undefined) {
    tarball = stageArchive(resolve(source), work, integrity);
  } else {
    const packDir = join(work, 'pack');
    mkdirSync(packDir, { recursive: true });
    const packed = run('pnpm', ['pack', '--pack-destination', packDir], { cwd: APP });
    checks.push({ title: 'pnpm pack', passed: packed.ok, note: packed.note });
    if (!packed.ok) return { checks };
    tarball = onlyTarball(packDir);
  }
  const inspection = { source: source === undefined ? 'workspace' : 'archive', integrity: integrity ?? integrityOf(readFileSync(tarball)) };
  const outcome = { checks, tarball, version, inspection };
  const strict = source !== undefined || exercise;
  let archive;
  try {
    archive = inspectArchive(tarball, PACKAGE, version);
    inspection.missingIcons = archive.missingIcons;
    inspection.node = archive.node;
    inspection.contentDigest = archive.contentDigest;
  } catch (error) {
    inspection.error = error.message;
    if (strict) {
      checks.push({ title: 'packed CLI files', passed: false, note: error.message });
      return outcome;
    }
  }
  const localPrefix = join(work, 'local');
  mkdirSync(localPrefix);
  const tools = installTools(work);
  const installed = run(tools.npm, ['install', '--prefix', localPrefix, '--no-audit', '--no-fund', tarball], {
    cwd: work,
    env: tools.env,
  });
  checks.push({ title: 'npm install of the packed tarball', passed: installed.ok, note: installed.note });
  if (!installed.ok) return outcome;
  if (archive) {
    try {
      verifyInstalled(installedPackageDir(localPrefix, 'local'), archive.required);
      inspection.verified = archive.required.size;
    } catch (error) {
      inspection.error = error.message;
      if (strict) {
        checks.push({ title: 'installed CLI matches the archive', passed: false, note: error.message });
        return outcome;
      }
    }
  }
  const entry = join(installedPackageDir(localPrefix, 'local'), 'dist', 'main.mjs');
  if (!existsSync(entry)) {
    checks.push({ title: 'installed package has dist/main.mjs', passed: false, note: `${entry} is missing` });
    return outcome;
  }
  const smoke = run(process.execPath, [SMOKE, '--entry', entry], { cwd: work, env: tools.env });
  checks.push({ title: 'installed package passes the bundle smoke (--version, --help, export --help, web --help)', passed: smoke.ok, note: smoke.note });
  const installedBinCheck = versionCheck('installed bin shim prints the packed version', installedBin(localPrefix, 'local'), ['--version'], version, { cwd: work, env: tools.env });
  checks.push(installedBinCheck);
  if (smoke.ok && (!strict || (installedBinCheck.passed && !inspection.error))) {
    outcome.entry = entry;
    if (exercise) checks.push(...exerciseInstalled(work, entry));
  }
  if (global) checks.push(...globalInstallChecks({ work, tarball, version, localEntry: entry, previous, tools }));
  return outcome;
}

async function main() {
  const { values } = parseArgs({
    options: {
      work: { type: 'string' },
      tarball: { type: 'string' },
      integrity: { type: 'string' },
      'expected-version': { type: 'string' },
      exercise: { type: 'boolean', default: false },
      results: { type: 'string' },
      global: { type: 'boolean', default: false },
      previous: { type: 'string' },
      'export-entry': { type: 'boolean', default: false },
    },
  });
  if (values.work === undefined) throw new Error(USAGE);
  const work = prepareWorkDirectory(values.work);
  const errors = [];
  let outcome = { checks: [] };
  try {
    const inputs = [values.tarball, values.integrity, values['expected-version']];
    if (inputs.some(value => value !== undefined) && !inputs.every(value => value?.trim())) {
      throw new Error('Provide --tarball, --integrity and --expected-version together');
    }
    if (values.previous && !values.global) throw new Error('--previous requires --global');
    if ((values.exercise || values['export-entry']) && process.env.TESTKIT_CLI_BUILD) {
      throw new Error('Unset TESTKIT_CLI_BUILD when using an installed CLI');
    }
    outcome = packAndInstall({ ...values, work });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  for (const check of outcome.checks.filter((entry) => entry.passed)) console.log(`PASS ${check.title}`);
  const artifact = { kind: 'cli', version: outcome.version ?? null, file: outcome.tarball === undefined ? null : relative(work, outcome.tarball) };
  if (outcome.inspection) {
    artifact.inspection = outcome.inspection;
    console.log(`CLI archive ${outcome.inspection.integrity}`);
    if (outcome.inspection.node?.agreement === false) {
      console.warn(`::warning::CLI README requires Node ${outcome.inspection.node.readmeMinimum} but package.json declares ${outcome.inspection.node.engines}`);
    }
    if (outcome.inspection.error) console.warn('::warning::CLI archive inspection: ' + outcome.inspection.error);
    if (outcome.inspection.missingIcons?.length) console.warn('::warning::Missing Web icons: ' + outcome.inspection.missingIcons.join(', '));
  }
  const results = resultsOf({ project: 'cli-package', platform: process.platform, artifact, errors, checks: outcome.checks });
  report(results, values.results);
  if (values['export-entry'] && outcome.entry !== undefined && process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TESTKIT_CLI_ENTRY=${outcome.entry}\n`);
  console.log(`${results.status === 'passed' ? 'Verified' : 'Could not verify'} ${PACKAGE}@${outcome.version ?? '?'} packed as ${outcome.tarball ?? 'nothing'}${outcome.entry === undefined ? '' : `, installed at ${outcome.entry}`}`);
  process.exitCode = results.status === 'passed' ? 0 : 1;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
