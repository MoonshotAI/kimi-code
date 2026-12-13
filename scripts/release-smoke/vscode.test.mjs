import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hostSmokeOutcome, vsixTarget } from './vscode.mjs';

await test('packs the VSIX target of the system the check runs on', () => {
  assert.equal(vsixTarget('linux', 'x64'), 'linux-x64');
  assert.equal(vsixTarget('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(vsixTarget('win32', 'x64'), 'win32-x64');
  assert.throws(() => vsixTarget('freebsd', 'x64'), /Unknown VSIX target "freebsd-x64"/);
  assert.throws(() => vsixTarget('linux', 'ia32'), /Unknown VSIX target "linux-ia32"/);
});

await test('counts a failed download of VS Code stable as an error, not as a failure of the extension', () => {
  const passed = { ok: true, output: '', note: '' };
  assert.deepEqual(hostSmokeOutcome('stable', passed), { check: { title: 'extension host smoke on VS Code stable', passed: true, note: '' } });
  const offline = { ok: false, output: 'Error: getaddrinfo ENOTFOUND update.code.visualstudio.com', note: 'exited with 1' };
  assert.match(hostSmokeOutcome('stable', offline).error, /^could not download VS Code stable/);
  assert.deepEqual(hostSmokeOutcome('1.100.0', offline), { check: { title: 'extension host smoke on VS Code 1.100.0', passed: false, note: 'exited with 1' } });
  const broken = { ok: false, output: 'activate failed: Cannot find module uuid', note: 'exited with 1' };
  assert.deepEqual(hostSmokeOutcome('stable', broken), { check: { title: 'extension host smoke on VS Code stable', passed: false, note: 'exited with 1' } });
});
