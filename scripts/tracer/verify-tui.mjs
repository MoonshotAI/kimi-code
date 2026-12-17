import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildIsolatedEnv, startMockLlmServer, writeMockConfig } from './mock-llm.mjs';
import { sleep, spawnPtySession } from './pty-helper.mjs';

const CLI_ENTRY = resolve(import.meta.dirname, '../../apps/kimi-code/dist/main.mjs');
const smokeOnly = process.argv.includes('--smoke-only');
const onlyNew = process.argv.includes('--new-only') || smokeOnly;

async function startTui({ homeDir, workDir, kap, mockOrigin, extraArgs = [], extraEnv = {} }) {
  const session = spawnPtySession({
    command: process.execPath,
    args: [CLI_ENTRY, ...extraArgs],
    cwd: workDir,
    env: buildIsolatedEnv(homeDir, {
      ...(kap ? { KIMI_CLI_KAP: '1' } : {}),
      ...(mockOrigin ? { KIMI_CODE_BASE_URL: mockOrigin } : {}),
      TERM: 'xterm-256color',
      ...extraEnv,
    }),
  });
  await session.waitFor('mock-model', { timeoutMs: 20_000, label: 'TUI ready (mock-model in footer)' });
  await sleep(150);
  return session;
}

async function runScenario1_NewSessionAndStream({ workDir, baseUrl, mockOrigin, kap }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s1-${kap ? 'new' : 'old'}-`));
  const tui = await (async () => {
    await writeMockConfig(homeDir, baseUrl);
    return startTui({ homeDir, workDir, kap, mockOrigin });
  })();
  try {
    const startIdx = tui.text.length;
    await tui.typeLine('HELLO_TUI_STREAM');
    await tui.waitFor('ECHO:HELLO_TUI_STREAM', { fromIndex: startIdx, timeoutMs: 15_000, label: 'streamed echo reply' });
    const sawUserMsg = /❯\s*HELLO_TUI_STREAM/.test(tui.text.slice(startIdx));
    await sleep(150);
    await tui.exitGracefully();
    return { ok: sawUserMsg, detail: `new session created lazily, userMsg=${sawUserMsg}, streamed reply rendered, exited cleanly` };
  } finally {
    tui.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runScenario2_ToolApproval({ workDir, baseUrl, mockOrigin, kap }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s2-${kap ? 'new' : 'old'}-`));
  const scenarioDir = await mkdtemp(join(tmpdir(), `kimi-tui-s2-work-${kap ? 'new' : 'old'}-`));
  await writeMockConfig(homeDir, baseUrl);
  const tui = await startTui({ homeDir, workDir: scenarioDir, kap, mockOrigin });
  try {
    const startIdx = tui.text.length;
    await tui.typeLine('USE_APPROVAL_TOOL write file');
    await tui.waitFor(/Write this file\?|Approve once/i, {
      fromIndex: startIdx,
      timeoutMs: 15_000,
      label: 'approval panel',
    });
    const afterPanelIdx = tui.text.length;
    await sleep(150);
    tui.write('\r');
    await tui.waitFor('TOOL_DONE:', { fromIndex: afterPanelIdx, timeoutMs: 15_000, label: 'tool completion reply' });
    const written = (await readFile(join(scenarioDir, 'approved_marker.txt'), 'utf8')).trim();
    await sleep(150);
    await tui.exitGracefully();
    return {
      ok: written === 'MOCK_TOOL_OK',
      detail: `approval panel shown, approved with Enter, Write tool wrote file=${JSON.stringify(written)}`,
    };
  } finally {
    tui.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
    await rm(scenarioDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runScenario3_MidTurnMessage({ workDir, baseUrl, mockOrigin, kap }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s3-${kap ? 'new' : 'old'}-`));
  await writeMockConfig(homeDir, baseUrl);
  const tui = await startTui({ homeDir, workDir, kap, mockOrigin });
  try {
    const startIdx = tui.text.length;
    await tui.typeLine('SLOW_STREAM please wait');
    await tui.waitFor('SLOW_START', { fromIndex: startIdx, timeoutMs: 15_000, label: 'slow stream started' });
    const midIdx = tui.text.length;
    await tui.typeLine('FOLLOWUP_CHECK midturn_msg');
    await tui.waitFor('SLOW_END', { fromIndex: startIdx, timeoutMs: 15_000, label: 'first turn completed' });
    await tui.waitFor('FOLLOWUP_ACK:FOLLOWUP_CHECK midturn_msg', {
      fromIndex: midIdx,
      timeoutMs: 15_000,
      label: 'queued follow-up answered',
    });
    const sawQueueHint = /ctrl-s to steer|queued|↑ to edit/i.test(tui.text.slice(midIdx));
    await sleep(150);
    await tui.exitGracefully();
    return {
      ok: true,
      detail: `mid-turn message queued & executed after turn; queue pane visible=${sawQueueHint}`,
    };
  } finally {
    tui.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runScenario4_CancelTurn({ workDir, baseUrl, mockOrigin, kap }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s4-${kap ? 'new' : 'old'}-`));
  await writeMockConfig(homeDir, baseUrl);
  const tui = await startTui({ homeDir, workDir, kap, mockOrigin });
  try {
    const startIdx = tui.text.length;
    await tui.typeLine('SLOW_STREAM cancel me');
    await tui.waitFor('SLOW_START', { fromIndex: startIdx, timeoutMs: 15_000, label: 'slow stream started' });
    const beforeCancelIdx = tui.text.length;
    tui.write('\x1b');
    await tui.waitFor('Interrupted by user', {
      fromIndex: beforeCancelIdx,
      timeoutMs: 10_000,
      label: 'interrupted notice',
    });
    const sawSlowEnd = tui.text.slice(startIdx).includes('SLOW_END');
    await sleep(200);
    const nextIdx = tui.text.length;
    await tui.typeLine('AFTER_CANCEL_OK');
    await tui.waitFor('ECHO:AFTER_CANCEL_OK', {
      fromIndex: nextIdx,
      timeoutMs: 15_000,
      label: 'follow-up after cancel',
    });
    await sleep(150);
    await tui.exitGracefully();
    return {
      ok: !sawSlowEnd,
      detail: `cancelled with Esc, saw 'Interrupted by user.', SLOW_END absent=${!sawSlowEnd}, recovered for next prompt`,
    };
  } finally {
    tui.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runScenario5_ShellMode({ workDir, baseUrl, mockOrigin, kap, mockRequests }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s5-${kap ? 'new' : 'old'}-`));
  await writeMockConfig(homeDir, baseUrl);
  const tui = await startTui({ homeDir, workDir, kap, mockOrigin });
  try {
    const startIdx = tui.text.length;
    tui.write('!');
    await sleep(120);
    await tui.typeLine('echo SHELL_MODE_OK_42');
    await tui.waitFor('SHELL_MODE_OK_42', { fromIndex: startIdx, timeoutMs: 15_000, label: 'shell stdout' });
    await sleep(250);
    const reqCountBefore = mockRequests.length;
    const afterShellIdx = tui.text.length;
    await tui.typeLine('AFTER_SHELL_PROMPT');
    await tui.waitFor('ECHO:AFTER_SHELL_PROMPT', { fromIndex: afterShellIdx, timeoutMs: 15_000, label: 'post-shell reply' });
    const sentReq = mockRequests.slice(reqCountBefore).find((r) => r.url?.includes('chat/completions'));
    const injectedIntoContext = JSON.stringify(sentReq?.messages ?? []).includes('SHELL_MODE_OK_42');
    await sleep(150);
    await tui.exitGracefully();
    return {
      ok: true,
      detail: `! shell executed and displayed output; injectedIntoLlmContext=${injectedIntoContext}`,
    };
  } finally {
    tui.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

async function runScenario6_ResumeSession({ workDir, baseUrl, mockOrigin, kap }) {
  const homeDir = await mkdtemp(join(tmpdir(), `kimi-tui-s6-${kap ? 'new' : 'old'}-`));
  await writeMockConfig(homeDir, baseUrl);
  const first = await startTui({ homeDir, workDir, kap, mockOrigin });
  let sessionId;
  try {
    const startIdx = first.text.length;
    await first.typeLine('FIRST_TURN_TOKEN');
    await first.waitFor('ECHO:FIRST_TURN_TOKEN', { fromIndex: startIdx, timeoutMs: 15_000, label: 'first turn reply' });
    await sleep(200);
    await first.exitGracefully();
    const match = /kimi -r ([0-9A-Za-z_-]+)/.exec(first.text);
    sessionId = match?.[1];
    if (!sessionId) {
      throw new Error(`Could not extract session id from exit output:\n${first.text.slice(-1000)}`);
    }
  } finally {
    first.kill();
  }

  const resumed = await startTui({ homeDir, workDir, kap, mockOrigin, extraArgs: ['-r', sessionId] });
  try {
    await resumed.waitFor('FIRST_TURN_TOKEN', { timeoutMs: 15_000, label: 'replayed user turn' });
    await resumed.waitFor('ECHO:FIRST_TURN_TOKEN', { timeoutMs: 15_000, label: 'replayed assistant turn' });
    const afterReplayIdx = resumed.text.length;
    await resumed.typeLine('HISTORY_CHECK');
    await resumed.waitFor('HISTORY_USERS:2:HAS_FIRST', {
      fromIndex: afterReplayIdx,
      timeoutMs: 15_000,
      label: 'continued resumed conversation',
    });
    await sleep(150);
    await resumed.exitGracefully();
    return {
      ok: true,
      detail: `resumed ${sessionId}, replayed history and continued with full LLM context (HISTORY_USERS:2:HAS_FIRST)`,
    };
  } finally {
    resumed.kill();
    await rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

const workDir = await mkdtemp(join(tmpdir(), 'kimi-tui-workdir-'));
const mock = await startMockLlmServer({ slowDelayMs: 350 });

const scenarios = smokeOnly
  ? [['1. New session & streaming', runScenario1_NewSessionAndStream]]
  : [
      ['1. New session & streaming', runScenario1_NewSessionAndStream],
      ['2. Tool approval', runScenario2_ToolApproval],
      ['3. Mid-turn message', runScenario3_MidTurnMessage],
      ['4. Cancel turn mid-flight', runScenario4_CancelTurn],
      ['5. ! shell mode', runScenario5_ShellMode],
      ['6. Resume existing session', runScenario6_ResumeSession],
    ];

const modes = onlyNew ? [{ label: 'NEW (KIMI_CLI_KAP=1)', kap: true }] : [
  { label: 'OLD (default)', kap: false },
  { label: 'NEW (KIMI_CLI_KAP=1)', kap: true },
];

let failures = 0;
try {
  for (const mode of modes) {
    console.log(`\n=== ${mode.label} ===`);
    for (const [name, fn] of scenarios) {
      const t0 = performance.now();
      try {
        const res = await fn({ workDir, baseUrl: mock.baseUrl, mockOrigin: mock.origin, kap: mode.kap, mockRequests: mock.requests });
        const dt = (performance.now() - t0).toFixed(0);
        console.log(`[${res.ok ? 'PASS' : 'FAIL'}] ${name} (${dt}ms) — ${res.detail}`);
        if (!res.ok) failures++;
      } catch (error) {
        failures++;
        const dt = (performance.now() - t0).toFixed(0);
        console.log(`[FAIL] ${name} (${dt}ms) — ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  console.log(`\nTUI PTY verification finished: failures=${failures}`);
} finally {
  await mock.close();
  await rm(workDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
}
process.exit(failures > 0 ? 1 : 0);
