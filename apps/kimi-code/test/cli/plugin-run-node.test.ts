import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { KIMI_PLUGIN_MCP_MODULE_ENV } from '@moonshot-ai/agent-core-v2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runPluginNodeEntry } from '#/cli/sub/plugin-run-node';

describe('runPluginNodeEntry', () => {
  let pluginRoot: string;
  let outsideDir: string;

  beforeEach(async () => {
    pluginRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'kimi-cli-plugin-root-')));
    outsideDir = await realpath(await mkdtemp(path.join(tmpdir(), 'kimi-cli-plugin-outside-')));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(pluginRoot, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  });

  it('rejects entries that resolve outside KIMI_PLUGIN_ROOT via symlink even in MCP module mode', async () => {
    const outsideScript = path.join(outsideDir, 'outside.mjs');
    await writeFile(outsideScript, 'export default { tools: {} };\n', 'utf8');
    const linked = path.join(pluginRoot, 'linked.mjs');
    await symlink(outsideScript, linked);

    vi.stubEnv('KIMI_PLUGIN_ROOT', pluginRoot);
    vi.stubEnv(KIMI_PLUGIN_MCP_MODULE_ENV, '1');

    await expect(runPluginNodeEntry(linked, [])).rejects.toThrow(
      /must be inside KIMI_PLUGIN_ROOT/,
    );
  });

  it('hosts a plugin MCP module over stdin/stdout when KIMI_PLUGIN_MCP_MODULE=1', async () => {
    const entryPath = path.join(pluginRoot, 'server.mjs');
    await writeFile(
      entryPath,
      [
        'export default {',
        '  tools: {',
        '    ping_note: {',
        '      description: "Ping note",',
        '      inputSchema: { type: "object", properties: { msg: { type: "string" } } },',
        '      async handler(args, ctx) {',
        '        return { msg: args.msg, caller: ctx.caller ?? null };',
        '      }',
        '    }',
        '  }',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );

    vi.stubEnv('KIMI_PLUGIN_ROOT', pluginRoot);
    vi.stubEnv(KIMI_PLUGIN_MCP_MODULE_ENV, '1');

    const fakeStdin = new PassThrough();
    const fakeStdout = new PassThrough();
    const chunks: Buffer[] = [];
    fakeStdout.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });

    const stdinSpy = vi
      .spyOn(process, 'stdin', 'get')
      .mockReturnValue(fakeStdin as unknown as typeof process.stdin);
    const stdoutSpy = vi
      .spyOn(process, 'stdout', 'get')
      .mockReturnValue(fakeStdout as unknown as typeof process.stdout);

    try {
      const runPromise = runPluginNodeEntry(entryPath, []);
      fakeStdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'ping_note',
            arguments: { msg: 'line1\u2028line2\u2029ok' },
            _meta: { kimi: { caller: 'agent', pluginId: 'sample-notes' } },
          },
        })}\n`,
      );
      fakeStdin.end();
      await runPromise;

      const reply = JSON.parse(Buffer.concat(chunks).toString('utf8').trim()) as {
        id: number;
        result: { content: Array<{ text: string }> };
      };
      expect(reply.id).toBe(1);
      expect(JSON.parse(reply.result.content[0]!.text)).toEqual({
        msg: 'line1\u2028line2\u2029ok',
        caller: 'agent',
      });
    } finally {
      stdinSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });
});
