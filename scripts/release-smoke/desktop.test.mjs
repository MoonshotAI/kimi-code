import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assetPattern,
  canaryVersion,
  explorerLaunch,
  installerKind,
  launchArgs,
  launchProblems,
  newestCanary,
  quitProblems,
  serverPort,
  startupSteps,
} from './desktop.mjs';

const CANARY = 'kimi-code-desktop@1.7.0-canary.20261208135902-08327d6';

await test('newestCanary picks the highest Desktop canary version that is not a draft, as the publish guard orders them', () => {
  const newest = { tagName: CANARY, isDraft: false };
  const releases = [
    { tagName: 'kimi-code-desktop@1.8.0', isDraft: false },
    { tagName: '@moonshot-ai/kimi-code@2.10.0-canary.20261209020426-ea66aaf', isDraft: false },
    { tagName: 'kimi-code-desktop@1.9.0-canary.20261209135902-1234567', isDraft: true },
    { tagName: 'kimi-code-desktop@1.6.3-canary.20261209010000-abcdef0', isDraft: false },
    newest,
    { tagName: 'kimi-code-desktop@1.7.0-canary.20261208032407-e449759', isDraft: false },
  ];
  assert.equal(newestCanary(releases), newest);
  assert.equal(newestCanary(releases.slice(0, 3)), undefined);
  assert.equal(newestCanary([]), undefined);
});

await test('canaryVersion reads the version and commit from a Desktop canary tag only', () => {
  assert.deepEqual(canaryVersion(CANARY), { version: '1.7.0-canary.20261208135902-08327d6', sha: '08327d6' });
  for (const tag of [
    'kimi-code-desktop@1.7.0',
    '@moonshot-ai/kimi-code@1.7.0-canary.20261208135902-08327d6',
    'kimi-code-desktop@1.7.0-preview.20261208135902-08327d6',
    'kimi-code-desktop@1.7.0-canary.20261208-08327d6',
    'kimi-code-desktop@1.7.0-canary.20261208135902-08327d60000000000000000000000000000000',
    `${CANARY}-extra`,
    undefined,
  ]) assert.equal(canaryVersion(tag), undefined);
});

await test('assetPattern and installerKind match the assets a canary release carries', () => {
  assert.equal(assetPattern('darwin'), '*-mac-arm64.zip');
  assert.equal(assetPattern('win32'), '*-win-x64.exe');
  assert.equal(assetPattern('linux'), '*-linux-x86_64.AppImage');
  assert.throws(() => assetPattern('freebsd'), /No Desktop release asset for freebsd/);
  assert.equal(installerKind('/work/KimiCodeCanary-1.7.0-mac-arm64.zip'), 'zip');
  assert.equal(installerKind('KimiCodeCanary-1.7.0-win-x64.EXE'), 'exe');
  assert.equal(installerKind('KimiCodeCanary-1.7.0-linux-x86_64.AppImage'), 'appimage');
  for (const file of ['KimiCodeCanary-1.7.0-mac-arm64.zip.blockmap', 'KimiCodeCanary-1.7.0-linux-amd64.deb', 'app']) {
    assert.throws(() => installerKind(file), /Unsupported installer/);
  }
});

await test('launchArgs turns off the sandbox and the GPU on Linux only', () => {
  assert.deepEqual(launchArgs('linux'), ['--no-sandbox', '--disable-gpu']);
  assert.deepEqual(launchArgs('darwin'), []);
  assert.deepEqual(launchArgs('win32'), []);
});

await test('startupSteps and serverPort read only the lines of the launched main process', () => {
  const log = [
    '2026-12-08T14:39:04.001Z INFO [m4242] [startup] app-ready at=+100ms',
    '2026-12-08T14:39:04.002Z INFO [m42] [startup] other-process at=+101ms',
    '2026-12-08T14:39:04.003Z INFO [m42420] [startup] other-process at=+102ms',
    '2026-12-08T14:39:04.004Z INFO [m42] [kimi-desktop] embedded server listening on http://127.0.0.1:12345',
    '2026-12-08T14:39:06.001Z INFO [m4242] [kimi-desktop] embedded server listening on http://127.0.0.1:53211',
    '2026-12-08T14:39:06.002Z WARN [m4242] [startup] previous launch ended abnormally',
    '2026-12-08T14:39:07.123Z INFO [m4242] [startup] ui-ready at=+3120ms',
  ].join('\r\n');
  assert.deepEqual(startupSteps(log, 4242), ['app-ready', 'ui-ready']);
  assert.deepEqual(startupSteps(log, 9999), []);
  assert.equal(serverPort(log, 4242), 53211);
  assert.equal(serverPort(log, 42), 12345);
  assert.equal(serverPort(log, 9999), undefined);
  assert.equal(serverPort('[m4242] [kimi-desktop] embedded server listening on http://127.0.0.1:65536', 4242), undefined);
  assert.equal(serverPort('[m4242] [kimi-desktop] embedded server listening on http://0.0.0.0:53211', 4242), undefined);
});

await test('explorerLaunch finds the process in the log and fails a launch that ends before the interface is ready', () => {
  const started = [
    '2026-12-26T03:27:20.001Z INFO [m4242] [startup] app-ready at=+100ms',
    '2026-12-26T03:27:20.301Z INFO [m4242] [startup] server-start at=+302ms',
  ].join('\r\n');
  const ready = `${started}\r\n2026-12-26T03:27:22.001Z INFO [m4242] [startup] ui-ready at=+2002ms`;
  const running = (pid) => pid === 4242;
  const gone = () => false;
  const none = { pid: undefined, ok: false, exit: null, note: 'no startup step was logged' };
  assert.deepEqual(explorerLaunch('', running), none);
  assert.deepEqual(explorerLaunch('2026-12-26T03:27:20.000Z INFO [m4242] [kimi-desktop] starting', running), none);
  const waiting = { pid: 4242, ok: false, exit: null, note: 'the last startup step was server-start' };
  assert.deepEqual(explorerLaunch(started, running), waiting);
  assert.deepEqual(explorerLaunch(started, gone), { ...waiting, exit: 'exited; the last startup step was server-start' });
  assert.equal(explorerLaunch(ready, running).ok, true);
  assert.equal(explorerLaunch(ready, gone).ok, false);
});

await test('launchProblems and quitProblems name every unhealthy field of the launch record', () => {
  const healthy = { pid: 4242, rendererGone: false, mainException: false };
  assert.deepEqual(launchProblems(healthy, 4242), []);
  assert.deepEqual(launchProblems({ pid: 42, rendererGone: true, mainException: true }, 4242), [
    'the launch record belongs to pid 42, not 4242',
    'the renderer process went away',
    'the main process threw an uncaught exception',
  ]);
  assert.equal(launchProblems(null, 4242).length, 3);
  assert.deepEqual(quitProblems({ stage: 'quit', cleanExit: true }), []);
  assert.deepEqual(quitProblems({ stage: 'quitting', cleanExit: false }), [
    'the launch record stopped at stage quitting',
    'the launch record does not mark a clean exit',
  ]);
  assert.deepEqual(quitProblems(null), ['the launch record stopped at stage none', 'the launch record does not mark a clean exit']);
});
