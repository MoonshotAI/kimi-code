import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { NPM_PATH_REPAIR } from '../../apps/kimi-code/scripts/postinstall/takeover.mjs';
import { globalBinDir, installedBin, installedPackageDir, PACKAGE } from './cli.mjs';

export const legacyCommand = '#!/usr/bin/python3\nimport sys\nfrom kimi_cli.__main__ import main\nsys.exit(main())\n';
const exec = promisify(execFile);

export function installEnvironment(home, npm) {
  const root = realpathSync(home.root);
  const prefix = join(root, 'prefix');
  const legacy = join(realpathSync(home.home), '.local', 'bin');
  const tools = join(root, 'tools');
  mkdirSync(join(legacy, 'kimi_cli'), { recursive: true });
  writeFileSync(join(legacy, 'kimi_cli', '__init__.py'), '');
  writeFileSync(join(legacy, 'kimi_cli', '__main__.py'), 'def main(): print("legacy-fixture")\n');
  for (const dir of [tools, prefix]) mkdirSync(dir);
  symlinkSync(process.execPath, join(tools, 'node'));
  symlinkSync(npm, join(tools, 'npm'));
  symlinkSync('/bin/sh', join(tools, 'sh'));
  return {
    prefix, legacy,
    env: {
      HOME: home.home, TMPDIR: home.root, LANG: 'en_US.UTF-8', NODE_PATH: '',
      PATH: [legacy, globalBinDir(prefix), tools].join(delimiter),
      KIMI_CODE_HOME: home.dataDir, KIMI_DISABLE_TELEMETRY: '1', KIMI_CODE_NO_AUTO_UPDATE: '1',
      npm_config_userconfig: join(home.home, '.npmrc'),
      npm_config_globalconfig: join(home.home, 'global.npmrc'),
      npm_config_update_notifier: 'false', npm_config_prefix: prefix, npm_config_fund: 'false', npm_config_audit: 'false',
      PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1',
    },
    cwd: home.workspace,
  };
}

function commandPath({ env, cwd }, name) {
  return execFileSync('/bin/sh', ['-c', 'command -v "$1" || :', 'sh', name], { env, cwd, encoding: 'utf8' }).trim();
}

export function resolveCommand(fixture) {
  const { prefix, legacy } = fixture;
  const found = commandPath(fixture, 'kimi');
  if (!found) return 'missing';
  const old = join(legacy, 'kimi');
  if (found === old && realpathSync(found) === old && readFileSync(old, 'utf8') === legacyCommand) return 'legacy';
  const target = join(installedPackageDir(prefix, 'global'), 'dist', 'main.mjs');
  if (found === installedBin(prefix, 'global') && realpathSync(found) === target) return 'installed';
  throw new Error('Refusing to run kimi outside the two controlled entries');
}

function versionOf(command, { cwd, env }) {
  return execFileSync(command, ['--version'], { cwd, env, encoding: 'utf8', timeout: 30000 }).trim();
}

export function legacyBackup(fixture) {
  const backup = join(fixture.legacy, 'kimi-legacy');
  const stat = lstatSync(backup, { throwIfNoEntry: false });
  if (!stat) return false;
  const found = commandPath(fixture, 'kimi-legacy');
  if (!stat.isFile() || found !== backup || readFileSync(backup, 'utf8') !== legacyCommand ||
      versionOf('kimi-legacy', fixture) !== 'legacy-fixture') {
    throw new Error('Legacy backup exists but is not the original, runnable command');
  }
  return true;
}

function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function printByName(home, fixture) {
  const { createFakeModel, fakeModelConfig, say } = await import('../../packages/testkit/src/model/index.ts');
  const { writeKimiConfig, kimiServiceStubs, KIMI_SERVICE_URL, networkGuardEnv, NETWORK_GUARD_PRELOAD, readNetworkViolations } =
    await import('../../packages/testkit/src/fixtures/index.ts');
  const model = createFakeModel();
  try {
    await model.listen();
    await writeKimiConfig(home.dataDir, fakeModelConfig(model, { type: 'openai' }));
    const prompt = 'Confirm the installed command.';
    const answer = 'The command works.';
    model.script(say(answer));
    const log = join(home.root, 'network.log');
    const { stdout } = await exec('kimi', ['-p', prompt], {
      cwd: fixture.cwd, timeout: 45000,
      env: {
        ...fixture.env, KIMI_CODE_TRUST_WORKSPACE: '1', KIMI_CODE_BASE_URL: KIMI_SERVICE_URL,
        KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0', KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
        ...networkGuardEnv(log, kimiServiceStubs()), NODE_OPTIONS: `--import=${NETWORK_GUARD_PRELOAD.href}`,
      },
    });
    model.verify();
    if ((await readNetworkViolations(log)).length || !stdout.includes(answer) ||
        model.requests('main').length !== 1 || model.requests('main')[0].userTextsSinceReply.join('') !== prompt) {
      throw new Error('The command on PATH did not complete one offline print request');
    }
  } finally {
    await model.close();
  }
}

async function installAndRepair(spec, { cwd, env }, version) {
  const script = [
    'set -e',
    'kimi --version',
    'npm install -g "$1"',
    NPM_PATH_REPAIR + ' || exit 1',
    'command -v kimi',
  ].join('\n');
  const { stdout } = await exec('/bin/bash', ['--noprofile', '--norc', '-c', script, 'bash', spec], { cwd, env, timeout: 90000 });
  const output = stdout.trim().split(/\r?\n/);
  if (output[0] !== 'legacy-fixture' || output.at(-2) !== version || output.at(-1) !== installedBin(env.npm_config_prefix, 'global')) {
    throw new Error('The original terminal did not switch from the Python launcher to the installed command');
  }
}

async function observe(row, npm, spec, reference, policy, documented) {
  const { createTestHome } = await import('../../packages/testkit/src/fixtures/index.ts');
  const home = await createTestHome('npm-command');
  try {
    const fixture = installEnvironment(home, npm);
    const { prefix, legacy, env, cwd } = fixture;
    const old = join(legacy, 'kimi');
    if (resolveCommand(fixture) !== 'missing') throw new Error('Unexpected initial PATH');
    if (reference.previous && (!row.migration || documented)) {
      row.stage = 'upgrade';
      await exec(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--no-fund', '--no-audit', `${PACKAGE}@${reference.previous}`], { cwd, env, timeout: 90000 });
      if (resolveCommand(fixture) !== 'installed' || versionOf('kimi', fixture) !== reference.previous) {
        throw new Error('The old CLI was not reachable before upgrading');
      }
      row.previousBundle = digest(join(installedPackageDir(prefix, 'global'), 'dist', 'main.mjs'));
    }
    if (row.migration) writeFileSync(old, legacyCommand, { mode: 0o755, flag: 'wx' });
    row.before = resolveCommand(fixture);
    const expected = row.migration ? 'legacy' : reference.previous ? 'installed' : 'missing';
    if (row.before !== expected) throw new Error('Unexpected PATH before installation');
    const flags = policy === 'allow' ? [`--allow-scripts=${PACKAGE}`] : policy === 'ignore' ? ['--ignore-scripts'] : [];
    row.stage = 'install';
    if (documented) await installAndRepair(spec, fixture, reference.version);
    else await exec(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--no-fund', '--no-audit', ...flags, spec], { cwd, env, timeout: 90000 });
    row.stage = 'direct';
    const entry = join(installedPackageDir(prefix, 'global'), 'dist', 'main.mjs');
    if (realpathSync(installedBin(prefix, 'global')) !== entry || digest(entry) !== reference.bundle) {
      throw new Error('Direct CLI does not match the previously installed reference');
    }
    row.direct = versionOf(installedBin(prefix, 'global'), fixture);
    if (row.direct !== reference.version) throw new Error('Direct CLI printed an unexpected version');
    row.stage = 'path';
    row.after = resolveCommand(fixture);
    if (row.after === 'missing') throw new Error('No kimi entry on PATH');
    row.byName = versionOf('kimi', fixture);
    row.backup = legacyBackup(fixture);
    if (!documented && row.migration && row.after === 'legacy' && row.byName === 'legacy-fixture' && !row.backup) {
      row.status = 'legacy-first';
      return;
    }
    if (row.migration && !documented && policy === 'ignore') throw new Error('Legacy command changed with install scripts disabled');
    if (row.after !== 'installed' || row.byName !== reference.version ||
        (row.migration && (!row.backup || existsSync(old)))) throw new Error('Wrong command or missing legacy backup');
    if (!row.migration || documented) {
      row.stage = 'print';
      await printByName(home, fixture);
    }
    row.status = 'passed';
  } finally {
    await home.remove();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    npm: { type: 'string' }, entry: { type: 'string' }, tarball: { type: 'string' }, 'check-repair': { type: 'boolean' },
    registry: { type: 'boolean' }, previous: { type: 'string' }, policy: { type: 'string', default: 'default' }, results: { type: 'string' },
  } });
  if (process.platform === 'win32' || !values.npm || !values.entry || !values.results ||
      Boolean(values.registry) === Boolean(values.tarball) || !['default', 'allow', 'ignore'].includes(values.policy)) {
    throw new Error('Use a POSIX runner with --npm <npm-cli.js> --entry <verified main.mjs> (--tarball <file> | --registry) [--previous <version>] [--policy default|allow|ignore] [--check-repair] --results <file>');
  }
  if (values.previous !== undefined && !/^\d+\.\d+\.\d+$/.test(values.previous)) {
    throw new Error('--previous requires a pinned stable version');
  }
  if (values['check-repair'] && values.policy !== 'default') throw new Error('Use the default npm policy for the documented recovery');
  const npm = realpathSync(values.npm);
  const entry = realpathSync(values.entry);
  const pkg = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8'));
  if (pkg.name !== PACKAGE || !/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Expected a stable CLI reference');
  const spec = values.registry ? `${PACKAGE}@${pkg.version}` : realpathSync(values.tarball);
  const rows = [];
  const report = {
    version: pkg.version, previous: values.previous, bundle: digest(entry), source: values.registry ? 'registry' : 'tarball',
    policy: values.policy, platform: process.platform, arch: process.arch, node: process.version,
    run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT, sha: process.env.GITHUB_SHA,
    npm: JSON.parse(readFileSync(join(dirname(npm), '..', 'package.json'), 'utf8')).version, rows,
  };
  const cases = values['check-repair'] ? ['clean', 'legacy first', 'documented recovery'] : ['clean', 'legacy first'];
  for (const name of cases) {
    const documented = name === 'documented recovery';
    const row = { migration: name !== 'clean', stage: 'setup', status: 'incomplete' };
    if (documented) report.documented = row;
    else rows.push(row);
    try {
      await observe(row, npm, spec, report, values.policy, documented);
    } catch (error) {
      row.status = 'incomplete';
      row.error = error.code ?? error.name;
      console.error(`${row.stage}: ${error.message.split('\n')[0]}`);
    }
    console.log(`npm ${report.npm}, ${name}: ${row.status} (${row.stage})`);
    if (rows.length === 2) report.rawExitCode = observationExitCode(report);
    writeFileSync(resolve(values.results), JSON.stringify(report, null, 2) + '\n');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = rows.map(row => `- ${row.migration ? 'Legacy first' : 'Clean'}: ${row.status} (${row.stage})`);
    if (report.documented) lines.push(`- Documented recovery: ${report.documented.status} (${report.documented.stage})`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### npm command resolution', ...lines, ''].join('\n'));
  }
  process.exitCode = values['check-repair'] ? verificationExitCode(report) : report.rawExitCode;
  if (report.rawExitCode === 2) console.warn('::warning::Bare npm install left the old kimi command first on PATH (raw exit 2)');
}

export function verificationExitCode({ rawExitCode, documented }) {
  if (![0, 2].includes(rawExitCode) || documented?.status !== 'passed' || documented.stage !== 'print' ||
      documented.before !== 'legacy' || documented.after !== 'installed' || !documented.backup) return 1;
  return 0;
}

export function observationExitCode({ npm, policy, rows }) {
  if (rows.length !== 2 || rows[0].migration || !rows[1].migration || rows[0].status !== 'passed') return 1;
  if (rows[1].status === 'passed') return 0;
  if (rows[1].status === 'legacy-first' && npm.startsWith('12.') && policy === 'default') return 2;
  return 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
