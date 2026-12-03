import { afterEach, describe, expect, it, vi } from 'vitest';

import { installPromptTerminationCleanup, runPrompt } from '#/cli/run-prompt';

const mocks = vi.hoisted(() => ({
  runV2Print: vi.fn(
    async (
      opts: { readonly outputFormat?: string },
      version: string,
      io?: {
        readonly stdout?: { write(chunk: string): boolean };
        readonly stderr?: { write(chunk: string): boolean };
      },
    ) => {
      const stdout = io?.stdout ?? process.stdout;
      const stderr = io?.stderr ?? process.stderr;
      const outputFormat = opts?.outputFormat ?? 'text';
      if (outputFormat === 'stream-json') {
        stdout.write(
          `${JSON.stringify({ role: 'meta', type: 'system.version', version })}\n`,
        );
        stdout.write(`${JSON.stringify({ role: 'assistant', content: 'hello world' })}\n`);
        stdout.write(
          `${JSON.stringify({
            role: 'meta',
            type: 'session.resume_hint',
            session_id: 'ses_prompt',
            command: 'kimi -r ses_prompt',
            content: 'To resume this session: kimi -r ses_prompt',
          })}\n`,
        );
        return;
      }
      stderr.write(`kimi version ${version}\n`);
      stdout.write('• hello world\n\n');
      stderr.write('To resume this session: kimi -r ses_prompt\n');
    },
  ),
}));

vi.mock('../../src/cli/v2/run-v2-print', () => ({
  runV2Print: mocks.runV2Print,
}));

function opts(overrides: Partial<Parameters<typeof runPrompt>[0]> = {}) {
  return {
    session: undefined,
    continue: false,
    yolo: false,
    auto: false,
    plan: false,
    model: undefined,
    outputFormat: undefined,
    prompt: 'say hello',
    skillsDirs: [],
    agent: undefined,
    agentFiles: [],
    environment: undefined,
    addDirs: [],
    ...overrides,
  };
}

function writer(columns?: number) {
  let text = '';
  return {
    columns,
    write: vi.fn((chunk: string) => {
      text += chunk;
      return true;
    }),
    text: () => text,
  };
}

describe('runPrompt', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('emits the version first in text mode', async () => {
    const stdout = writer();
    const stderr = writer();

    await runPrompt(opts(), '1.2.3-test', { stdout, stderr });

    expect(mocks.runV2Print).toHaveBeenCalled();
    expect(stderr.write).toHaveBeenNthCalledWith(1, 'kimi version 1.2.3-test\n');
    expect(stderr.text().startsWith('kimi version 1.2.3-test\n')).toBe(true);
    expect(stdout.text()).toBe('• hello world\n\n');
  });

  it('emits the version first in stream-json mode', async () => {
    const stdout = writer();
    const stderr = writer();

    await runPrompt(opts({ outputFormat: 'stream-json' }), '1.2.3-test', {
      stdout,
      stderr,
    });

    expect(mocks.runV2Print).toHaveBeenCalled();
    const lines = stdout.text().split('\n');
    expect(lines[0]).toBe(
      '{"role":"meta","type":"system.version","version":"1.2.3-test"}',
    );
    expect(stderr.text()).toBe('');
  });
});

describe('installPromptTerminationCleanup', () => {
  function fakePromptProcess() {
    const handlers = new Map<NodeJS.Signals, () => Promise<void>>();
    return {
      handlers,
      on: vi.fn((signal: NodeJS.Signals, handler: () => Promise<void>) => {
        handlers.set(signal, handler);
      }),
      off: vi.fn((signal: NodeJS.Signals, handler: () => Promise<void>) => {
        if (handlers.get(signal) === handler) handlers.delete(signal);
      }),
      exit: vi.fn(),
    };
  }

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('runs cleanup on %s and then exits %i', async (signal, exitCode) => {
    const promptProcess = fakePromptProcess();
    const cleanup = vi.fn(async () => {});
    installPromptTerminationCleanup(promptProcess, cleanup);

    await promptProcess.handlers.get(signal)?.();

    expect(cleanup).toHaveBeenCalledOnce();
    expect(promptProcess.exit).toHaveBeenCalledWith(exitCode);
  });

  it('exits at once with the later signal code when a signal arrives during cleanup', async () => {
    const promptProcess = fakePromptProcess();
    let finishCleanup!: () => void;
    const cleanup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve;
        }),
    );
    installPromptTerminationCleanup(promptProcess, cleanup);

    const first = promptProcess.handlers.get('SIGTERM')?.();
    expect(promptProcess.exit).not.toHaveBeenCalled();

    await promptProcess.handlers.get('SIGINT')?.();
    expect(promptProcess.exit).toHaveBeenCalledExactlyOnceWith(130);
    expect(cleanup).toHaveBeenCalledOnce();

    await promptProcess.handlers.get('SIGTERM')?.();
    expect(promptProcess.exit).toHaveBeenLastCalledWith(143);

    finishCleanup();
    await first;
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('removes every handler it installed', () => {
    const promptProcess = fakePromptProcess();
    const remove = installPromptTerminationCleanup(promptProcess, async () => {});
    expect([...promptProcess.handlers.keys()]).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);

    remove();

    expect(promptProcess.handlers.size).toBe(0);
  });
});
