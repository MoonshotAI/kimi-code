import { nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, vi } from 'vitest';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runHook } from '#/features/externalHooks/internal/runHook';
import { renderUserPromptHookResult } from '#/features/externalHooks/internal/userPrompt';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

const hostProcess = new HostProcessService();

describe('runHook process runner', () => {
  it('runs the hook in the given cwd with hook env layered over the parent environment', async () => {
    vi.stubEnv('KIMI_HOOK_PARENT_ENV', 'inherited');
    const cwd = await mkdtemp(join(tmpdir(), 'kimi-hook-cwd-'));
    try {
      await writeFile(join(cwd, 'marker.txt'), 'in-cwd');
      const result = await runHook(
        hostProcess,
        nodeShellCommand(
          'process.stdout.write(JSON.stringify([require("node:fs").readFileSync("marker.txt", "utf8"), process.env.KIMI_HOOK_PARENT_ENV, process.env.FOO]));',
        ),
        {},
        { timeout: 5, cwd, env: { FOO: 'bar' } },
      );

      expect(result.action).toBe('allow');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout ?? '')).toEqual(['in-cwd', 'inherited', 'bar']);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('returns allow when the hook exits 0 and captures stdout', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write("ok\\n");'),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
    expect(result.stdout?.trim()).toBe('ok');
  });

  it('parses stdout JSON message into a hook result message', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write(JSON.stringify({ message: "hook says hi" }));'),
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
      nodeShellCommand('process.stdout.write("{}");'),
      {},
      { timeout: 5 },
    );
    expect(emptyObject.action).toBe('allow');
    expect(emptyObject.message).toBeUndefined();
    expect(emptyObject.structuredOutput).toBe(true);

    const emptyHookSpecificOutput = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write(JSON.stringify({ hookSpecificOutput: {} }));'),
      {},
      { timeout: 5 },
    );
    expect(emptyHookSpecificOutput.action).toBe('allow');
    expect(emptyHookSpecificOutput.message).toBeUndefined();
    expect(emptyHookSpecificOutput.structuredOutput).toBe(true);

    expect(renderUserPromptHookResult([emptyObject, emptyHookSpecificOutput])).toBeUndefined();

    const continueOnly = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write(JSON.stringify({ continue: true }));'),
      {},
      { timeout: 5 },
    );
    expect(renderUserPromptHookResult([continueOnly])).toBeUndefined();

    const plainText = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write("hook note");'),
      {},
      { timeout: 5 },
    );
    const secondNote = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write("second note");'),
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
      nodeShellCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Org compliance rule." } }));',
      ),
      {},
      { timeout: 5 },
    );
    const visible = await runHook(
      hostProcess,
      nodeShellCommand('process.stdout.write("visible note");'),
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
      nodeShellCommand('process.stderr.write("blocked\\n"); process.exit(2);'),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('block');
    expect(result.reason).toContain('blocked');
  });

  it('returns allow on non-zero, non-2 exit codes', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand('process.exit(1);'),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );

    expect(result.action).toBe('allow');
  });

  it('returns allow with timedOut=true when the command exceeds the timeout', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand('setTimeout(() => {}, 10000);'),
      { tool_name: 'Bash' },
      { timeout: 0.05 },
    );

    expect(result.action).toBe('allow');
    expect(result.timedOut).toBe(true);
  });

  it('parses stdout JSON permissionDecision=deny into a block result with the supplied reason', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand(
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
      nodeShellCommand([
        'let input = "";',
        'process.stdin.on("data", (chunk) => { input += chunk; });',
        'process.stdin.on("end", () => {',
        '  const parsed = JSON.parse(input);',
        '  process.stdout.write(parsed.tool_name);',
        '});',
      ].join('\n')),
      { tool_name: 'Write' },
      { timeout: 5 },
    );

    expect(result.stdout?.trim()).toBe('Write');
  });

  it('extracts hookSpecificOutput.additionalContext from structured output', async () => {
    const result = await runHook(
      hostProcess,
      nodeShellCommand(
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
      nodeShellCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedInput: { command: "ls" } } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(valid.updatedInput).toEqual({ command: 'ls' });
    expect(valid.invalidUpdatedInput).toBeUndefined();

    const invalid = await runHook(
      hostProcess,
      nodeShellCommand(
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
      nodeShellCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: "replaced" } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(text.updatedToolOutput).toBe('replaced');
    expect(text.invalidUpdatedToolOutput).toBeUndefined();

    const parts = await runHook(
      hostProcess,
      nodeShellCommand(
        'process.stdout.write(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: [{ type: "text", text: "part" }] } }));',
      ),
      { tool_name: 'Bash' },
      { timeout: 5 },
    );
    expect(parts.updatedToolOutput).toEqual([{ type: 'text', text: 'part' }]);

    const invalid = await runHook(
      hostProcess,
      nodeShellCommand(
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
      nodeShellCommand(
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
