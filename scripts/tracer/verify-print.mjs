import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildIsolatedEnv, startMockLlmServer, writeMockConfig } from './mock-llm.mjs';

const CLI_ENTRY = resolve(import.meta.dirname, '../../apps/kimi-code/dist/main.mjs');

function runKimi(args, { cwd, env }) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolveRun({ code: code ?? -1, stdout, stderr });
    });
  });
}

function normalizeOutput(text) {
  return text
    .replaceAll(/\r\n/g, '\n')
    .replaceAll(/Wall time: [0-9.]+ seconds/g, 'Wall time: <TIME> seconds')
    .replaceAll(/kimi -r [0-9A-Za-z_-]+/g, 'kimi -r <SESSION_ID>')
    .replaceAll(/"session_id":"[0-9A-Za-z_-]+"/g, '"session_id":"<SESSION_ID>"')
    .replaceAll(/See log: .*/g, 'See log: <LOG_PATH>');
}

function extractSessionId(stderr) {
  const match = /kimi -r ([0-9A-Za-z_-]+)/.exec(stderr);
  return match?.[1];
}

async function runCase(name, args, { workDir, baseUrl, mockOrigin }) {
  const oldHome = await mkdtemp(join(tmpdir(), 'kimi-tracer-print-old-'));
  const newHome = await mkdtemp(join(tmpdir(), 'kimi-tracer-print-new-'));
  try {
    await writeMockConfig(oldHome, baseUrl);
    await writeMockConfig(newHome, baseUrl);
    const oldRes = await runKimi(args, {
      cwd: workDir,
      env: buildIsolatedEnv(oldHome, { KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const newRes = await runKimi(args, {
      cwd: workDir,
      env: buildIsolatedEnv(newHome, { KIMI_CLI_KAP: '1', KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const oldStdout = normalizeOutput(oldRes.stdout);
    const newStdout = normalizeOutput(newRes.stdout);
    const oldStderr = normalizeOutput(oldRes.stderr);
    const newStderr = normalizeOutput(newRes.stderr);
    const match =
      oldRes.code === newRes.code &&
      oldStdout === newStdout &&
      oldStderr === newStderr;
    console.log(`\n[${match ? 'PASS' : 'DIFF'}] ${name}`);
    console.log(`  exit: old=${oldRes.code} new=${newRes.code}`);
    if (!match) {
      console.log('  --- old stdout ---\n' + JSON.stringify(oldStdout));
      console.log('  --- new stdout ---\n' + JSON.stringify(newStdout));
      console.log('  --- old stderr ---\n' + JSON.stringify(oldStderr));
      console.log('  --- new stderr ---\n' + JSON.stringify(newStderr));
    } else {
      console.log(`  stdout: ${JSON.stringify(newStdout.trim())}`);
    }
    return { name, match, oldRes, newRes };
  } finally {
    await rm(oldHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
    await rm(newHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runResumeCase({ workDir, baseUrl, mockOrigin }) {
  const oldHome = await mkdtemp(join(tmpdir(), 'kimi-tracer-resume-old-'));
  const newHome = await mkdtemp(join(tmpdir(), 'kimi-tracer-resume-new-'));
  try {
    await writeMockConfig(oldHome, baseUrl);
    await writeMockConfig(newHome, baseUrl);
    const oldFirst = await runKimi(['-p', 'FIRST_TURN_TOKEN'], {
      cwd: workDir,
      env: buildIsolatedEnv(oldHome, { KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const newFirst = await runKimi(['-p', 'FIRST_TURN_TOKEN'], {
      cwd: workDir,
      env: buildIsolatedEnv(newHome, { KIMI_CLI_KAP: '1', KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const oldSid = extractSessionId(oldFirst.stderr);
    const newSid = extractSessionId(newFirst.stderr);
    if (!oldSid || !newSid) {
      console.log(`[FAIL] resume-print: missing session id old=${oldSid} new=${newSid}`);
      return { name: 'resume-print', match: false };
    }
    const oldSecond = await runKimi(['-r', oldSid, '-p', 'HISTORY_CHECK'], {
      cwd: workDir,
      env: buildIsolatedEnv(oldHome, { KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const newSecond = await runKimi(['-r', newSid, '-p', 'HISTORY_CHECK'], {
      cwd: workDir,
      env: buildIsolatedEnv(newHome, { KIMI_CLI_KAP: '1', KIMI_CODE_BASE_URL: mockOrigin }),
    });
    const oldStdout = normalizeOutput(oldSecond.stdout);
    const newStdout = normalizeOutput(newSecond.stdout);
    const oldStderr = normalizeOutput(oldSecond.stderr);
    const newStderr = normalizeOutput(newSecond.stderr);
    const match =
      oldSecond.code === newSecond.code &&
      oldStdout === newStdout &&
      oldStderr === newStderr;
    console.log(`\n[${match ? 'PASS' : 'DIFF'}] resume-print (-r <id> -p)`);
    console.log(`  exit: old=${oldSecond.code} new=${newSecond.code}`);
    console.log(`  stdout: ${JSON.stringify(newStdout.trim())}`);
    if (!match) {
      console.log('  old stdout:', JSON.stringify(oldStdout));
      console.log('  new stdout:', JSON.stringify(newStdout));
      console.log('  old stderr:', JSON.stringify(oldStderr));
      console.log('  new stderr:', JSON.stringify(newStderr));
    }
    return { name: 'resume-print', match };
  } finally {
    await rm(oldHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
    await rm(newHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

const workDir = await mkdtemp(join(tmpdir(), 'kimi-tracer-workdir-'));
const mock = await startMockLlmServer();
try {
  const results = [];
  const ctx = { workDir, baseUrl: mock.baseUrl, mockOrigin: mock.origin };
  results.push(await runCase('text-basic', ['-p', 'Hello tracer'], ctx));
  results.push(await runCase('stream-json-basic', ['-p', 'Hello stream json', '--output-format', 'stream-json'], ctx));
  results.push(await runCase('text-with-tool', ['-p', 'USE_TOOL run echo'], ctx));
  results.push(await runCase('stream-json-with-tool', ['-p', 'USE_TOOL run echo', '--output-format', 'stream-json'], ctx));
  results.push(await runCase('provider-error', ['-p', 'TRIGGER_ERROR'], ctx));
  results.push(await runResumeCase(ctx));

  const failed = results.filter((r) => !r.match);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} exact parity`);
  if (failed.length > 0) process.exitCode = 1;
} finally {
  await mock.close();
  await rm(workDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
}
