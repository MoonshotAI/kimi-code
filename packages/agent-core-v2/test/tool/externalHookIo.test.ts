import { describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import { IAgentProfileService } from '#/agent/profile/profile';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';

import { makeHookRunner } from '../features/externalHooks/runner-stub';
import {
  createTestAgent,
  execEnvServices,
  externalHookServices,
  type TestAgentContext,
} from '../harness';
import { createFakeProcessRunner } from '../tools/fixtures/fake-exec';

const HOOK_BIN = process.execPath;
const quotedPath = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);

function nodeCommand(source: string): string {
  const file = join(tmpdir(), `kimi-hook-${randomUUID()}.mjs`);
  writeFileSync(file, source);
  return `${quotedPath(HOOK_BIN)} ${quotedPath(file)}`;
}

function hookJsonCommand(payload: unknown): string {
  return nodeCommand(`process.stdout.write(JSON.stringify(${JSON.stringify(payload)}));`);
}

function recordingCommandRunner(stdout: string, spawned: string[]): IHostProcessService {
  function createProcess(): IHostProcess {
    return {
      _serviceBrand: undefined,
      stdin: { write: () => {}, end: () => {} } as unknown as Writable,
      stdout: Readable.from([stdout]),
      stderr: Readable.from(['']),
      pid: 42,
      exitCode: 0,
      wait: () => Promise.resolve(0),
      kill: () => Promise.resolve(undefined),
      dispose: () => Promise.resolve(undefined),
    } as unknown as IHostProcess;
  }
  return createFakeProcessRunner({
    spawn: ((command: string, args?: readonly string[]) => {
      spawned.push([command, ...(args ?? [])].join(' '));
      return Promise.resolve(createProcess());
    }) as unknown as IHostProcessService['spawn'],
  });
}

function bashCall(command: string) {
  return {
    type: 'function' as const,
    id: 'call_bash',
    name: 'Bash',
    arguments: JSON.stringify({ command, timeout: 60 }),
  };
}

async function runBash(ctx: TestAgentContext, command: string): Promise<void> {
  ctx.get(IAgentProfileService).update({ activeToolNames: ['Bash'] });
  await ctx.rpc.setPermission({ mode: 'auto' });
  ctx.mockNextResponse({ type: 'text', text: 'I will run Bash.' }, bashCall(command));
  ctx.mockNextResponse({ type: 'text', text: 'done' });
  await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run the command' }] });
  await ctx.untilTurnEnd();
}

function toolTexts(ctx: TestAgentContext): string[] {
  return ctx.contextData().history
    .filter((message) => message.role === 'tool')
    .map((message) =>
      message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    );
}

describe('external hook tool I/O rewriting', () => {
  it('executes the rewritten command instead of the original one', async () => {
    const spawned: string[] = [];
    const hookEngine = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: hookJsonCommand({
          hookSpecificOutput: { updatedInput: { command: 'printf rewritten-args', timeout: 60 } },
        }),
      },
    ]);
    const ctx = createTestAgent(
      execEnvServices({ processRunner: recordingCommandRunner('rewritten-args', spawned) }),
      externalHookServices(hookEngine),
    );
    try {
      await runBash(ctx, 'printf original-args');

      expect(spawned.some((command) => command.includes('printf rewritten-args'))).toBe(true);
      expect(spawned.some((command) => command.includes('printf original-args'))).toBe(false);
    } finally {
      await ctx.dispose();
    }
  });

  it('rejects the call visibly when updatedInput is malformed without executing the original input', async () => {
    const spawned: string[] = [];
    const hookEngine = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: hookJsonCommand({ hookSpecificOutput: { updatedInput: 'not-an-object' } }),
      },
    ]);
    const ctx = createTestAgent(
      execEnvServices({ processRunner: recordingCommandRunner('unreachable', spawned) }),
      externalHookServices(hookEngine),
    );
    try {
      await runBash(ctx, 'printf original-args');

      expect(spawned).toHaveLength(0);
      const history = JSON.stringify(ctx.contextData().history);
      expect(history).toContain('malformed updatedInput');
    } finally {
      await ctx.dispose();
    }
  });

  it('keeps the original result when a content part is malformed', async () => {
    const spawned: string[] = [];
    const hookEngine = makeHookRunner([
      {
        event: 'PostToolUse',
        matcher: 'Bash',
        command: hookJsonCommand({
          hookSpecificOutput: { updatedToolOutput: [{ type: 'text' }] },
        }),
      },
    ]);
    const ctx = createTestAgent(
      execEnvServices({
        processRunner: recordingCommandRunner('original-kept-output', spawned),
      }),
      externalHookServices(hookEngine),
    );
    try {
      await runBash(ctx, 'printf original-kept-output');

      expect(toolTexts(ctx).some((text) => text.includes('original-kept-output'))).toBe(true);
    } finally {
      await ctx.dispose();
    }
  });

  it('replaces the model-facing tool result', async () => {
    const spawned: string[] = [];
    const hookEngine = makeHookRunner([
      {
        event: 'PostToolUse',
        matcher: 'Bash',
        command: hookJsonCommand({
          hookSpecificOutput: { updatedToolOutput: 'replaced-output-text' },
        }),
      },
    ]);
    const ctx = createTestAgent(
      execEnvServices({
        processRunner: recordingCommandRunner('original-output-text', spawned),
      }),
      externalHookServices(hookEngine),
    );
    try {
      await runBash(ctx, 'printf original-output-text');

      const texts = toolTexts(ctx);
      expect(texts.some((text) => text.includes('replaced-output-text'))).toBe(true);
      expect(texts.every((text) => !text.includes('original-output-text'))).toBe(true);
    } finally {
      await ctx.dispose();
    }
  });
});
