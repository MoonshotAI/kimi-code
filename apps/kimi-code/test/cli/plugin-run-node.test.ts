import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { KIMI_PLUGIN_BACKEND_MODULE_ENV } from '@moonshot-ai/agent-core-v2';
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

  it('rejects entries that resolve outside KIMI_PLUGIN_ROOT via symlink even in backend module mode', async () => {
    const outsideScript = path.join(outsideDir, 'outside.mjs');
    await writeFile(outsideScript, 'export default {};\n', 'utf8');
    const linked = path.join(pluginRoot, 'linked.mjs');
    await symlink(outsideScript, linked);

    vi.stubEnv('KIMI_PLUGIN_ROOT', pluginRoot);
    vi.stubEnv(KIMI_PLUGIN_BACKEND_MODULE_ENV, '1');

    await expect(runPluginNodeEntry(linked, [])).rejects.toThrow(
      /must be inside KIMI_PLUGIN_ROOT/,
    );
  });

  it('hosts a plugin backend module over stdin/stdout when KIMI_PLUGIN_BACKEND_MODULE=1', async () => {
    const entryPath = path.join(pluginRoot, 'backend.mjs');
    await writeFile(
      entryPath,
      [
        'export default {',
        '  async pingNote(args, ctx) {',
        '    return { msg: args.msg, caller: ctx.caller ?? null, pluginRoot: ctx.pluginRoot ?? null };',
        '  }',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );

    vi.stubEnv('KIMI_PLUGIN_ROOT', pluginRoot);
    vi.stubEnv(KIMI_PLUGIN_BACKEND_MODULE_ENV, '1');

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
          id: 'req-1',
          type: 'call',
          method: 'pingNote',
          args: { msg: 'line1\u2028line2\u2029ok' },
          hasArgs: true,
          ctx: { caller: 'ui', pluginId: 'sample-notes', pluginRoot },
        })}\n`,
      );
      fakeStdin.end();
      await runPromise;

      const reply = JSON.parse(Buffer.concat(chunks).toString('utf8').trim()) as {
        id: string;
        ok: boolean;
        result: Record<string, unknown>;
      };
      expect(reply).toEqual({
        id: 'req-1',
        ok: true,
        result: {
          msg: 'line1\u2028line2\u2029ok',
          caller: 'ui',
          pluginRoot,
        },
      });
    } finally {
      stdinSpy.mockRestore();
      stdoutSpy.mockRestore();
    }
  });
});
