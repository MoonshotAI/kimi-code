import { describe, expect, it } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FooterComponent } from '#/tui/components/chrome/footer';
import type { AppState } from '#/tui/types';
import { createEmptySessionStats } from '#/tui/utils/session-stats';
import {
  runStatusLineCommand,
  STATUS_LINE_MAX_CAPTURE_BYTES,
  StatusLineCommandRunner,
  type StatusLinePayload,
} from '#/tui/utils/status-line-command';
import { waitForAssertion } from '#test/helpers/waitFor';

const RERUN_INTERVAL_MS = 50;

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
  cacheReadTokens: 0,
  cacheMissTokens: 0,
  cacheOtherTokens: 0,
  tokenSpeed: 0,
  tokenSpeedAverage: 0,
  sessionStats: createEmptySessionStats(),
  contextTokens: 0,
  maxContextTokens: 0,
  isCompacting: false,
  isReplaying: false,
  streamingPhase: 'idle',
  streamingStartTime: 0,
  stepRetry: null,
  planMode: false,
  specMode: false,
  inputMode: 'prompt',
  swarmMode: false,
  helloWorldMode: false,
  towerMode: false,
  theme: 'dark',
  editorCommand: null,
  notifications: { enabled: true, condition: 'unfocused' },
  upgrade: { autoInstall: true },
  transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
  availableModels: {},
  availableProviders: {},
  mcpServersSummary: null,
  outputTokens: 0,
  locale: 'en',
};

const payload: StatusLinePayload = {
  model: 'kimi-k2',
  cwd: '/tmp/project',
  gitBranch: 'main',
  permissionMode: 'manual',
  planMode: false,
  specMode: false,
  swarmMode: false,
  helloWorldMode: false,
  towerMode: false,
  contextUsage: 12,
  contextTokens: 1024,
  maxContextTokens: 8192,
  sessionId: 'ses-1',
  version: '1.2.3',
};

function plain(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('runStatusLineCommand stdin sink', () => {
  it('settles a rejected stdin write instead of leaving an unhandled rejection', async () => {
    const originalSpawn = Bun.spawn;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    // A command that exits without reading stdin makes the sink reject; the
    // exit code decides the outcome, so the rejection must be settled here
    // rather than escape as an unhandled rejection from the render path.
    (Bun as unknown as { spawn: unknown }).spawn = (() => ({
      pid: 4242,
      stdin: {
        write: () => Promise.reject(new Error('EPIPE')),
        flush: () => Promise.reject(new Error('EPIPE')),
        end: () => Promise.reject(new Error('EPIPE')),
      },
      stdout: {
        getReader: () => ({
          read: () => Promise.resolve({ done: true, value: undefined }),
          cancel: () => Promise.resolve(),
        }),
      },
      exited: Promise.resolve(0),
      kill: () => {},
    })) as never;

    let line: string | null = null;
    try {
      line = await runStatusLineCommand('true', payload, 5_000);
      await new Promise((resolve) => setTimeout(resolve, 25));
    } finally {
      (Bun as unknown as { spawn: unknown }).spawn = originalSpawn;
      process.off('unhandledRejection', onUnhandled);
    }

    expect(line).toBeNull();
    expect(unhandled).toEqual([]);
  });
});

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
    // The tip content itself rotates; locate it via a tips-only render.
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

const mkTempDir = (prefix: string): string => {
  const dir = join(tmpdir(), `${prefix}-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const nodeCommand = (args: string) =>
  process.platform === 'win32'
    ? `""${process.execPath}" ${args}"`
    : `"${process.execPath}" ${args}`;

describe('runStatusLineCommand', () => {
  it('passes the payload as JSON on stdin and returns the first stdout line', async () => {
    // `node <script>` avoids POSIX-only utilities (cat) and cmd.exe quoting
    // quirks: the script file keeps the command line free of quotes and
    // metacharacters that sh/cmd would mangle differently.
    const dir = join(tmpdir(), `sl-cat-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const scriptFile = join(dir, 'cat.mjs');
      writeFileSync(
        scriptFile,
        "let data = '';\nprocess.stdin.setEncoding('utf-8');\nprocess.stdin.on('data', (c) => { data += c; });\nprocess.stdin.on('end', () => { process.stdout.write(data.split('\\n')[0]); });\n",
      );
      const line = await runStatusLineCommand(nodeCommand(scriptFile), payload);

      expect(line).not.toBeNull();
      const parsed = JSON.parse(line!);
      expect(parsed.model).toBe('kimi-k2');
      expect(parsed.gitBranch).toBe('main');
      expect(parsed.cwd).toBe('/tmp/project');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null on a nonzero exit', async () => {
    const dir = mkTempDir('sl-nonzero');
    try {
      const scriptFile = join(dir, 'exit.mjs');
      writeFileSync(scriptFile, 'process.exit(3);\n');
      expect(await runStatusLineCommand(nodeCommand(scriptFile), payload)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null on empty output', async () => {
    const dir = mkTempDir('sl-empty');
    try {
      const scriptFile = join(dir, 'empty.mjs');
      writeFileSync(scriptFile, '\n');
      expect(await runStatusLineCommand(nodeCommand(scriptFile), payload)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when the command overruns the timeout', async () => {
    const dir = mkTempDir('sl-slow');
    try {
      const scriptFile = join(dir, 'slow.mjs');
      writeFileSync(scriptFile, 'setTimeout(() => {}, 60_000);\n');
      expect(await runStatusLineCommand(nodeCommand(scriptFile), payload, 100)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('trims the line and ignores later lines', async () => {
    // `node <script>` avoids POSIX-only utilities and cmd.exe quoting quirks:
    // the script file keeps the command line free of quotes and metacharacters
    // that sh/cmd would mangle differently.
    const dir = join(tmpdir(), `sl-trims-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const scriptFile = join(dir, 'out.mjs');
      writeFileSync(scriptFile, "process.stdout.write('first\\nsecond\\n');\n");
      const line = await runStatusLineCommand(nodeCommand(scriptFile), payload);

      expect(line).toBe('first');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps the captured output instead of accumulating an unending stream', async () => {
    // 200 KB on a single line, then exit: only the capped prefix is kept.
    const dir = join(tmpdir(), `sl-caps-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const scriptFile = join(dir, 'out.mjs');
      writeFileSync(scriptFile, "process.stdout.write('a'.repeat(200000));\n");
      const line = await runStatusLineCommand(nodeCommand(scriptFile), payload);

      expect(line).not.toBeNull();
      expect(line!.length).toBeLessThanOrEqual(STATUS_LINE_MAX_CAPTURE_BYTES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('FooterComponent status_line command', () => {
  it('passes the remote binding cwd and suppresses the local git branch', async () => {
    const dir = join(tmpdir(), `sl-remote-cwd-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    const captured = join(dir, 'payload.json');
    const scriptFile = join(dir, 'remote-cwd.mjs');
    writeFileSync(
      scriptFile,
      `import { writeFileSync } from 'node:fs';\nlet d='';\nprocess.stdin.setEncoding('utf-8');\nprocess.stdin.on('data',(c)=>{d+=c});\nprocess.stdin.on('end',()=>{writeFileSync(process.argv[2],d);process.stdout.write('remote-cwd\\n')});\n`,
    );
    const footer = new FooterComponent({
      ...baseState,
      statusLine: { items: null, command: nodeCommand(`${scriptFile} ${captured}`) },
      environment: {
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'ready',
        cwd: '/remote/proj',
      },
    });
    try {
      await waitForAssertion(
        () => {
          expect(plain(footer.render(120)[0]!)).toContain('remote-cwd');
        },
        { timeout: 2_000, interval: 25 },
      );
      expect(JSON.parse(readFileSync(captured, 'utf8'))).toMatchObject({
        cwd: '/remote/proj',
        gitBranch: null,
      });
    } finally {
      footer.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('swaps line 1 to the command output once it lands', async () => {
    const dir = join(tmpdir(), `sl-swap-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const scriptFile = join(dir, 'out.mjs');
      writeFileSync(scriptFile, "process.stdout.write('my-custom-status\\n');\n");
      const state: AppState = {
        ...baseState,
        statusLine: { items: null, command: nodeCommand(scriptFile) },
      };
      const footer = new FooterComponent(state);

      // Before the first run completes the built-in layout is still shown.
      expect(plain(footer.render(120)[0]!)).toContain('kimi-k2');

      // A cold node.exe spawn can exceed a fixed sleep on a loaded machine
      // (the suite runs many files in parallel); poll renders instead — each
      // render kicks a throttled rerun, so the line lands once a run succeeds.
      await waitForAssertion(
        () => {
          expect(plain(footer.render(120)[0]!)).toContain('my-custom-status');
        },
        { timeout: 2_000, interval: 25 },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the built-in layout when the command fails', async () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: null, command: 'exit 1' },
    };

    // A failing command yields no line, so there is nothing for the runner to
    // cache and the footer has to fall back. Await the same spawn's verdict
    // instead of sleeping: that ends when the command actually exits, not when
    // a fixed delay expires on a machine that may still be spawning it.
    expect(await runStatusLineCommand('exit 1', payload)).toBeNull();

    const footer = new FooterComponent(state);
    try {
      expect(plain(footer.render(120)[0]!)).toContain('kimi-k2');
    } finally {
      footer.dispose();
    }
  });
});

describe('StatusLineCommandRunner', () => {
  it('passes every active review mode in the payload', async () => {
    const dir = join(tmpdir(), `sl-modes-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const outFile = join(dir, 'payload.json');
      const scriptFile = join(dir, 'dump.mjs');
      writeFileSync(
        scriptFile,
        `import { writeFileSync } from 'node:fs';\nlet d='';\nprocess.stdin.setEncoding('utf-8');\nprocess.stdin.on('data',(c)=>{d+=c});\nprocess.stdin.on('end',()=>{writeFileSync(process.argv[2],d);process.stdout.write('ok\\n')});\n`,
      );
      const runner = new StatusLineCommandRunner(nodeCommand(`${scriptFile} ${outFile}`), () => {});

      runner.maybeRefresh({ ...payload, specMode: true, swarmMode: true, towerMode: true });
      await waitForAssertion(
        () => {
          expect(() => JSON.parse(readFileSync(outFile, 'utf-8'))).not.toThrow();
        },
        { timeout: 5_000 },
      );

      // A user's custom status line must be able to see every mode the footer
      // renders, not just plan.
      const sent = JSON.parse(readFileSync(outFile, 'utf-8')) as Record<string, unknown>;
      expect(sent).toMatchObject({
        specMode: true,
        swarmMode: true,
        towerMode: true,
        planMode: false,
      });
      runner.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caches the last good line and coalesces refreshes in the same interval', async () => {
    const dir = mkTempDir('sl-coalesce');
    try {
      const scriptFile = join(dir, 'echo.mjs');
      writeFileSync(scriptFile, "process.stdout.write('x');\n");
      const runner = new StatusLineCommandRunner(nodeCommand(scriptFile), () => {});

      runner.maybeRefresh(payload);
      runner.maybeRefresh(payload);
      await waitForAssertion(() => {
        expect(runner.current()).toBe('x');
      });
      runner.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs a deferred refresh after the throttle interval instead of dropping it', async () => {
    const dir = join(tmpdir(), `sl-trailing-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    try {
      const counterFile = join(dir, 'count');
      const scriptFile = join(dir, 'count.mjs');
      writeFileSync(counterFile, '0');
      writeFileSync(
        scriptFile,
        "import { readFileSync, writeFileSync } from 'node:fs';\nconst file = process.argv[2];\nconst n = Number(readFileSync(file, 'utf-8'));\nwriteFileSync(file, String(n + 1));\nprocess.stdout.write(`run-${n}`);\n",
      );
      const runner = new StatusLineCommandRunner(
        nodeCommand(`${scriptFile} ${counterFile}`),
        () => {},
        RERUN_INTERVAL_MS,
      );

      runner.maybeRefresh(payload);
      await waitForAssertion(() => {
        expect(readFileSync(counterFile, 'utf-8').trim()).toBe('1');
      });
      runner.maybeRefresh(payload); // throttled: must defer, not drop
      await waitForAssertion(() => {
        expect(readFileSync(counterFile, 'utf-8').trim()).toBe('2');
      });
      runner.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recreates the runner when the command changes', async () => {
    const state: AppState = {
      ...baseState,
      statusLine: { items: null, command: 'echo aaa' },
    };
    const footer = new FooterComponent(state);
    footer.render(120); // kicks the first run
    await waitForAssertion(
      () => {
        expect(plain(footer.render(120)[0]!)).toContain('aaa');
      },
      { timeout: 5_000 },
    );

    footer.setState({ ...state, statusLine: { items: null, command: 'echo bbb' } });
    footer.render(120); // kicks the replacement run
    await waitForAssertion(
      () => {
        expect(plain(footer.render(120)[0]!)).toContain('bbb');
      },
      { timeout: 5_000 },
    );

    const line1 = plain(footer.render(120)[0]!);
    expect(line1).toContain('bbb');
    expect(line1).not.toContain('aaa');
  });
});
