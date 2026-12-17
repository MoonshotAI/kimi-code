import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, loadavg, platform, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildIsolatedEnv, startMockLlmServer, writeMockConfig } from './mock-llm.mjs';
import { spawnPtySession } from './pty-helper.mjs';

const CLI_ENTRY = resolve(import.meta.dirname, '../../apps/kimi-code/dist/main.mjs');

function parseNumArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    const n = Number(process.argv[idx + 1]);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return fallback;
}

const SESSION_COUNT = parseNumArg('--sessions', 1050);
const ITERATIONS = parseNumArg('--iterations', 7);
const INCLUDE_EAGER = !process.argv.includes('--no-eager');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatStats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: Math.round(median(values)),
    min: Math.round(sorted[0]),
    max: Math.round(sorted.at(-1)),
    samples: values.map((v) => Math.round(v)),
  };
}

async function seedHistoricalSessions(homeDir, workDir, shareDir, baseUrl, mockOrigin, count) {
  await writeMockConfig(homeDir, baseUrl);
  await new Promise((res, rej) => {
    const child = spawn(process.execPath, [CLI_ENTRY, '-p', 'seed session 0'], {
      cwd: workDir,
      env: buildIsolatedEnv(homeDir, { KIMI_SHARE_DIR: shareDir, KIMI_CODE_BASE_URL: mockOrigin }),
      stdio: 'ignore',
    });
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res();
      else rej(new Error(`seed session failed with exit ${code}`));
    });
  });

  const sessionsRoot = join(homeDir, 'sessions');
  const projectDirs = (await readdir(sessionsRoot, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name);
  if (projectDirs.length === 0) throw new Error('No project dir created by seed session');
  const projectId = projectDirs[0];
  const projectDir = join(sessionsRoot, projectId);
  const templateSessions = (await readdir(projectDir, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  if (templateSessions.length === 0) throw new Error('No template session created');
  const templateId = templateSessions[0];
  const templateDir = join(projectDir, templateId);
  const templateStateRaw = await readFile(join(templateDir, 'state.json'), 'utf8');
  const templateState = JSON.parse(templateStateRaw);
  const templateWire = await readFile(join(templateDir, 'agents', 'main', 'wire.jsonl'), 'utf8');

  const indexLines = [];
  const existingIndexRaw = await readFile(join(homeDir, 'session_index.jsonl'), 'utf8').catch(() => '');
  if (existingIndexRaw.trim()) indexLines.push(existingIndexRaw.trim());

  const baseTs = Date.now() - count * 60_000;
  const BATCH = 50;
  for (let i = 1; i < count; i += BATCH) {
    const jobs = [];
    for (let j = i; j < Math.min(i + BATCH, count); j++) {
      jobs.push(
        (async () => {
          const sid = `session_${randomUUID()}`;
          const ts = baseTs + j * 60_000;
          const sdir = join(projectDir, sid);
          const agentDir = join(sdir, 'agents', 'main');
          await mkdir(agentDir, { recursive: true });
          const nextState = {
            ...templateState,
            sessionId: sid,
            id: sid,
            title: `Historical session #${String(j).padStart(4, '0')}`,
            lastPrompt: `Historical prompt #${j}`,
            createdAt: ts,
            updatedAt: ts,
          };
          await writeFile(join(sdir, 'state.json'), JSON.stringify(nextState), 'utf8');
          await writeFile(join(agentDir, 'wire.jsonl'), templateWire, 'utf8');
          return JSON.stringify({
            id: sid,
            projectId,
            cwd: workDir,
            title: nextState.title,
            lastPrompt: nextState.lastPrompt,
            createdAt: ts,
            updatedAt: ts,
            archived: false,
            clientKind: 'cli',
            visibility: ['cli'],
          });
        })(),
      );
    }
    const batchLines = await Promise.all(jobs);
    indexLines.push(...batchLines);
  }
  await writeFile(join(homeDir, 'session_index.jsonl'), `${indexLines.join('\n')}\n`, 'utf8');
  return { projectId, projectDir };
}

async function measureOneStartup({ homeDir, workDir, shareDir, mockOrigin, extraEnv = {}, tracePath }) {
  const t0 = performance.now();
  const pty = spawnPtySession({
    command: process.execPath,
    args: [CLI_ENTRY],
    cwd: workDir,
    env: buildIsolatedEnv(homeDir, {
      KIMI_SHARE_DIR: shareDir,
      KIMI_CODE_BASE_URL: mockOrigin,
      TERM: 'xterm-256color',
      ...(tracePath ? { KIMI_STARTUP_TRACE: '1', KIMI_STARTUP_TRACE_LOG: tracePath } : {}),
      ...extraEnv,
    }),
  });
  try {
    await pty.waitFor(/│\s*>/, { timeoutMs: 30_000, label: 'editor prompt' });
    await pty.waitFor('mock-model', { timeoutMs: 30_000, label: 'footer model ready' });
    const readyMs = performance.now() - t0;
    await pty.exitGracefully(5000);
    return { ok: true, readyMs };
  } catch (error) {
    return { ok: false, readyMs: performance.now() - t0, error: String(error) };
  } finally {
    pty.kill();
  }
}

function parseTraceFile(content) {
  const stages = [];
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(\d+)ms\s+(.+)$/.exec(line);
    if (match) stages.push({ ms: Number(match[1]), label: match[2].trim() });
  }
  return stages;
}

const benchRoot = await mkdtemp(join(tmpdir(), 'kimi-startup-bench-'));
const homeDir = join(benchRoot, 'home');
const workDir = join(benchRoot, 'work');
const shareDir = join(benchRoot, 'empty-share');
await mkdir(homeDir, { recursive: true });
await mkdir(workDir, { recursive: true });
await mkdir(shareDir, { recursive: true });

const mock = await startMockLlmServer();

try {
  console.log(`Environment: platform=${platform()}, cpus=${cpus().length} (${cpus()[0]?.model ?? 'unknown'}), loadavg=${loadavg().map((n) => n.toFixed(2)).join('/')}, node=${process.version}`);
  console.log(`Seeding ${SESSION_COUNT} historical sessions in ${homeDir}...`);
  const seedStart = performance.now();
  const { projectDir } = await seedHistoricalSessions(homeDir, workDir, shareDir, mock.baseUrl, mock.origin, SESSION_COUNT);
  const actualDirs = (await readdir(projectDir, { withFileTypes: true })).filter((d) => d.isDirectory()).length;
  console.log(`Seeded ${actualDirs} session directories in ${(performance.now() - seedStart).toFixed(0)}ms.`);

  const coldOldHome = join(benchRoot, 'cold-old');
  const coldNewHome = join(benchRoot, 'cold-new');
  const coldEagerHome = join(benchRoot, 'cold-eager');
  await cp(homeDir, coldOldHome, { recursive: true });
  await rm(join(coldOldHome, 'database'), { recursive: true, force: true });
  await cp(coldOldHome, coldNewHome, { recursive: true });
  if (INCLUDE_EAGER) await cp(coldOldHome, coldEagerHome, { recursive: true });

  console.log('\n--- Cold SQLite index (1,050 sessions, no prebuilt sqlite) ---');
  const coldOld = await measureOneStartup({ homeDir: coldOldHome, workDir, shareDir, mockOrigin: mock.origin });
  const coldNew = await measureOneStartup({ homeDir: coldNewHome, workDir, shareDir, mockOrigin: mock.origin, extraEnv: { KIMI_CLI_KAP: '1' } });
  const coldEager = INCLUDE_EAGER
    ? await measureOneStartup({
        homeDir: coldEagerHome,
        workDir,
        shareDir,
        mockOrigin: mock.origin,
        extraEnv: { KIMI_CLI_KAP: '1', KIMI_CLI_KAP_EAGER_PREPARE: '1' },
      })
    : undefined;
  console.log(`  OLD (default):            ${coldOld.ok ? `${Math.round(coldOld.readyMs)}ms` : `ERR: ${coldOld.error}`}`);
  console.log(`  NEW (lean in-process):    ${coldNew.ok ? `${Math.round(coldNew.readyMs)}ms` : `ERR: ${coldNew.error}`}`);
  if (coldEager) {
    console.log(`  NEW (eager startServer):  ${coldEager.ok ? `${Math.round(coldEager.readyMs)}ms` : `ERR: ${coldEager.error}`}`);
  }

  const warmHome = INCLUDE_EAGER ? coldEagerHome : coldNewHome;
  await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin });
  await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin, extraEnv: { KIMI_CLI_KAP: '1' } });

  const oldTimes = [];
  const newTimes = [];
  const eagerTimes = [];
  let errors = 0;

  console.log(`\n--- Steady-state warm index (${actualDirs} sessions, ${ITERATIONS} interleaved runs each) ---`);
  for (let i = 0; i < ITERATIONS; i++) {
    const rOld = await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin });
    if (rOld.ok) oldTimes.push(rOld.readyMs);
    else {
      errors++;
      console.error(`  iter ${i + 1} OLD failed: ${rOld.error}`);
    }

    const rNew = await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin, extraEnv: { KIMI_CLI_KAP: '1' } });
    if (rNew.ok) newTimes.push(rNew.readyMs);
    else {
      errors++;
      console.error(`  iter ${i + 1} NEW failed: ${rNew.error}`);
    }

    if (INCLUDE_EAGER) {
      const rEager = await measureOneStartup({
        homeDir: warmHome,
        workDir,
        shareDir,
        mockOrigin: mock.origin,
        extraEnv: { KIMI_CLI_KAP: '1', KIMI_CLI_KAP_EAGER_PREPARE: '1' },
      });
      if (rEager.ok) eagerTimes.push(rEager.readyMs);
      else {
        errors++;
        console.error(`  iter ${i + 1} EAGER failed: ${rEager.error}`);
      }
    }
  }

  const oldStats = formatStats(oldTimes);
  const newStats = formatStats(newTimes);
  const eagerStats = INCLUDE_EAGER ? formatStats(eagerTimes) : undefined;
  const delta = newStats.median - oldStats.median;

  console.log(`  OLD (default):            median=${oldStats.median}ms (range ${oldStats.min}–${oldStats.max}ms) samples=${JSON.stringify(oldStats.samples)}`);
  console.log(`  NEW (lean in-process):    median=${newStats.median}ms (range ${newStats.min}–${newStats.max}ms) samples=${JSON.stringify(newStats.samples)}`);
  if (eagerStats) {
    console.log(`  NEW (eager startServer):  median=${eagerStats.median}ms (range ${eagerStats.min}–${eagerStats.max}ms) samples=${JSON.stringify(eagerStats.samples)}`);
  }
  console.log(`  Delta (NEW lean - OLD):   ${delta >= 0 ? '+' : ''}${delta}ms | errors=${errors}`);

  console.log('\n--- Stage breakdown (separate KIMI_STARTUP_TRACE=1 runs) ---');
  const traceOld = join(benchRoot, 'trace-old.log');
  const traceNew = join(benchRoot, 'trace-new.log');
  const traceEager = join(benchRoot, 'trace-eager.log');
  const traceColdEager = join(benchRoot, 'trace-cold-eager.log');
  await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin, tracePath: traceOld });
  await measureOneStartup({ homeDir: warmHome, workDir, shareDir, mockOrigin: mock.origin, extraEnv: { KIMI_CLI_KAP: '1' }, tracePath: traceNew });
  if (INCLUDE_EAGER) {
    await measureOneStartup({
      homeDir: warmHome,
      workDir,
      shareDir,
      mockOrigin: mock.origin,
      extraEnv: { KIMI_CLI_KAP: '1', KIMI_CLI_KAP_EAGER_PREPARE: '1' },
      tracePath: traceEager,
    });
    const coldTraceHome = join(benchRoot, 'cold-trace-eager');
    await cp(homeDir, coldTraceHome, { recursive: true });
    await rm(join(coldTraceHome, 'database'), { recursive: true, force: true });
    await measureOneStartup({
      homeDir: coldTraceHome,
      workDir,
      shareDir,
      mockOrigin: mock.origin,
      extraEnv: { KIMI_CLI_KAP: '1', KIMI_CLI_KAP_EAGER_PREPARE: '1' },
      tracePath: traceColdEager,
    });
  }

  const printTrace = async (title, file) => {
    const text = await readFile(file, 'utf8').catch(() => '');
    const stages = parseTraceFile(text);
    console.log(`\n  [${title}]`);
    let prev = 0;
    for (const s of stages) {
      const diff = s.ms - prev;
      console.log(`    ${String(s.ms).padStart(5)}ms (+${String(diff).padStart(4)}ms)  ${s.label}`);
      prev = s.ms;
    }
  };
  await printTrace('OLD (default, warm)', traceOld);
  await printTrace('NEW (lean in-process, warm)', traceNew);
  if (INCLUDE_EAGER) {
    await printTrace('NEW (eager startServer, warm)', traceEager);
    await printTrace('NEW (eager startServer, cold index)', traceColdEager);
  }

  const verifyCount = await new Promise((res, rej) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(${JSON.stringify(join(warmHome, 'database', 'session-index-v5.sqlite'))}, { readOnly: true }); const row = db.prepare('SELECT count(*) as n FROM session_summary').get(); console.log(row.n); db.close();`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (c) => (out += c.toString('utf8')));
    child.on('error', rej);
    child.on('close', () => res(out.trim()));
  });
  console.log(`\nVerification (SQLite session_summary count in warmHome): ${verifyCount}`);
  if (errors > 0) process.exitCode = 1;
} finally {
  await mock.close();
  await rm(benchRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
}
process.exit(process.exitCode ?? 0);
