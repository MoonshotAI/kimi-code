import { describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';

import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { runHook } from '#/features/externalHooks/internal/runHook';
import { renderUserPromptHookResult } from '#/features/externalHooks/internal/userPrompt';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import type {
  HostProcessOptions,
  IHostProcess,
  IHostProcessService,
} from '#/os/interface/hostProcess';

const hostProcess = new HostProcessService();

const MAX_HOOK_OUTPUT_CHARS = 64 * 1024;
const TRUNCATED_MARKER = '\n[hook output truncated]';
const HOOK_BIN = process.execPath;
const quotedPath = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: HostProcessOptions | undefined;
}

function stubProcess(wait: () => Promise<number>): IHostProcess {
  const stdout = new Readable({ read() {} });
  const stderr = new Readable({ read() {} });
  queueMicrotask(() => {
    stdout.push(null);
    stderr.push(null);
  });
  return {
    _serviceBrand: undefined,
    pid: 4321,
    exitCode: null,
    stdin: new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    }),
    stdout,
    stderr,
    wait,
    kill: () => Promise.resolve(),
    dispose: () => {},
  };
}

function stubHostProcess(wait: () => Promise<number> = () => Promise.resolve(0)): {
  readonly service: IHostProcessService;
  readonly calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const service = {
    _serviceBrand: undefined,
    spawn: async (command: string, args: readonly string[] = [], options?: HostProcessOptions) => {
      calls.push({ command, args, options });
      return stubProcess(wait);
    },
  } as unknown as IHostProcessService;
  return { service, calls };
}

function nodeCommand(source: string): string {
  const file = join(tmpdir(), `kimi-hook-${randomUUID()}.mjs`);
  writeFileSync(file, source);
  return `${quotedPath(HOOK_BIN)} ${quotedPath(file)}`;
}

describe('runHook process runner', () => {
  it('reports a failing process dispose instead of letting the rejection escape', async () => {
    const stdout = new Readable({ read() {} });
    const stderr = new Readable({ read() {} });
    queueMicrotask(() => {
      stdout.push(null);
      stderr.push(null);
    });
    const service = {
      _serviceBrand: undefined,
      spawn: () =>
        Promise.resolve({
          _serviceBrand: undefined,
          pid: 4321,
          exitCode: null,
          stdin: new Writable({
            write(_chunk, _encoding, callback) {
              callback();
            },
          }),
          stdout,
          stderr,
          wait: () => Promise.resolve(0),
          kill: () => Promise.resolve(),
          dispose: () => Promise.reject(new Error('dispose failed')),
        }),
    } as unknown as IHostProcessService;
    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      const result = await runHook(service, 'noop', {}, { timeout: 5 });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(result.action).toBe('allow');
      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('dispose failed');
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('returns allow when the hook exits 0 and captures stdout', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(`process.stdout.write("ok" + String.fromCharCode(10));`),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
    expect(result.stdout?.trim()).toBe('ok');
  });

  it('parses stdout JSON message into a hook result message', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write(JSON.stringify({ message: "hook says hi" }));'),
      {},
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
    expect(result.message).toBe('hook says hi');
    expect(result.structuredOutput).toBe(true);
  });

  it('marks structured stdout JSON without message as empty hook output', async () => {
    const emptyObject = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write("{}");'),
      {},
      { timeout: 5 },
    );
    expect(emptyObject.action).toBe('allow');
    expect(emptyObject.message).toBeUndefined();
    expect(emptyObject.structuredOutput).toBe(true);

    const emptyHookSpecificOutput = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write(JSON.stringify({ hookSpecificOutput: {} }));'),
      {},
      { timeout: 5 },
    );
    expect(emptyHookSpecificOutput.action).toBe('allow');
    expect(emptyHookSpecificOutput.message).toBeUndefined();
    expect(emptyHookSpecificOutput.structuredOutput).toBe(true);

    expect(renderUserPromptHookResult([emptyObject, emptyHookSpecificOutput])).toBeUndefined();

    const continueOnly = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write(JSON.stringify({ continue: true }));'),
      {},
      { timeout: 5 },
    );
    expect(renderUserPromptHookResult([continueOnly])).toBeUndefined();

    const plainText = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write("hook note");'),
      {},
      { timeout: 5 },
    );
    const secondNote = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write("second note");'),
      {},
      { timeout: 5 },
    );
    const rendered = renderUserPromptHookResult([plainText, secondNote]);
    expect(rendered?.messages).toEqual(['hook note', 'second note']);
    expect(rendered?.parts).toEqual([
      {
        type: 'text',
        text: '<hook_result hook_event="UserPromptSubmit">\nhook note\n</hook_result>',
        meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
      },
      {
        type: 'text',
        text: '<hook_result hook_event="UserPromptSubmit">\nsecond note\n</hook_result>',
        meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
      },
    ]);
  });

  it('injects UserPromptSubmit additionalContext into model parts without emitting visible hook messages', async () => {
    const contextOnly = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Org compliance rule." } }));',
      ),
      {},
      { timeout: 5 },
    );
    const visible = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write("visible note");'),
      {},
      { timeout: 5 },
    );
    const rendered = renderUserPromptHookResult([contextOnly, visible]);
    expect(rendered?.messages).toEqual(['visible note']);
    expect(rendered?.parts).toEqual([
      {
        type: 'text',
        text: '<hook_result hook_event="UserPromptSubmit">\nOrg compliance rule.\n</hook_result>',
        meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
      },
      {
        type: 'text',
        text: '<hook_result hook_event="UserPromptSubmit">\nvisible note\n</hook_result>',
        meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
      },
    ]);
  });

  it('returns block when the hook exits 2 and captures stderr as the reason', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.stderr.write("blocked\\n"); process.exit(2);'),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('block');
    expect(result.reason).toContain('blocked');
  });

  it('returns allow on non-zero, non-2 exit codes', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.exit(1);'),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
  });

  it('returns allow with timedOut=true when the command exceeds the timeout', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('setTimeout(() => {}, 10000);'),
      { tool_name: 'Bash' },
      { timeout: 0.05 },
    );

    expect(result.action).toBe('allow');
    expect(result.timedOut).toBe(true);
  });

  it('parses stdout JSON permissionDecision=deny into a block result with the supplied reason', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "use rg" } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('block');
    expect(result.reason).toBe('use rg');
  });

  it('writes the input payload to the hook process stdin as JSON', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(
        [
          'let input = "";',
          'process.stdin.on("data", (chunk) => { input += chunk; });',
          'process.stdin.on("end", () => {',
          '  const parsed = JSON.parse(input);',
          '  process.stdout.write(parsed.tool_name);',
          '});',
        ].join('\n'),
      ),
      { tool_name: 'Write' },
      { timeout: 5 },
    );

    expect(result.stdout?.trim()).toBe('Write');
  });

  it('extracts hookSpecificOutput.additionalContext from structured output', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: "project uses pnpm" } }));',
      ),
      {},
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
    expect(result.additionalContext).toBe('project uses pnpm');
  });

  it('extracts updatedInput and flags a non-object updatedInput as invalid', async () => {
    const valid = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedInput: { command: "ls" } } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(valid.updatedInput).toEqual({ command: 'ls' });
    expect(valid.invalidUpdatedInput).toBeUndefined();

    const invalid = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedInput: "rm -rf" } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(invalid.updatedInput).toBeUndefined();
    expect(invalid.invalidUpdatedInput).toContain('updatedInput');
  });

  it('extracts updatedToolOutput and flags malformed replacements as invalid', async () => {
    const text = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: "replaced" } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(text.updatedToolOutput).toBe('replaced');
    expect(text.invalidUpdatedToolOutput).toBeUndefined();

    const parts = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: [{ type: "text", text: "part" }] } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(parts.updatedToolOutput).toEqual([{ type: 'text', text: 'part' }]);

    const invalid = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: 42 } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(invalid.updatedToolOutput).toBeUndefined();
    expect(invalid.invalidUpdatedToolOutput).toContain('updatedToolOutput');
  });

  it('drops mutations and additionalContext when the hook denies the call', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "no", additionalContext: "ctx", updatedInput: { command: "ls" } } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('block');
    expect(result.additionalContext).toBeUndefined();
    expect(result.updatedInput).toBeUndefined();
  });
});

describe('runHook bounded output accumulation', () => {
  it('caps stdout at the limit, appends a truncation marker and flags the result', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.stdout.write("x".repeat(5 * 1024 * 1024));'),
      {},
      { timeout: 20 },
    );

    expect(result.action).toBe('allow');
    expect(result.stdout?.length).toBe(MAX_HOOK_OUTPUT_CHARS + TRUNCATED_MARKER.length);
    expect(result.stdout?.endsWith(TRUNCATED_MARKER)).toBe(true);
    expect(result.stdout?.startsWith('xxxx')).toBe(true);
    expect(result.outputTruncated).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  it('caps stderr at the limit and flags the result', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.stderr.write("e".repeat(5 * 1024 * 1024));'),
      {},
      { timeout: 20 },
    );

    expect(result.action).toBe('allow');
    expect(result.stderr?.length).toBe(MAX_HOOK_OUTPUT_CHARS + TRUNCATED_MARKER.length);
    expect(result.stderr?.endsWith(TRUNCATED_MARKER)).toBe(true);
    expect(result.outputTruncated).toBe(true);
  });

  it('flags truncation on the block path when the hook exits 2 after massive output', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.stderr.write("e".repeat(5 * 1024 * 1024)); process.exit(2);'),
      {},
      { timeout: 20 },
    );

    expect(result.action).toBe('block');
    expect(result.stderr?.length).toBe(MAX_HOOK_OUTPUT_CHARS + TRUNCATED_MARKER.length);
    expect(result.outputTruncated).toBe(true);
  });

  it('reclaims the process on the timeout path even when output was truncated', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand(
        'process.stdout.write("x".repeat(5 * 1024 * 1024)); setTimeout(() => {}, 10000);',
      ),
      {},
      { timeout: 0.5 },
    );

    expect(result.action).toBe('allow');
    expect(result.timedOut).toBe(true);
    expect(result.outputTruncated).toBe(true);
    expect(result.stdout?.length).toBe(MAX_HOOK_OUTPUT_CHARS + TRUNCATED_MARKER.length);
  });

  it('leaves sub-limit output byte-for-byte intact and unmarked', async () => {
    const payload = 'y'.repeat(4096);
    const result = await runHook(
      hostProcess,
      nodeCommand(`process.stdout.write("y".repeat(4096));`),
      {},
      { timeout: 5 },
    );

    expect(result.stdout).toBe(payload);
    expect(result.stdout?.includes(TRUNCATED_MARKER)).toBe(false);
    expect(result.outputTruncated).toBeFalsy();
  });
});

describe('runHook spawn options (Windows console-window regression)', () => {
  it('spawns through the shell with a hidden window and forwards cwd and env', async () => {
    const { service, calls } = stubHostProcess();

    const result = await runHook(service, 'echo hi', {}, {
      timeout: 5,
      cwd: '/repo',
      env: { FOO: 'bar' },
    });

    expect(result.action).toBe('allow');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('echo hi');
    expect(calls[0]?.args).toEqual([]);
    expect(calls[0]?.options).toEqual({
      shell: true,
      cwd: '/repo',
      env: { FOO: 'bar' },
      windowsHide: true,
    });
  });
});

describe('runHook fail-closed paths', () => {
  it('blocks when the hook process cannot be spawned and the trigger fails closed', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.exit(0);'),
      { tool_name: 'Bash' },
      {
        timeout: 5,
        cwd: join(tmpdir(), `kimi-hook-missing-${randomUUID()}`),
        failClosed: true,
      },
    );

    expect(result.action).toBe('block');
    expect(result.errored).toBe(true);
    expect(result.reason).toContain('failed to run');
  });

  it('still allows when the hook process cannot be spawned and the trigger fails open', async () => {
    const result = await runHook(
      hostProcess,
      nodeCommand('process.exit(0);'),
      { tool_name: 'Bash' },
      { timeout: 5, cwd: join(tmpdir(), `kimi-hook-missing-${randomUUID()}`) },
    );

    expect(result.action).toBe('allow');
    expect(result.errored).toBe(true);
  });

  it('blocks when waiting for the hook process rejects and the trigger fails closed', async () => {
    const { service } = stubHostProcess(() => Promise.reject(new Error('wait failed')));

    const result = await runHook(service, 'echo hi', {}, { timeout: 5, failClosed: true });

    expect(result.action).toBe('block');
    expect(result.errored).toBe(true);
    expect(result.error).toContain('wait failed');
  });
});

describe('runHook kill failures', () => {
  it('handles a rejected kill on the timeout path instead of leaving an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const hanging = stubProcess(() => new Promise<number>(() => {}));
      const service = {
        _serviceBrand: undefined,
        spawn: () =>
          Promise.resolve({
            ...hanging,
            kill: () => Promise.reject(new Error('kill failed')),
          }),
      } as unknown as IHostProcessService;

      const result = await runHook(service, 'echo hi', {}, { timeout: 0.01 });

      expect(result.action).toBe('allow');
      expect(result.timedOut).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});
