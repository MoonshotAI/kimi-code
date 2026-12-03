import { Command, Option } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@moonshot-ai/acp-server', () => ({
  runAcpServer: vi.fn(async () => undefined),
}));

vi.mock('#/cli/headless-exit', () => ({
  finalizeHeadlessRun: vi.fn(async () => undefined),
}));

import { runAcpServer } from '@moonshot-ai/acp-server';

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
    vi.unstubAllEnvs();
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
    const previous = process.env['KIMI_CODE_HOME'];
    process.env['KIMI_CODE_HOME'] = '/tmp/kimi-debug';
    try {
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
    } finally {
      if (previous === undefined) {
        delete process.env['KIMI_CODE_HOME'];
      } else {
        process.env['KIMI_CODE_HOME'] = previous;
      }
    }
  });

  it('omits terminalAuthEnv when KIMI_CODE_HOME is unset', async () => {
    const previous = process.env['KIMI_CODE_HOME'];
    delete process.env['KIMI_CODE_HOME'];
    try {
      const program = new Command('kimi').exitOverride();
      registerAcpCommand(program);

      await program.parseAsync(['node', 'kimi', 'acp']);

      const optsArg = vi.mocked(runAcpServer).mock.calls[0]?.[0] as {
        terminalAuthEnv?: unknown;
      };
      expect(optsArg.terminalAuthEnv).toBeUndefined();
    } finally {
      if (previous !== undefined) {
        process.env['KIMI_CODE_HOME'] = previous;
      }
    }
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

  it('exits without starting the ACP server when --login is passed', async () => {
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

      await expect(program.parseAsync(['node', 'kimi', 'acp', '--login'])).rejects.toThrow(
        ExitCalled,
      );

      expect(loginStub).toHaveBeenCalledTimes(1);
      expect(runAcpServer).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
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
