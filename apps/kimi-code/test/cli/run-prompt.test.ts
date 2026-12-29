import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  installPromptTerminationCleanup,
  readStdinText,
  resolvePromptInput,
  runPrompt,
} from '#/cli/run-prompt';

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

describe('prompt input resolution', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves whitespace, newlines, and multi-byte UTF-8 split across stdin chunks', async () => {
    const text = '  你好, kimi 🚀\n第二行\n\n';
    const bytes = Buffer.from(text, 'utf8');
    const emojiStart = bytes.indexOf(Buffer.from('🚀', 'utf8'));
    const stream = Readable.from([
      bytes.subarray(0, emojiStart + 2),
      bytes.subarray(emojiStart + 2),
    ]);

    await expect(readStdinText(stream)).resolves.toBe(text);
  });

  it('returns inline prompt options unchanged', async () => {
    const inline = opts();
    await expect(resolvePromptInput(inline)).resolves.toEqual(inline);
  });

  it('resolves --stdin into opts.prompt without trimming', async () => {
    const stream = Readable.from([Buffer.from('stdin prompt\n\n', 'utf8')]) as unknown as typeof process.stdin;
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream);

    const resolved = await resolvePromptInput(
      opts({ print: true, prompt: undefined, promptStdin: true }),
    );

    expect(resolved.prompt).toBe('stdin prompt\n\n');
    expect(resolved.promptStdin).toBe(false);
  });

  it('wraps stdin stream errors with prompt context', async () => {
    const stream = new Readable({
      read() {
        this.destroy(new Error('stdin broken'));
      },
    }) as unknown as typeof process.stdin;
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stream);

    await expect(
      resolvePromptInput(opts({ print: true, prompt: undefined, promptStdin: true })),
    ).rejects.toThrow('Failed to read prompt from stdin: stdin broken');
  });

  it('resolves --file into opts.prompt without trimming and passes it to runPrompt', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-prompt-'));
    try {
      const path = join(dir, 'prompt.txt');
      await writeFile(path, 'file prompt\n第二行\n', 'utf8');

      const resolved = await resolvePromptInput(
        opts({ print: true, prompt: undefined, promptFile: path }),
      );

      expect(resolved.prompt).toBe('file prompt\n第二行\n');
      expect(resolved.promptFile).toBeUndefined();

      await runPrompt(resolved, '1.2.3-test', { stdout: writer(), stderr: writer() });
      expect(mocks.runV2Print).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'file prompt\n第二行\n' }),
        '1.2.3-test',
        expect.any(Object),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('wraps file read failures with the file path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-prompt-'));
    try {
      const missing = join(dir, 'missing.txt');
      await expect(
        resolvePromptInput(opts({ print: true, prompt: undefined, promptFile: missing })),
      ).rejects.toThrow(`Failed to read prompt file "${missing}":`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
