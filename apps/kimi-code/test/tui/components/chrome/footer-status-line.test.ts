import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deferred, nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import { FooterComponent } from '#/tui/components/chrome/footer';
import {
  runStatusLineCommand,
  STATUS_LINE_MAX_CAPTURE_BYTES,
  STATUS_LINE_RERUN_INTERVAL_MS,
  StatusLineCommandRunner,
  type StatusLinePayload,
} from '#/tui/utils/status-line-command';
import type { AppState } from '#/tui/types';

const baseState: AppState = {
  version: '1.2.3',
  workDir: '/tmp/project',
  additionalDirs: [],
  sessionId: 'ses-1',
  sessionTitle: null,
  model: 'kimi-k2',
  permissionMode: 'manual',
  thinkingEffort: 'off',
  contextUsage: 0,
  contextTokens: 0,
  maxContextTokens: 0,
  isCompacting: false,
  isReplaying: false,
  streamingPhase: 'idle',
  streamingStartTime: 0,
  stepRetry: null,
  planMode: false,
  inputMode: 'prompt',
  swarmMode: false,
  towerMode: false,
  theme: 'dark',
  editorCommand: null,
  notifications: { enabled: true, condition: 'unfocused' },
  upgrade: { autoInstall: true },
  transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
  availableModels: {},
  availableProviders: {},
  mcpServersSummary: null,
};

const payload: StatusLinePayload = {
  model: 'kimi-k2',
  cwd: '/tmp/project',
  gitBranch: 'main',
  permissionMode: 'manual',
  planMode: false,
  contextUsage: 12,
  contextTokens: 1024,
  maxContextTokens: 8192,
  sessionId: 'ses-1',
  version: '1.2.3',
};

function plain(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('FooterComponent status_line items', () => {
  it('renders only the chosen slots in the given order', () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: ['cwd', 'model'], command: null },
    };
    const footer = new FooterComponent(state);

    const line1 = plain(footer.render(120)[0]!);
    const cwdAt = line1.indexOf('/tmp/project');
    const modelAt = line1.indexOf('kimi-k2');
    expect(cwdAt).toBeGreaterThanOrEqual(0);
    expect(modelAt).toBeGreaterThan(cwdAt);
    expect(line1).not.toContain('goal');
  });

  it('keeps the default layout when statusLine is unset', () => {
    const footer = new FooterComponent({ ...baseState });

    const line1 = plain(footer.render(120)[0]!);
    expect(line1).toContain('kimi-k2');
    expect(line1).toContain('/tmp/project');
  });

  it('drops the rotating tips when tips is not in items', () => {
    const withTips = plain(new FooterComponent(baseState).render(200)[0]!);
    const state: AppState = {
      ...baseState,
      statusLine: { items: ['model', 'cwd'], command: null },
    };
    const withoutTips = plain(new FooterComponent(state).render(200)[0]!);

    expect(withoutTips.length).toBeLessThan(withTips.length);
    expect(withoutTips.trimEnd()).toMatch(/kimi-k2 {2}\/tmp\/project$/);
  });

  it('honors the configured position of the tips slot', () => {
    const tipsOnly = plain(
      new FooterComponent({
        ...baseState,
        statusLine: { items: ['tips'], command: null },
      }).render(200)[0]!,
    ).trim();

    const tipsFirst = plain(
      new FooterComponent({
        ...baseState,
        statusLine: { items: ['tips', 'model'], command: null },
      }).render(200)[0]!,
    );
    const tipsLast = plain(
      new FooterComponent({
        ...baseState,
        statusLine: { items: ['model', 'tips'], command: null },
      }).render(200)[0]!,
    );

    expect(tipsOnly.length).toBeGreaterThan(0);
    expect(tipsFirst.indexOf(tipsOnly)).toBeLessThan(tipsFirst.indexOf('kimi-k2'));
    expect(tipsLast.indexOf('kimi-k2')).toBeLessThan(tipsLast.indexOf(tipsOnly));
  });

  it('renders nothing on line 1 for an empty items list', () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: [], command: null },
    };
    const footer = new FooterComponent(state);

    expect(plain(footer.render(120)[0]!).trim()).toBe('');
  });
});

describe('runStatusLineCommand', () => {
  it.runIf(process.platform === 'win32')('expands Windows environment variables through cmd.exe', async () => {
    vi.stubEnv('STATUS_LINE_EXAMPLE', 'example-value');
    await expect(runStatusLineCommand('echo %STATUS_LINE_EXAMPLE%', payload)).resolves.toBe('example-value');
  });

  it('passes the payload as JSON on stdin and returns the first stdout line', async () => {
    const line = await runStatusLineCommand(nodeShellCommand('process.stdin.pipe(process.stdout)'), payload);

    expect(line).not.toBeNull();
    const parsed = JSON.parse(line!);
    expect(parsed.model).toBe('kimi-k2');
    expect(parsed.gitBranch).toBe('main');
    expect(parsed.cwd).toBe('/tmp/project');
  });

  it('returns null on a nonzero exit', async () => {
    expect(await runStatusLineCommand('exit 3', payload)).toBeNull();
  });

  it('returns null on empty output', async () => {
    expect(await runStatusLineCommand(nodeShellCommand(''), payload)).toBeNull();
  });

  it('returns null when the command overruns the timeout', async () => {
    expect(await runStatusLineCommand(nodeShellCommand('setInterval(() => {}, 1000)'), payload, 100)).toBeNull();
  });

  it('ends the program a timed out command started, not only its shell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-status-line-'));
    const pidFile = join(dir, 'pid');
    const source = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
    let pid: number | undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const result = runStatusLineCommand(nodeShellCommand(source), payload, 5_000);
      await vi.waitFor(() => { expect(readFileSync(pidFile, 'utf8')).not.toBe(''); }, { interval: 10, timeout: 10_000 });
      pid = Number(readFileSync(pidFile, 'utf8'));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toBeNull();
      vi.useRealTimers();
      await vi.waitFor(() => { expect(() => process.kill(pid!, 0)).toThrow('ESRCH'); }, { timeout: 10_000 });
      pid = undefined;
    } finally {
      vi.useRealTimers();
      if (pid !== undefined) process.kill(pid, 'SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('trims the line and ignores later lines', async () => {
    const line = await runStatusLineCommand(nodeShellCommand('process.stdout.write("first\\nsecond\\n")'), payload);

    expect(line).toBe('first');
  });

  it('caps the captured output instead of accumulating an unending stream', async () => {
    const line = await runStatusLineCommand(
      nodeShellCommand('process.stdout.write("a".repeat(200000))'),
      payload,
    );

    expect(line).not.toBeNull();
    expect(line!.length).toBeLessThanOrEqual(STATUS_LINE_MAX_CAPTURE_BYTES);
  });
});

describe('FooterComponent status_line command', () => {
  it('passes the remote binding cwd and suppresses the local git branch', async () => {
    const captured = join(tmpdir(), 'remote-payload.json');
    const updated = deferred();
    const footer = new FooterComponent({
      ...baseState,
      statusLine: {
        items: null,
        command: nodeShellCommand(
          `let input = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", chunk => { input += chunk; }); process.stdin.on("end", () => { require("node:fs").writeFileSync(${JSON.stringify(captured)}, input); process.stdout.write("remote-cwd"); });`,
        ),
      },
      environment: {
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'ready',
        cwd: '/remote/proj',
      },
    }, () => updated.resolve());
    try {
      footer.render(120);
      await updated.promise;
      expect(plain(footer.render(120)[0]!)).toContain('remote-cwd');
      expect(JSON.parse(readFileSync(captured, 'utf8'))).toMatchObject({
        cwd: '/remote/proj',
        gitBranch: null,
      });
    } finally {
      footer.dispose();
    }
  });

  it('swaps line 1 to the command output once it lands', async () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: null, command: nodeShellCommand('process.stdout.write("my-custom-status")') },
    };
    const updated = deferred();
    const footer = new FooterComponent(state, () => updated.resolve());

    expect(plain(footer.render(120)[0]!)).toContain('kimi-k2');

    await updated.promise;

    expect(plain(footer.render(120)[0]!)).toContain('my-custom-status');
    footer.dispose();
  });

  it('keeps the built-in layout when the command fails', async () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: null, command: 'exit 1' },
    };
    const footer = new FooterComponent(state);

    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(plain(footer.render(120)[0]!)).toContain('kimi-k2');
  });
});

describe('StatusLineCommandRunner', () => {
  it('caches the last good line and coalesces refreshes in the same interval', async () => {
    const updated = deferred();
    const runner = new StatusLineCommandRunner(nodeShellCommand('process.stdout.write("x")'), () => updated.resolve());
    try {
      runner.maybeRefresh(payload);
      runner.maybeRefresh(payload);
      await updated.promise;

      expect(runner.current()).toBe('x');
    } finally {
      runner.dispose();
    }
  });

  it('runs a deferred refresh after the throttle interval instead of dropping it', async () => {
    const counterFile = join(tmpdir(), 'status-line-count');
    writeFileSync(counterFile, '0');
    const first = deferred();
    const second = deferred();
    const runner = new StatusLineCommandRunner(nodeShellCommand(
      `const fs = require("node:fs"); const file = ${JSON.stringify(counterFile)}; const n = Number(fs.readFileSync(file, "utf8")); fs.writeFileSync(file, String(n + 1)); process.stdout.write("run-" + n);`,
    ), () => {
      if (!first.settled) first.resolve();
      else second.resolve();
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      runner.maybeRefresh(payload);
      await first.promise;
      runner.maybeRefresh(payload);
      await vi.advanceTimersByTimeAsync(STATUS_LINE_RERUN_INTERVAL_MS / 2);
      expect(readFileSync(counterFile, 'utf-8').trim()).toBe('1');

      await vi.advanceTimersByTimeAsync(STATUS_LINE_RERUN_INTERVAL_MS / 2);
      await second.promise;
      expect(readFileSync(counterFile, 'utf-8').trim()).toBe('2');
    } finally {
      runner.dispose();
      vi.useRealTimers();
    }
  });

  it('recreates the runner when the command changes', async () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: null, command: nodeShellCommand('process.stdout.write("aaa")') },
    };
    let updated = deferred();
    const footer = new FooterComponent(state, () => updated.resolve());
    try {
      footer.render(120);
      await updated.promise;
      expect(plain(footer.render(120)[0]!)).toContain('aaa');

      updated = deferred();
      footer.setState({ ...state, statusLine: { items: null, command: nodeShellCommand('process.stdout.write("bbb")') } });
      footer.render(120);
      await updated.promise;

      const line1 = plain(footer.render(120)[0]!);
      expect(line1).toContain('bbb');
      expect(line1).not.toContain('aaa');
    } finally {
      footer.dispose();
    }
  });
});
