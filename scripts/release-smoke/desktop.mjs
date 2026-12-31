import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { compareCanaryVersions, parseCanaryVersion } from '../canary-release.mjs';
import { outputTail, report, resultsOf } from './results.mjs';

const USAGE = 'Usage: node scripts/release-smoke/desktop.mjs --work <dir> (--canary [--repo <owner/name>] | --installer <file> | --app <executable>) [--results <file>] [--timeout-seconds 240]';
const TAG_PREFIX = 'kimi-code-desktop@';
const ASSETS = { darwin: '*-mac-arm64.zip', win32: '*-win-x64.exe', linux: '*-linux-x86_64.AppImage' };
const LINUX_EXECUTABLES = ['kimi-code-canary', 'kimi-code'];
const LAUNCH_RECORD = /^desktop-launch-[a-z]+\.json$/;
const TRAY_MISSING = '[tray] icon not found';
const OBSERVE_MS = 5000;
const QUIT_MS = 30_000;
const POLL_MS = 250;
const PAUSE_SETTLE_MS = 500;
const PAUSE_LIMIT_MS = 250;
const PAUSE_TITLE = `main process never stops answering for ${PAUSE_LIMIT_MS} ms in the ${OBSERVE_MS / 1000} s after ui-ready`;
const WATCH_MAIN = `(() => {
  const { performance } = process.getBuiltinModule('node:perf_hooks');
  const watch = globalThis.releaseSmokeWatch = { ticks: 0, pauses: [] };
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    watch.ticks += 1;
    if (now - last >= 50) watch.pauses.push({ at: Math.round(last), ms: Math.round(now - last) });
    last = now;
  }, 10);
})()`;

export function newestCanary(releases) {
  return releases
    .filter((release) => !release.isDraft)
    .map((release) => ({ release, canary: canaryVersion(release.tagName) }))
    .filter(({ canary }) => canary !== undefined)
    .toSorted((left, right) => compareCanaryVersions(right.canary.version, left.canary.version))[0]?.release;
}

export function canaryVersion(tag) {
  const version = tag?.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length) : '';
  const parsed = parseCanaryVersion(version);
  return parsed === null ? undefined : { version, sha: parsed.commit };
}

export function assetPattern(platform) {
  const pattern = ASSETS[platform];
  if (pattern === undefined) throw new Error(`No Desktop release asset for ${platform}`);
  return pattern;
}

export function installerKind(file) {
  const kind = /\.(zip|exe|appimage)$/i.exec(file)?.[1].toLowerCase();
  if (kind === undefined) throw new Error(`Unsupported installer ${file}: expected a .zip, .exe or .AppImage`);
  return kind;
}

export function launchArgs(platform) {
  return ['--inspect=127.0.0.1:0', ...(platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])];
}

export function startupSteps(log, pid) {
  return Array.from(log.matchAll(new RegExp(`\\[m${pid}\\] \\[startup\\] (\\S+) at=`, 'g')), (match) => match[1]);
}

export function readyAt(log, pid) {
  const match = new RegExp(`\\[m${pid}\\] \\[startup\\] ui-ready at=\\+(\\d+)ms`).exec(log);
  return match === null ? undefined : Number(match[1]);
}

export function inspectorUrl(stderr) {
  return /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/m.exec(stderr)?.[1];
}

export function pauseCheck(watch, ready) {
  if (!(watch?.ticks > 0) || ready === undefined) return { passed: false, note: 'cannot tell: the main process was not watched' };
  const longest = watch.pauses.filter(({ at }) => at >= ready + PAUSE_SETTLE_MS).toSorted((left, right) => right.ms - left.ms)[0];
  if (longest === undefined || longest.ms < PAUSE_LIMIT_MS) return { passed: true, note: '' };
  return { passed: false, note: `it answered nothing for ${longest.ms} ms, ${longest.at - ready} ms after ui-ready, so clicks and typing waited too` };
}

export function explorerLaunch(log, isRunning) {
  const pid = Number(/\[m(\d+)\] \[startup\] /.exec(log)?.[1] ?? 0);
  if (pid === 0) return { pid: undefined, ok: false, exit: null, note: 'no startup step was logged' };
  const steps = startupSteps(log, pid);
  const note = `the last startup step was ${steps.at(-1) ?? 'none'}`;
  if (!isRunning(pid)) return { pid, ok: false, exit: `exited; ${note}`, note };
  return { pid, ok: steps.includes('ui-ready'), exit: null, note };
}

export function serverPort(log, pid) {
  const match = new RegExp(`\\[m${pid}\\] \\[kimi-desktop\\] embedded server listening on http://127\\.0\\.0\\.1:(\\d+)\\s`).exec(`${log}\n`);
  const port = Number(match?.[1]);
  return port > 0 && port < 65_536 ? port : undefined;
}

export function launchProblems(record, pid) {
  const problems = [];
  if (record?.pid !== pid) problems.push(`the launch record belongs to pid ${record?.pid ?? 'none'}, not ${pid}`);
  if (record?.rendererGone !== false) problems.push('the renderer process went away');
  if (record?.mainException !== false) problems.push('the main process threw an uncaught exception');
  return problems;
}

export function quitProblems(record) {
  const problems = [];
  if (record?.stage !== 'quit') problems.push(`the launch record stopped at stage ${record?.stage ?? 'none'}`);
  if (record?.cleanExit !== true) problems.push('the launch record does not mark a clean exit');
  return problems;
}

function gh(args, repo) {
  return execFileSync('gh', [...args, ...(repo === undefined ? [] : ['--repo', repo])], { encoding: 'utf8' });
}

function downloadCanary(work, repo, artifact) {
  const releases = JSON.parse(gh(['release', 'list', '--limit', '40', '--json', 'tagName,isDraft'], repo));
  const release = newestCanary(releases);
  if (release === undefined) throw new Error('none of the 40 newest releases is a Desktop canary');
  Object.assign(artifact, { file: release.tagName }, canaryVersion(release.tagName));
  return downloadRelease(release.tagName, work, repo);
}

function downloadRelease(tag, work, repo) {
  const directory = join(work, 'download');
  rmSync(directory, { recursive: true, force: true });
  gh(['release', 'download', tag, '--pattern', assetPattern(process.platform), '--dir', directory], repo);
  const files = readdirSync(directory);
  if (files.length !== 1) throw new Error(`${tag} has ${files.length} assets matching ${assetPattern(process.platform)}`);
  return join(directory, files[0]);
}

/**
 * Installs the release of a tag, or the newest canary without one, and tells where its executable is.
 * On Windows an installer first removes the version that is already installed, so the app is copied out of its
 * folder. That way two versions can be there at once.
 */
export function installRelease(work, repo, tag) {
  mkdirSync(work, { recursive: true });
  const artifact = { file: tag };
  const installer = tag === undefined ? downloadCanary(work, repo, artifact) : downloadRelease(tag, work, repo);
  const installed = install(installer, work);
  if (installerKind(installer) !== 'exe') return { tag: artifact.file, executable: installed };
  const kept = join(work, 'kept');
  cpSync(dirname(installed), kept, { recursive: true });
  return { tag: artifact.file, executable: join(kept, basename(installed)) };
}

function onlyEntry(directory, matches, what) {
  const entries = readdirSync(directory).filter(matches);
  if (entries.length !== 1) throw new Error(`expected one ${what} in ${directory}, found ${entries.length}: ${entries.join(', ')}`);
  return join(directory, entries[0]);
}

function install(installer, work) {
  const directory = join(work, 'app');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const kind = installerKind(installer);
  if (kind === 'zip') {
    execFileSync('ditto', ['-x', '-k', installer, directory]);
    const macos = join(onlyEntry(directory, (name) => name.endsWith('.app'), 'app bundle'), 'Contents', 'MacOS');
    return onlyEntry(macos, () => true, 'executable');
  }
  if (kind === 'exe') {
    execFileSync(installer, ['/S', `/D=${directory}`], { windowsVerbatimArguments: true });
    return onlyEntry(directory, (name) => /\.exe$/i.test(name) && !/^uninstall/i.test(name), 'installed executable');
  }
  chmodSync(installer, 0o755);
  execFileSync(installer, ['--appimage-extract'], { cwd: directory, stdio: 'ignore' });
  const executable = LINUX_EXECUTABLES.map((name) => join(directory, 'squashfs-root', name)).find((path) => existsSync(path));
  if (executable === undefined) throw new Error(`the AppImage holds none of ${LINUX_EXECUTABLES.join(', ')}`);
  return executable;
}

function launchEnv(home) {
  const env = { ...process.env, KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: '1', KIMI_DESKTOP_NO_SHELL_ENV: '1' };
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE']) delete env[name];
  return env;
}

function launch(executable, work, args = []) {
  const child = spawn(executable, [...launchArgs(process.platform), ...args], { env: launchEnv(join(work, 'kimi-home')), stdio: ['ignore', 'pipe', 'pipe'] });
  const app = { child, pid: child.pid, stdout: '', stderr: '', exit: null };
  for (const stream of ['stdout', 'stderr']) {
    child[stream].setEncoding('utf8');
    child[stream].on('data', (text) => {
      app[stream] += text;
      appendFileSync(join(work, `${stream}.log`), text);
    });
  }
  child.on('error', (error) => { app.exit ??= `could not start: ${error.message}`; });
  child.on('exit', (code, signal) => { app.exit ??= `exited with ${signal ?? code}`; });
  return app;
}

function exitNote(app) {
  return `the app ${app.exit}; its last stderr lines:\n${outputTail(app.stderr, 20) || '(none)'}`;
}

function readText(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function readLaunchRecord(logs) {
  const [name] = existsSync(logs) ? readdirSync(logs).filter((entry) => LAUNCH_RECORD.test(entry)) : [];
  if (name === undefined) return null;
  try {
    return JSON.parse(readFileSync(join(logs, name), 'utf8'));
  } catch {
    return null;
  }
}

async function until(app, deadline, probe) {
  let note = '';
  while (app.exit === null && Date.now() < deadline) {
    try {
      const outcome = await probe();
      if (outcome.ok) return { passed: true, note: '' };
      note = outcome.note;
    } catch (error) {
      note = error instanceof Error ? error.message : String(error);
    }
    await delay(POLL_MS);
  }
  return { passed: false, note: app.exit === null ? `timed out: ${note}` : exitNote(app) };
}

async function waitForExit(app, milliseconds) {
  const deadline = Date.now() + milliseconds;
  while (app.exit === null && Date.now() < deadline) await delay(POLL_MS);
  return app.exit !== null;
}

async function quit(app, logs) {
  if (app.exit !== null) return { passed: false, note: exitNote(app) };
  app.child.kill('SIGTERM');
  if (!await waitForExit(app, QUIT_MS)) return { passed: false, note: `still running ${QUIT_MS / 1000} s after SIGTERM` };
  const problems = quitProblems(readLaunchRecord(logs));
  return { passed: problems.length === 0, note: problems.join('; ') };
}

async function stop(app) {
  if (app.exit !== null) return true;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
  else app.child.kill('SIGKILL');
  return waitForExit(app, QUIT_MS);
}

function trayCheck(app) {
  if (!app.stdout.includes('[startup] app-ready')) return { passed: false, note: 'cannot tell: the app log did not reach its stdout, so its stderr may be lost too' };
  const missing = app.stderr.split(/\r?\n/).find((line) => line.includes(TRAY_MISSING));
  return { passed: missing === undefined, note: missing ?? '' };
}

async function evaluateInMain(app, expression) {
  const url = inspectorUrl(app.stderr);
  if (url === undefined) throw new Error('the main process opened no inspector');
  const socket = new WebSocket(url);
  try {
    return await new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error('the main process did not answer its inspector')), QUIT_MS);
      const settle = (finish) => (value) => {
        clearTimeout(timer);
        finish(value);
      };
      socket.addEventListener('error', settle(() => fail(new Error(`cannot connect to ${url}`))));
      socket.addEventListener('message', settle(({ data }) => {
        const { result, error } = JSON.parse(data);
        const problem = error?.message ?? result?.exceptionDetails?.exception?.description;
        if (problem === undefined) done(result.result.value);
        else fail(new Error(problem));
      }));
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })));
    });
  } finally {
    socket.close();
  }
}

async function reachesReady(app, log, deadline) {
  return until(app, deadline, () => {
    const steps = startupSteps(log(), app.pid);
    return { ok: steps.includes('ui-ready'), note: steps.length === 0 ? 'no startup step was logged' : `the last startup step was ${steps.at(-1)}` };
  });
}

async function watchPauses(app) {
  await evaluateInMain(app, WATCH_MAIN).catch(() => undefined);
}

async function checkPauses(app, log) {
  try {
    return pauseCheck(await evaluateInMain(app, 'globalThis.releaseSmokeWatch'), readyAt(log(), app.pid));
  } catch (error) {
    return { passed: false, note: `cannot tell: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function checkPausesAgain(app, work, timeoutMs) {
  const log = () => readText(join(work, 'kimi-home', 'logs', 'kimi-code-desktop.log'));
  const ready = await reachesReady(app, log, Date.now() + timeoutMs);
  if (!ready.passed) return ready;
  await watchPauses(app);
  await delay(OBSERVE_MS);
  return checkPauses(app, log);
}

async function checkDesktop(app, work, timeoutMs, artifact) {
  const deadline = Date.now() + timeoutMs;
  const logs = join(work, 'kimi-home', 'logs');
  const log = () => readText(join(logs, 'kimi-code-desktop.log'));
  const checks = [];
  const ready = await reachesReady(app, log, deadline);
  checks.push({ title: 'reaches ui-ready', ...ready });
  if (!ready.passed) return checks;
  await watchPauses(app);
  checks.push({ title: 'embedded server answers healthz', ...await until(app, deadline, async () => {
    const port = serverPort(log(), app.pid);
    if (port === undefined) return { ok: false, note: 'the embedded server did not log its port' };
    const body = await (await fetch(`http://127.0.0.1:${port}/api/v1/healthz`, { signal: AbortSignal.timeout(2000) })).json();
    return { ok: body?.data?.ok === true, note: `healthz answered ${JSON.stringify(body)}` };
  }) });
  await delay(OBSERVE_MS);
  checks.push({ title: PAUSE_TITLE, ...await checkPauses(app, log) });
  checks.push({ title: 'tray icon is packaged', ...trayCheck(app) });
  checks.push({ title: `no renderer crash or main process exception ${OBSERVE_MS / 1000} s after ui-ready`, ...await until(app, Date.now() + OBSERVE_MS, () => {
    const record = readLaunchRecord(logs);
    if (typeof record?.version === 'string') artifact.version ??= record.version;
    const problems = launchProblems(record, app.pid);
    return { ok: problems.length === 0, note: problems.join('; ') };
  }) });
  if (app.exit !== null) return checks;
  if (process.platform === 'win32') console.log('SKIP quits cleanly: Windows has no signal that asks the app to quit');
  else checks.push({ title: 'quits cleanly on SIGTERM', ...await quit(app, logs) });
  return checks;
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function checkExplorerLaunch(executable, work, timeoutMs) {
  const home = join(work, 'kimi-home-explorer');
  const script = join(work, 'launch.vbs');
  rmSync(home, { recursive: true, force: true });
  writeFileSync(script, 'CreateObject("WScript.Shell").Run """" & WScript.Arguments(0) & """", 1, False\r\n');
  execFileSync('wscript.exe', ['//B', '//Nologo', script, executable], { env: launchEnv(home), timeout: QUIT_MS });
  const progress = () => explorerLaunch(readText(join(home, 'logs', 'kimi-code-desktop.log')), isRunning);
  const deadline = Date.now() + timeoutMs;
  let state = progress();
  while (!state.ok && state.exit === null && Date.now() < deadline) {
    await delay(POLL_MS);
    state = progress();
  }
  const target = state.pid === undefined ? ['/IM', basename(executable)] : ['/PID', String(state.pid)];
  spawnSync('taskkill', [...target, '/T', '/F'], { stdio: 'ignore' });
  const failure = state.exit === null ? `timed out: ${state.note}` : `the app ${state.exit}`;
  return { title: 'reaches ui-ready when started without a console, as Explorer starts it', passed: state.ok, note: state.ok ? '' : failure };
}

async function main() {
  const { values } = parseArgs({
    options: {
      work: { type: 'string' },
      canary: { type: 'boolean', default: false },
      repo: { type: 'string' },
      installer: { type: 'string' },
      app: { type: 'string' },
      results: { type: 'string' },
      'timeout-seconds': { type: 'string', default: '240' },
    },
  });
  const timeoutMs = Number(values['timeout-seconds']) * 1000;
  const sources = [values.canary ? 'canary' : undefined, values.installer, values.app].filter((source) => source !== undefined);
  if (values.work === undefined || sources.length !== 1 || !(timeoutMs > 0)) throw new Error(USAGE);
  const work = resolve(values.work);
  mkdirSync(work, { recursive: true });
  const artifact = { kind: 'desktop', file: values.app ?? (values.installer === undefined ? null : basename(values.installer)), version: null, sha: null };
  const errors = [];
  let checks = [];
  let app;
  let again;
  try {
    const installer = values.canary ? downloadCanary(work, values.repo ?? process.env.GITHUB_REPOSITORY, artifact) : values.installer;
    const executable = installer === undefined ? resolve(values.app) : install(resolve(installer), work);
    app = launch(executable, work);
    checks = await checkDesktop(app, work, timeoutMs, artifact);
    const pauses = checks.find((check) => check.title === PAUSE_TITLE);
    if (pauses?.passed === false && await stop(app)) {
      console.log(`AGAIN ${PAUSE_TITLE}, with a new user data folder, because ${pauses.note}`);
      again = mkdtempSync(join(homedir(), 'kimi-desktop-smoke-'));
      app = launch(executable, again, [`--user-data-dir=${join(again, 'user-data')}`]);
      Object.assign(pauses, await checkPausesAgain(app, again, timeoutMs));
    }
    if (process.platform === 'win32' && await stop(app)) checks.push(await checkExplorerLaunch(executable, work, timeoutMs));
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (app !== undefined && !await stop(app)) errors.push(`Desktop process ${app.pid} is still running after it was killed`);
    if (again !== undefined) await rm(again, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => console.log(`left ${again} behind: it is still in use`));
  }
  for (const check of checks.filter((entry) => entry.passed)) console.log(`PASS ${check.title}`);
  const results = resultsOf({ project: 'desktop-packaged', platform: process.platform, artifact, errors, checks });
  report(results, values.results);
  console.log(`${results.status === 'passed' ? 'PASS' : 'FAIL'} Desktop ${artifact.version ?? artifact.file ?? ''}`);
  process.exitCode = results.status === 'passed' ? 0 : 1;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
