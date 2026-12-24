import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { Command, Option } from 'commander';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@moonshot-ai/acp-server', () => ({
  runAcpServer: vi.fn(async () => undefined),
}));

vi.mock('#/cli/headless-exit', () => ({
  finalizeHeadlessRun: vi.fn(async () => undefined),
}));

import { runAcpServer } from '@moonshot-ai/acp-server';

import { createProgram } from '#/cli/commands';
import { finalizeHeadlessRun } from '#/cli/headless-exit';
import { registerAcpCommand } from '#/cli/sub/acp';
import { PROMPT_CLEANUP_TIMEOUT_MS } from '#/constant/app';
import { getDataDir } from '#/utils/paths';

class ExitCalled extends Error {
  constructor(public code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

describe('kimi acp', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(runAcpServer).mockClear();
    vi.mocked(finalizeHeadlessRun).mockClear();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number | string | null) => {
      throw new ExitCalled(code);
    }) as never);
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it('registers an `acp` subcommand on the program', () => {
    const program = new Command('kimi');
    registerAcpCommand(program);

    const acp = program.commands.find((c) => c.name() === 'acp');
    expect(acp).toBeDefined();
    expect(acp?.description()).toMatch(/Agent Client Protocol/);
  });

  it('invokes runAcpServer with the host options and exits 0 on success', async () => {
    const program = new Command('kimi').exitOverride();
    registerAcpCommand(program);

    await program.parseAsync(['node', 'kimi', 'acp']);

    expect(runAcpServer).toHaveBeenCalledTimes(1);
    const optsArg = vi.mocked(runAcpServer).mock.calls[0]?.[0];
    expect(optsArg).toEqual(
      expect.objectContaining({
        homeDir: getDataDir(),
        agentInfo: { name: 'Kimi Code CLI', version: expect.any(String) },
      }),
    );
    expect(finalizeHeadlessRun).toHaveBeenCalledTimes(1);
    const exitCode = vi.mocked(finalizeHeadlessRun).mock.calls[0]?.[2];
    expect(exitCode?.()).toBe(0);
  });

  it('leaves the process to exit on its own after the server closes instead of exiting at once', async () => {
    const program = new Command('kimi').exitOverride();
    registerAcpCommand(program);

    await program.parseAsync(['node', 'kimi', 'acp']);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(finalizeHeadlessRun).toHaveBeenCalledWith(process, [process.stdout, process.stderr], expect.any(Function));
    expect(vi.mocked(finalizeHeadlessRun).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(runAcpServer).mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('forwards KIMI_CODE_HOME to terminalAuthEnv and homeDir when set', async () => {
    vi.stubEnv('KIMI_CODE_HOME', '/tmp/kimi-debug');
    const program = new Command('kimi').exitOverride();
    registerAcpCommand(program);

    await program.parseAsync(['node', 'kimi', 'acp']);

    const optsArg = vi.mocked(runAcpServer).mock.calls[0]?.[0];
    expect(optsArg).toEqual(
      expect.objectContaining({
        homeDir: '/tmp/kimi-debug',
        terminalAuthEnv: { KIMI_CODE_HOME: '/tmp/kimi-debug' },
      }),
    );
  });

  it('omits terminalAuthEnv when KIMI_CODE_HOME is unset', async () => {
    vi.stubEnv('KIMI_CODE_HOME', undefined);
    const program = new Command('kimi').exitOverride();
    registerAcpCommand(program);

    await program.parseAsync(['node', 'kimi', 'acp']);

    const optsArg = vi.mocked(runAcpServer).mock.calls[0]?.[0] as {
      terminalAuthEnv?: unknown;
    };
    expect(optsArg.terminalAuthEnv).toBeUndefined();
  });

  it('forwards process.argv[1] as terminalAuthLegacyCommand', async () => {
    const program = new Command('kimi').exitOverride();
    registerAcpCommand(program);

    await program.parseAsync(['node', 'kimi', 'acp']);

    const optsArg = vi.mocked(runAcpServer).mock.calls[0]?.[0] as {
      terminalAuthLegacyCommand?: string;
    };
    expect(typeof optsArg.terminalAuthLegacyCommand).toBe('string');
    expect((optsArg.terminalAuthLegacyCommand ?? '').length).toBeGreaterThan(0);
    expect(optsArg.terminalAuthLegacyCommand).toBe(process.argv[1]);
  });

  it('rejects a root-level --environment instead of silently ignoring it', async () => {
    const program = new Command('kimi').exitOverride().enablePositionalOptions();
    program.addOption(new Option('--environment <id>').hideHelp());
    registerAcpCommand(program);

    await expect(
      program.parseAsync(['node', 'kimi', '--environment', 'dev-box', 'acp']),
    ).rejects.toThrow(ExitCalled);

    expect(runAcpServer).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
    const stderr = stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('');
    expect(stderr).toContain("--environment");
    expect(stderr).toContain('acp');
  });

  describe('with launch options before `acp`', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'acp-launch-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    function launch(...args: string[]) {
      const program = createProgram(
        '0.0.0-test',
        vi.fn(),
        vi.fn(),
        vi.fn(),
        vi.fn(),
      ).exitOverride();
      return program.parseAsync(['node', 'kimi', ...args, 'acp']);
    }

    it('starts the server with the given agent file and skills directories', async () => {
      const agentFile = join(dir, 'reviewer.md');
      await writeFile(agentFile, '---\nname: reviewer\ndescription: Review changes\n---\nReview.\n');

      await launch('--agent-file', agentFile, '--skills-dir', dir);

      expect(vi.mocked(runAcpServer).mock.calls[0]?.[0]).toMatchObject({
        agentFiles: [agentFile],
        agentProfile: 'reviewer',
        skillDirs: [dir],
      });
    });

    it('starts the server with the given agent name', async () => {
      await launch('--agent', 'reviewer');

      expect(vi.mocked(runAcpServer).mock.calls[0]?.[0]).toMatchObject({ agentProfile: 'reviewer' });
    });

    it('refuses to start when the agent file cannot be read', async () => {
      await expect(launch('--agent-file', join(dir, 'missing.md'))).rejects.toThrow(ExitCalled);

      expect(runAcpServer).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(stderrSpy.mock.calls.map((call: unknown[]) => String(call[0])).join('')).toContain('Failed to read agent file');
    });
  });

  it('signs in without starting the ACP server when --login is passed, and leaves the process to exit on its own with 0', async () => {
    const loginStub = vi.fn(async () => ({ providerName: 'kimi-code' }));
    vi.doMock(import('@moonshot-ai/kimi-code-sdk'), async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        createKimiHarness: () =>
          ({
            auth: { login: loginStub },
          }) as unknown as ReturnType<typeof actual.createKimiHarness>,
      };
    });
    vi.resetModules();
    const { registerAcpCommand: freshRegister } = await import('#/cli/sub/acp');
    try {
      const program = new Command('kimi').exitOverride();
      freshRegister(program);

      await program.parseAsync(['node', 'kimi', 'acp', '--login']);

      expect(loginStub).toHaveBeenCalledTimes(1);
      expect(runAcpServer).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
      const { finalizeHeadlessRun: freshFinalize } = await import('#/cli/headless-exit');
      expect(vi.mocked(freshFinalize).mock.calls[0]?.[2]()).toBe(0);
    } finally {
      process.exitCode = undefined;
      vi.doUnmock('@moonshot-ai/kimi-code-sdk');
      vi.resetModules();
    }
  });

  describe('on a termination signal', () => {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    let before: Map<NodeJS.Signals, readonly unknown[]>;

    beforeEach(() => {
      vi.useFakeTimers();
      before = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
    });

    afterEach(() => {
      vi.useRealTimers();
      process.exitCode = undefined;
    });

    function ownHandler(signal: NodeJS.Signals): (signal: NodeJS.Signals) => void {
      const handler = process.listeners(signal).find((listener) => !before.get(signal)?.includes(listener));
      expect(handler).toBeDefined();
      return handler as (signal: NodeJS.Signals) => void;
    }

    function serveUntil(stop: 'abort' | 'never'): Promise<AbortSignal> {
      return new Promise((started) => {
        vi.mocked(runAcpServer).mockImplementationOnce(async (opts) => {
          const signal = opts?.signal;
          if (signal === undefined) throw new Error('runAcpServer was started without an abort signal');
          started(signal);
          await new Promise<void>((resolve) => {
            if (stop === 'abort') signal.addEventListener('abort', () => resolve(), { once: true });
          });
        });
      });
    }

    it.each([
      ['SIGINT', 130],
      ['SIGTERM', 143],
      ['SIGHUP', 129],
    ] as const)('closes the server on %s, exits %i, and drops its handlers', async (signal, code) => {
      const started = serveUntil('abort');
      const program = new Command('kimi').exitOverride();
      registerAcpCommand(program);
      const parsing = program.parseAsync(['node', 'kimi', 'acp']);
      const abortSignal = await started;

      ownHandler(signal)(signal);
      await parsing;

      expect(abortSignal.aborted).toBe(true);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(vi.mocked(finalizeHeadlessRun).mock.calls[0]?.[2]?.()).toBe(code);
      expect(process.exitCode).toBe(code);
      for (const each of signals) expect(process.listeners(each)).toEqual(before.get(each));
    });

    it('exits at once on a second signal while the server is still closing', async () => {
      const started = serveUntil('never');
      const program = new Command('kimi').exitOverride();
      registerAcpCommand(program);
      void program.parseAsync(['node', 'kimi', 'acp']).catch(() => {});
      await started;

      ownHandler('SIGTERM')('SIGTERM');
      expect(exitSpy).not.toHaveBeenCalled();

      expect(() => ownHandler('SIGINT')('SIGINT')).toThrow(ExitCalled);
      expect(exitSpy).toHaveBeenCalledWith(130);
      for (const signal of signals) process.removeListener(signal, ownHandler(signal));
    });

    it('exits once the server has had the headless cleanup budget to close', async () => {
      const started = serveUntil('never');
      const program = new Command('kimi').exitOverride();
      registerAcpCommand(program);
      void program.parseAsync(['node', 'kimi', 'acp']).catch(() => {});
      await started;

      ownHandler('SIGTERM')('SIGTERM');
      vi.advanceTimersByTime(PROMPT_CLEANUP_TIMEOUT_MS - 1);
      expect(exitSpy).not.toHaveBeenCalled();

      expect(() => vi.advanceTimersByTime(1)).toThrow(ExitCalled);
      expect(exitSpy).toHaveBeenCalledWith(143);
      for (const signal of signals) process.removeListener(signal, ownHandler(signal));
    });
  });
});
