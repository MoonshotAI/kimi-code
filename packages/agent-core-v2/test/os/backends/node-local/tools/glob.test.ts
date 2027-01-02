import { globSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, type Writable } from 'node:stream';

import { rgPath } from '@vscode/ripgrep';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureRgPath } from '#/os/backends/node-local/tools/rgLocator';
import { type PathClass } from '#/tool/path-access';
import {
  prepareNativeTool,
  runNativeTool,
  type NativeToolRunResult,
} from '../../../../tools/fixtures/execute-tool';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { stubWorkspaceContext } from '../../../../session/workspaceContext/stub-workspace-context';
import { stubAgentEnvironment } from '../../../../environment/stubs';
import {
  type GlobInput,
  GlobInputSchema,
  DEFAULT_HEAD_LIMIT,
  WINDOWS_PATH_HINT,
} from '#/features/files/tools/glob/glob';
import { GlobTool, splitCompletePaths } from '#/features/files/tools/glob/globTool';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { HostFileStat, IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { probeHostEnvironmentFromNode } from '#/_base/execEnv/environmentProbe';
import type { ITelemetryService, TelemetryProperties } from '#/app/telemetry/telemetry';

vi.mock('#/os/backends/node-local/tools/rgLocator', () => ({
  ensureRgPath: vi.fn(async (): Promise<{ path: string; source: string }> => ({
    path: 'rg',
    source: 'system-path',
  })),
  rgUnavailableMessage: (cause: unknown) =>
    `rg unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
}));

const signal = new AbortController().signal;
const workspace = stubWorkspaceContext('/workspace', ['/extra']);

function dirStat(): HostFileStat {
  return { isFile: false, isDirectory: true, size: 0 };
}

function fileStat(): HostFileStat {
  return { isFile: true, isDirectory: false, size: 0 };
}

function createTestFs(opts: { stat?: ReturnType<typeof vi.fn>; readdir?: ReturnType<typeof vi.fn> } = {}) {
  const stat = opts.stat ?? vi.fn(async (): Promise<HostFileStat> => dirStat());
  const readdir = opts.readdir ?? vi.fn(async (): Promise<readonly string[]> => []);
  const fs = { stat, readdir } as unknown as IHostFileSystem;
  return { fs, stat, readdir };
}

function fakeProcess(stdout: string, stderr = '', exitCode = 0): IHostProcess {
  const stdoutStream = Readable.from([Buffer.from(stdout)]);
  const stderrStream = Readable.from([Buffer.from(stderr)]);
  return {
    _serviceBrand: undefined,
    stdin: { end: vi.fn(), write: vi.fn() } as unknown as Writable,
    stdout: stdoutStream,
    stderr: stderrStream,
    pid: 123,
    exitCode,
    wait: vi.fn().mockResolvedValue(exitCode) as IHostProcess['wait'],
    kill: vi.fn(async () => {}) as IHostProcess['kill'],
    dispose: vi.fn(() => {
      stdoutStream.destroy();
      stderrStream.destroy();
    }) as IHostProcess['dispose'],
  };
}

function execReturning(stdout: string, stderr = '', exitCode = 0) {
  return vi.fn().mockResolvedValue(fakeProcess(stdout, stderr, exitCode));
}

function createTestEnv(opts: { home?: string; pathClass?: PathClass } = {}): IHostEnvironment {
  return {
    _serviceBrand: undefined,
    osKind: 'Linux',
    osArch: 'x86_64',
    osVersion: 'test',
    shellName: 'bash',
    shellPath: '/bin/bash',
    pathClass: opts.pathClass ?? 'posix',
    homeDir: opts.home ?? '/home/test',
    ready: Promise.resolve(),
  };
}

// What the search asks ripgrep about the ignore rules. It fails here, so every result of the main search is kept.
function listsAllowedFiles(args: readonly string[]): boolean {
  return args.includes('--files') && (args.includes('--null') || args.includes('--quiet'));
}

function createTestProcessService(spawn: ReturnType<typeof vi.fn>): IHostProcessService {
  return {
    _serviceBrand: undefined,
    spawn: async (command: string, args: readonly string[], options?: Parameters<IHostProcessService['spawn']>[2]) =>
      listsAllowedFiles(args) ? fakeProcess('', '', 2) : (spawn as unknown as IHostProcessService['spawn'])(command, args, options),
  } as unknown as IHostProcessService;
}

function createEnvironment(
  fs: IHostFileSystem,
  environment: IHostEnvironment,
  process: IHostProcessService,
): IAgentEnvironmentService {
  const backend = Object.assign(
    new FakeEnvironment(
      { environmentId: 'local', generation: 'test' },
      { capabilities: ['fs', 'process'], pathClass: environment.pathClass },
    ),
    { fs, host: environment, process },
  );
  return stubAgentEnvironment(backend);
}

function withCwdOf(exec: ReturnType<typeof vi.fn>): { toHaveBeenCalledWith: (dir: string) => void; toHaveBeenCalled: () => void; not: { toHaveBeenCalled: () => void; toHaveBeenCalledWith: (dir: string) => void } } {
  const cwds = () =>
    (
      exec.mock.calls as unknown as ReadonlyArray<
        readonly [string, readonly string[], { cwd?: string } | undefined]
      >
    )
      .map((call) => call[2]?.cwd)
      .filter((c): c is string => typeof c === 'string');
  return {
    toHaveBeenCalledWith: (dir: string) => expect(cwds()).toContain(dir),
    toHaveBeenCalled: () => expect(cwds().length).toBeGreaterThan(0),
    not: {
      toHaveBeenCalled: () => expect(cwds().length).toBe(0),
      toHaveBeenCalledWith: (dir: string) => expect(cwds()).not.toContain(dir),
    },
  };
}

function execArgs(exec: ReturnType<typeof vi.fn>): string[] {
  return (exec.mock.calls[0] as ReadonlyArray<unknown>)[1] as string[];
}

function telemetryStub(
  events: Array<{ event: string; properties: Record<string, unknown> }>,
): ITelemetryService {
  return {
    _serviceBrand: undefined,
    track: (event, properties) => {
      events.push({ event, properties: properties ?? {} });
    },
    track2: (event, properties) => {
      events.push({ event, properties: (properties as TelemetryProperties | undefined) ?? {} });
    },
    withContext: () => telemetryStub(events),
    setContext: () => {},
    getContext: () => ({}),
    addAppender: () => ({ dispose: () => {} }),
    removeAppender: () => {},
    setEnabled: () => {},
    flush: async () => {},
    shutdown: async () => {},
  };
}

async function execute(tool: GlobTool, args: GlobInput): Promise<NativeToolRunResult> {
  return runNativeTool(tool, { turnId: 0, toolCallId: 'call_glob', args, signal });
}

function toolContentString(result: NativeToolRunResult): string {
  const c = result.output;
  if (typeof c !== 'string') {
    throw new TypeError(`expected string content, got ${typeof c}`);
  }
  return c;
}

function makeTool(
  workspaceConfig: ISessionWorkspaceContext,
  opts: {
    home?: string;
    pathClass?: PathClass;
    exec?: ReturnType<typeof vi.fn>;
    stat?: ReturnType<typeof vi.fn>;
    readdir?: ReturnType<typeof vi.fn>;
    telemetry?: ITelemetryService;
  } = {},
): { tool: GlobTool; exec: ReturnType<typeof vi.fn>; withCwd: ReturnType<typeof withCwdOf> } {
  const exec = opts.exec ?? execReturning('');
  const { fs: testFs } = createTestFs({ stat: opts.stat, readdir: opts.readdir });
  const fs: IHostFileSystem = { ...testFs, realpath: async (path) => path.replaceAll('\\', '/') };
  const processService = createTestProcessService(exec);
  const env = createTestEnv({ home: opts.home, pathClass: opts.pathClass });
  const tool = new GlobTool(
    createEnvironment(fs, env, processService),
    workspaceConfig,
    opts.telemetry ?? noopTelemetryService,
  );
  return { tool, exec, withCwd: withCwdOf(exec) };
}

describe('GlobTool', () => {
  it('exposes current metadata and schema', () => {
    const { tool } = makeTool(workspace);

    expect(tool.name).toBe('Glob');
    expect(tool.parameters).toMatchObject({
      type: 'object',
      properties: { pattern: { type: 'string' } },
    });
    expect(GlobInputSchema.safeParse({ pattern: 'src/**/*.ts' }).success).toBe(true);
    expect(GlobInputSchema.safeParse({ pattern: '*.js', path: '/src' }).success).toBe(true);
  });

  it('is files-only and exposes include_ignored; include_dirs is deprecated and ignored', () => {
    const { tool } = makeTool(workspace);
    const schema = tool.parameters as {
      properties: Record<string, { description?: string; default?: unknown }>;
      required?: string[];
    };

    expect(schema.properties).toHaveProperty('include_ignored');
    expect(schema.properties).toHaveProperty('include_dirs');
    expect(schema.properties['include_dirs']?.default).toBeUndefined();
    expect(schema.required ?? []).not.toContain('include_dirs');
  });

  it('injects the Windows path hint into the description on a win32 backend', () => {
    const { tool } = makeTool(workspace, { pathClass: 'win32' });

    expect(tool.description).toContain(WINDOWS_PATH_HINT);
  });

  it('omits the Windows path hint from the description on a non-Windows backend', () => {
    const { tool } = makeTool(workspace, { pathClass: 'posix' });

    expect(tool.description).not.toContain(WINDOWS_PATH_HINT);
  });

  it('requests reverse modified sort and preserves the rg output order', async () => {
    const exec = execReturning('/workspace/src/new.ts\n/workspace/src/old.ts\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: 'src/**/*.ts', path: '/workspace' });
    const args = execArgs(exec);

    expect(args).toContain('--sortr=modified');
    expect(args).not.toContain('--sort=modified');
    expect(result.output).toBe('src/new.ts\nsrc/old.ts');
    withCwd.toHaveBeenCalledWith('/workspace/src');
  });

  it('uses the backend path class when displaying paths relative to a windows root', async () => {
    const exec = execReturning('C:\\workspace\\src\\old.ts\n');
    const { tool, withCwd } = makeTool(
      stubWorkspaceContext('C:\\workspace'),
      { pathClass: 'win32', exec },
    );

    const result = await execute(tool, { pattern: 'src/**/*.ts', path: 'C:\\WORKSPACE' });

    expect(result.output).toBe('src/old.ts');
    withCwd.toHaveBeenCalledWith('C:/WORKSPACE/src');
  });

  it.each([
    ['C:\\workspace\\src\\*.ts', 'C:/workspace/src', '/*.ts'],
    ['c:/WORKSPACE/src/**/*.ts', 'C:/workspace/src', '/**/*.ts'],
    ['/c/workspace/src/*.ts', 'C:/workspace/src', '/*.ts'],
    ['.\\src\\*.ts', 'C:/workspace/src', '/*.ts'],
    ['C:\\other\\*.ts', 'C:\\workspace', 'C:\\other\\*.ts'],
    ['/src/*.ts', 'C:/workspace/src', '/*.ts'],
    ['src\\**\\*.ts', 'C:/workspace/src', '/**/*.ts'],
    ['**\\{a,b}\\*.ts', 'C:\\workspace', '**/{a,b}/*.ts'],
    ['**/\\[id\\]/*.ts', 'C:\\workspace', '**/\\[id\\]/*.ts'],
    ['/s*/*.ts', 'C:\\workspace', '/s*/*.ts'],
  ])('resolves the windows pattern %s from the search root', async (pattern, folder, expected) => {
    const exec = execReturning('');
    const { tool, withCwd } = makeTool(stubWorkspaceContext('C:\\workspace'), { pathClass: 'win32', exec });

    await execute(tool, { pattern });

    const args = execArgs(exec);
    withCwd.toHaveBeenCalledWith(folder);
    expect(args.filter((_, index) => args[index - 1] === '--glob')).toContain(expected);
  });

  it.each(['secrets/**', './secrets/**', '/workspace/secrets/**'])(
    'applies rules written relative to the search root to %s',
    async (pattern) => {
      const { tool } = makeTool(workspace);

      const preparation = await tool.prepare({ args: { pattern } } as Parameters<GlobTool['prepare']>[0]);

      if (preparation.type !== 'execute') throw new Error('expected an executable preparation');
      const { matchesRule } = preparation.prepared;
      expect(matchesRule?.('secrets/**')).toBe(true);
      expect(matchesRule?.('!secrets/**')).toBe(false);
      expect(matchesRule?.(pattern)).toBe(true);
      expect(matchesRule?.('src/**')).toBe(false);
    },
  );

  it('walks pure-wildcard patterns and gives a continuation for the default page', async () => {
    const stdout =
      Array.from({ length: DEFAULT_HEAD_LIMIT + 5 }, (_, i) => `/workspace/${String(i)}.ts`).join('\n') +
      '\n';
    const exec = execReturning(stdout);
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '**' });

    expect(result.isError).toBeFalsy();
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec).at(-1)).toBe('.');
    expect(result.output).toContain('Continue with the same search arguments and offset=100.');
  });

  it('passes a brace pattern through to a single rg --glob', async () => {
    const exec = execReturning('/workspace/a.ts\n/workspace/shared.ts\n/workspace/shared.tsx\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.{ts,tsx}' });

    expect(result.isError).toBeFalsy();
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec)).toContain('*.{ts,tsx}');
    const output = toolContentString(result);
    expect(output).toContain('a.ts');
    expect(output).toContain('shared.ts');
    expect(output).toContain('shared.tsx');
  });

  it('passes an escaped-brace pattern through unchanged so literal-brace files stay matchable', async () => {
    const exec = execReturning('/workspace/{a,b}.ts\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '\\{a,b\\}.ts' });

    expect(result.isError).toBeFalsy();
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec)).toContain('\\{a,b\\}.ts');
    expect(result.output).toContain('{a,b}.ts');
  });

  it('searches only the current workspace when path is omitted', async () => {
    const exec = execReturning('/workspace/a.ts\n/workspace/shared.ts\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.ts' });

    expect(exec).toHaveBeenCalledTimes(1);
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec).at(-1)).toBe('.');
    expect(result.output).toBe('a.ts\nshared.ts');
  });

  it('keeps results absolute when searching an additional directory', async () => {
    const exec = execReturning('/extra/pkg/a.ts\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: 'pkg/**/*.ts', path: '/extra' });

    expect(result.output).toBe('/extra/pkg/a.ts');
    expect(exec).toHaveBeenCalledTimes(1);
    withCwd.toHaveBeenCalledWith('/extra/pkg');
    expect(execArgs(exec).at(-1)).toBe('.');
  });

  it('adds --no-ignore when include_ignored is true', async () => {
    const exec = execReturning('/workspace/dist/bundle.js\n');
    const { tool } = makeTool(workspace, { exec });

    await execute(tool, { pattern: '*.js', include_ignored: true });

    expect(execArgs(exec)).toContain('--no-ignore');
  });

  it('does not pass --no-ignore by default', async () => {
    const exec = execReturning('/workspace/a.ts\n');
    const { tool } = makeTool(workspace, { exec });

    await execute(tool, { pattern: '*.ts' });

    expect(execArgs(exec)).not.toContain('--no-ignore');
  });

  it('limits the default page and gives the next offset', async () => {
    const stdout =
      Array.from({ length: DEFAULT_HEAD_LIMIT + 1 }, (_, i) => `/workspace/${String(i)}.ts`).join('\n') +
      '\n';
    const exec = execReturning(stdout);
    const { tool } = makeTool(stubWorkspaceContext('/workspace'), { exec });

    const result = await execute(tool, { pattern: '*.ts' });

    expect(result.output).toContain('Continue with the same search arguments and offset=100.');
    expect(result.output).toContain('0.ts');
    expect(result.output).not.toContain(`${String(DEFAULT_HEAD_LIMIT)}.ts`);
  });

  it('offers an all-matches query when the default page is incomplete', async () => {
    const stdout =
      Array.from({ length: DEFAULT_HEAD_LIMIT + 50 }, (_, i) => `/workspace/file_${String(i)}.txt`).join(
        '\n',
      ) + '\n';
    const exec = execReturning(stdout);
    const { tool } = makeTool(stubWorkspaceContext('/workspace'), { exec });

    const result = await execute(tool, { pattern: '*.txt' });

    expect(result.output).toContain('To remove the match-count limit, omit offset and use head_limit=0.');
  });

  it('returns a "Found N matches" footer at exactly DEFAULT_HEAD_LIMIT without truncation', async () => {
    const stdout =
      Array.from({ length: DEFAULT_HEAD_LIMIT }, (_, i) => `/workspace/test_${String(i)}.py`).join('\n') +
      '\n';
    const exec = execReturning(stdout);
    const { tool } = makeTool(stubWorkspaceContext('/workspace'), { exec });

    const result = await execute(tool, { pattern: '*.py' });

    expect(result.output).not.toContain('Only the first');
    expect(result.output).toContain(`Found ${String(DEFAULT_HEAD_LIMIT)} matches`);
  });

  it.each([2, 10])('distinguishes an exhausted page at offset=%s from a search with no matches', async (offset) => {
    const { tool } = makeTool(workspace, { exec: execReturning('/workspace/a.ts\n/workspace/b.ts\n') });
    const result = await execute(tool, GlobInputSchema.parse({ pattern: '*.ts', offset }));
    expect(result.output).toBe(`No more matches at offset=${String(offset)} in the current result set (2 matches).`);
  });

  it.each([0, 1, 3])('keeps traversal warnings and partial counts on the page at offset=%s', async (offset) => {
    const { tool } = makeTool(workspace, {
      exec: execReturning('/workspace/a.ts\n/workspace/b.ts\n/workspace/c.ts\n', 'rg: ./locked: Permission denied', 2),
    });
    const result = await execute(tool, GlobInputSchema.parse({ pattern: '*.ts', offset, head_limit: 1 }));
    expect(result.output).toContain('Permission denied');
    expect(result.output).toContain('partial result set');
    expect(result.output).not.toContain('No matches found');
    if (offset < 3) expect(result.output).toContain('of 3 collected matches (partial result set).');
    else expect(result.output).toContain('No more matches at offset=3');
  });

  it.each([
    { head_limit: 1, expected: ['b.ts'] },
    { head_limit: 0, expected: ['b.ts', 'c.ts'] },
  ])('applies head_limit=$head_limit and offset after sensitive filtering', async ({ head_limit, expected }) => {
    const { tool } = makeTool(workspace, {
      exec: execReturning('/workspace/.env\n/workspace/a.ts\n/workspace/.aws/credentials\n/workspace/b.ts\n/workspace/c.ts\n'),
    });
    const result = await execute(tool, GlobInputSchema.parse({ pattern: '**', offset: 1, head_limit }));
    const text = toolContentString(result);
    expect(text.split('\n').filter((line) => line.endsWith('.ts'))).toEqual(expected);
    expect(text).not.toContain('.env');
    expect(text).not.toContain('credentials');
    expect(text).toContain('of 3.');
  });

  it.each([0, -1])('does not present a capped capture as complete or unreadable with exit code %s', async (exitCode) => {
    const exec = vi.fn(async () => fakeProcess(`/workspace/${'x'.repeat(200)}.ts\n`.repeat(50_000), '', exitCode));
    const { tool } = makeTool(workspace, { exec });
    const result = await execute(tool, GlobInputSchema.parse({ pattern: '*.ts', head_limit: 0 }));
    expect(result.output).toContain('stdout truncated');
    expect(result.output).toContain('collected matches (partial result set)');
    expect(result.output).not.toContain('Continue with');
    expect(toolContentString(result).includes('some directories could not be read')).toBe(false);
    const process = await exec.mock.results[0]!.value as IHostProcess;
    expect(process.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('keeps the timeout warning when the requested page has no collected matches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let finish!: (code: number) => void;
      const completion = new Promise<number>((resolve) => { finish = resolve; });
      const proc = fakeProcess('/workspace/a.ts\n');
      const { tool } = makeTool(workspace, {
        exec: vi.fn().mockResolvedValue({
          ...proc,
          exitCode: null,
          wait: () => completion,
          kill: async () => { finish(143); },
        }),
      });
      const pending = execute(tool, GlobInputSchema.parse({ pattern: '*.ts', offset: 1 }));
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;
      expect(result.output).toContain('Glob timed out');
      expect(result.output).toContain('No more matches at offset=1 in the collected partial result set');
      expect(result.output).not.toContain('No matches found');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, 60_000])('keeps expanded paths within spill retention and continues with head_limit=%s', async (head_limit) => {
    const root = `/${'r'.repeat(180)}`;
    const names = Array.from({ length: 60_000 }, (_, i) => `file-${String(i).padStart(6, '0')}.ts`);
    const stdout = names.map((name) => `./${name}`).join('\n') + '\n';
    const { tool } = makeTool(workspace, { exec: vi.fn(async () => fakeProcess(stdout)) });
    const first = toolContentString(await execute(tool, { pattern: '*.ts', path: root, head_limit }));
    expect(first.length).toBeLessThanOrEqual(10_000_000);
    expect(first).toContain('Character limit reached; only complete paths are returned.');
    expect(first).not.toContain('head_limit=0');
    const next = /Continue with the same search arguments and offset=(\d+)\./.exec(first)?.[1];
    expect(next).toBeDefined();
    const second = toolContentString(await execute(tool, {
      pattern: '*.ts', path: root, head_limit, offset: Number(next),
    }));
    expect(second.length).toBeLessThanOrEqual(10_000_000);
    expect(second).not.toContain('Continue with');
    const recovered = [...first.split('\n'), ...second.split('\n')].filter((line) => line.startsWith('/'));
    expect(recovered).toEqual(names.map((name) => `${root}/${name}`));
  });

  it('filters sensitive files from results', async () => {
    const exec = execReturning('/workspace/.env\n/workspace/src/a.ts\n');
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: 'src/**' });

    expect(result.output).toContain('src/a.ts');
    expect(result.output).not.toContain('.env');
    expect(result.output).toContain('Filtered 1 sensitive file');
  });

  it('says that only sensitive files matched instead of claiming that nothing did', async () => {
    const exec = execReturning('/workspace/.env\n/workspace/app/.env.production\n');
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '**/.env*' });

    expect(result.output).toBe('No non-sensitive matches found (2 sensitive file(s) filtered).');
  });

  it('applies a permission rule to the pattern that the model searches for', async () => {
    const { tool } = makeTool(workspace);
    const preparation = await prepareNativeTool(tool, { pattern: 'src/**/*.ts' });
    if (preparation === undefined) throw new TypeError('expected runnable preparation');

    expect(preparation.prepared.matchesRule?.('src/**')).toBe(true);
    expect(preparation.prepared.matchesRule?.('docs/**')).toBe(false);
    expect(preparation.prepared.matchesRule?.('!src/**')).toBe(false);
  });

  it('surfaces the raw spawn error when rg cannot be spawned', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('spawn rg ENOENT'));
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.ts' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('spawn rg ENOENT');
    expect(result.output).not.toContain('Glob failed');
  });

  it('retries once single-threaded when rg fails with EAGAIN (os error 11)', async () => {
    const exec = vi
      .fn()
      .mockResolvedValueOnce(
        fakeProcess('', 'rg: thread pool: Resource temporarily unavailable (os error 11)', 2),
      )
      .mockResolvedValueOnce(fakeProcess('/workspace/a.ts\n', '', 0));
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.ts', path: '/workspace' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('a.ts');
    expect(exec).toHaveBeenCalledTimes(2);
    const retryArgs = (exec.mock.calls[1] as ReadonlyArray<unknown>)[1] as string[];
    expect(retryArgs).toContain('-j');
    expect(retryArgs).toContain('1');
  });

  it('surfaces an actionable error and tracks telemetry when rg is unavailable', async () => {
    vi.mocked(ensureRgPath).mockRejectedValueOnce(
      new Error('ripgrep (rg) is not available on PATH'),
    );
    const events: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const exec = vi.fn();
    const { tool } = makeTool(workspace, { exec, telemetry: telemetryStub(events) });

    const result = await execute(tool, { pattern: '*.ts' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('rg unavailable: ripgrep (rg) is not available on PATH');
    expect(exec).not.toHaveBeenCalled();
    expect(events).toContainEqual({
      event: 'glob_tool_rg_fallback',
      properties: { outcome: 'failed' },
    });
  });

  it('tracks when glob uses a non-system ripgrep fallback', async () => {
    vi.mocked(ensureRgPath).mockResolvedValueOnce({
      path: '/mock/rg',
      source: 'share-bin-downloaded',
    });
    const events: Array<{ event: string; properties: Record<string, unknown> }> = [];
    const exec = execReturning('/workspace/a.ts\n');
    const { tool } = makeTool(workspace, { exec, telemetry: telemetryStub(events) });

    const result = await execute(tool, { pattern: '*.ts' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('a.ts');
    expect((exec.mock.calls[0] as ReadonlyArray<unknown>)[0]).toBe('/mock/rg');
    expect(events).toContainEqual({
      event: 'glob_tool_rg_fallback',
      properties: { source: 'share-bin-downloaded', outcome: 'resolved' },
    });
  });

  it('spawns the rg probe and the rg run in the session workspace cwd', async () => {
    const actual = await vi.importActual<typeof import('#/os/backends/node-local/tools/rgLocator')>(
      '#/os/backends/node-local/tools/rgLocator',
    );
    vi.mocked(ensureRgPath).mockImplementationOnce(actual.ensureRgPath);
    const exec = vi.fn(async (_command: string, args: readonly string[] = [], _options?: { cwd?: string }) =>
      args[0] === '--version' ? fakeProcess('ripgrep 15.0.0\n') : fakeProcess('/workspace/src/a.ts\n'),
    );
    const { fs } = createTestFs();
    const processService = createTestProcessService(exec);
    const backend = Object.assign(
      new FakeEnvironment(
        { environmentId: 'ssh-dev', generation: 'rg-probe-cwd' },
        { capabilities: ['fs', 'process'], pathClass: 'posix' },
      ),
      { fs, host: createTestEnv({ home: '/home/remote' }), process: processService },
    );
    const tool = new GlobTool(stubAgentEnvironment(backend), workspace, noopTelemetryService);

    const result = await execute(tool, { pattern: '**/*.ts' });

    expect(result.isError).not.toBe(true);
    expect(result.output).toContain('src/a.ts');
    expect(exec.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(exec.mock.calls[0]?.[0]).toBe('rg');
    expect(exec.mock.calls[0]?.[1]).toEqual(['--version']);
    for (const call of exec.mock.calls) {
      expect(call[2]?.cwd).toBe('/workspace');
    }
  });

  describe('skills / additional dirs', () => {
    const skillsWorkspace = stubWorkspaceContext('/workspace', ['/skills']);

    it('searches inside a registered additionalDir entry', async () => {
      const exec = execReturning('/skills/read_content.py\n/skills/utils.py\n');
      const { tool, withCwd } = makeTool(skillsWorkspace, { exec });

      const result = await execute(tool, { pattern: '*.py', path: '/skills' });

      expect(result.output).toContain('/skills/read_content.py');
      expect(result.output).toContain('/skills/utils.py');
      withCwd.toHaveBeenCalledWith('/skills');
      expect(execArgs(exec).at(-1)).toBe('.');
    });

    it('searches inside a subdirectory of an additionalDir entry', async () => {
      const exec = execReturning('/skills/feishu/scripts/read_content.py\n');
      const { tool, withCwd } = makeTool(skillsWorkspace, { exec });

      const result = await execute(tool, {
        pattern: '*.py',
        path: '/skills/feishu/scripts',
      });

      expect(result.output).toContain('/skills/feishu/scripts/read_content.py');
      withCwd.toHaveBeenCalledWith('/skills/feishu/scripts');
    });

    it('rejects a relative path that escapes both workspace and additionalDirs', async () => {
      const exec = vi.fn();
      const { tool, withCwd } = makeTool(
        stubWorkspaceContext('/workspace/project', ['/skills']),
        { exec },
      );

      const result = await execute(tool, { pattern: '*.py', path: '../../tmp/evil' });

      expect(result).toMatchObject({ isError: true });
      expect(result.output).toContain('absolute path');
      expect(exec).not.toHaveBeenCalled();
      withCwd.not.toHaveBeenCalled();
    });

    it('accepts a path inside a deeply nested additionalDir entry', async () => {
      const exec = execReturning('/skills/my-skill/scripts/helper.py\n');
      const { tool, withCwd } = makeTool(skillsWorkspace, { exec });

      const result = await execute(tool, {
        pattern: '*.py',
        path: '/skills/my-skill/scripts',
      });

      expect(result.output).toContain('/skills/my-skill/scripts/helper.py');
      withCwd.toHaveBeenCalledWith('/skills/my-skill/scripts');
    });
  });

  it('walks "**/" prefix patterns with a literal anchor', async () => {
    const exec = execReturning('/workspace/a.py\n/workspace/sub/b.py\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '**/*.py' });

    expect(result.isError).toBeFalsy();
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec)).toContain('**/*.py');
    expect(result.output).toContain('a.py');
    expect(result.output).toContain('sub/b.py');
  });

  it('walks safe recursive patterns with a literal subdirectory anchor', async () => {
    const exec = execReturning(
      [
        '/workspace/src/main.py',
        '/workspace/src/utils.py',
        '/workspace/src/main/app.py',
        '/workspace/src/main/config.py',
        '/workspace/src/test/test_app.py',
        '/workspace/src/test/test_config.py',
      ].join('\n') + '\n',
    );
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: 'src/**/*.py', path: '/workspace' });

    expect(result.output).toContain('src/main.py');
    expect(result.output).toContain('src/utils.py');
    expect(result.output).toContain('src/main/app.py');
    expect(result.output).toContain('src/main/config.py');
    expect(result.output).toContain('src/test/test_app.py');
    expect(result.output).toContain('src/test/test_config.py');
  });

  it('surfaces an explicit no-match message when rg exits 1', async () => {
    const exec = execReturning('', '', 1);
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.xyz', path: '/workspace' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('No matches found');
  });

  it('keeps complete paths and surfaces a warning when rg exits 2 after traversal errors', async () => {
    const exec = execReturning(
      '/workspace/a.ts\n/workspace/src/b.ts\n',
      'rg: ./locked: Permission denied (os error 13)',
      2,
    );
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.ts', path: '/workspace' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('a.ts');
    expect(result.output).toContain('src/b.ts');
    expect(result.output).toContain('Glob completed with warnings');
    expect(result.output).toContain('Permission denied');
  });

  it('keeps ripgrep errors hard failures when no complete path is produced', async () => {
    const exec = execReturning('', 'error: invalid glob', 2);
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '[', path: '/workspace' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('Glob failed: error: invalid glob');
  });

  it('reports "does not exist" when the search directory is missing', async () => {
    const stat = vi.fn(async (): Promise<HostFileStat> => {
      throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
    });
    const exec = vi.fn();
    const { tool, withCwd } = makeTool(workspace, { exec, stat });

    const result = await execute(tool, { pattern: '*.py', path: '/workspace/nonexistent' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('does not exist');
    expect(exec).not.toHaveBeenCalled();
    withCwd.not.toHaveBeenCalled();
  });

  it('reports "is not a directory" when the search target is a file', async () => {
    const stat = vi.fn(async (): Promise<HostFileStat> => fileStat());
    const exec = vi.fn();
    const { tool, withCwd } = makeTool(workspace, { exec, stat });

    const result = await execute(tool, { pattern: '*.py', path: '/workspace/file.txt' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('is not a directory');
    expect(exec).not.toHaveBeenCalled();
    withCwd.not.toHaveBeenCalled();
  });

  it('surfaces non-ENOENT stat failures before spawning rg', async () => {
    const stat = vi.fn(async (): Promise<HostFileStat> => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    const exec = vi.fn();
    const { tool, withCwd } = makeTool(workspace, { exec, stat });

    const result = await execute(tool, { pattern: '*.py', path: '/workspace/locked' });

    expect(result).toMatchObject({ isError: true });
    expect(result.output).toContain('EACCES: permission denied');
    expect(exec).not.toHaveBeenCalled();
    withCwd.not.toHaveBeenCalled();
  });

  it('walks "**/" patterns with literal subdirectory anchors after the prefix', async () => {
    const exec = execReturning('/workspace/src/main/app.py\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '**/main/*.py' });

    expect(result.isError).toBeFalsy();
    withCwd.toHaveBeenCalledWith('/workspace');
    expect(execArgs(exec)).toContain('**/main/*.py');
    expect(result.output).toContain('src/main/app.py');
  });

  it('matches dotfiles like .gitlab-ci.yml under a simple "*.yml" pattern', async () => {
    const exec = execReturning('/workspace/.gitlab-ci.yml\n/workspace/config.yml\n');
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.yml' });

    expect(result.output).toContain('.gitlab-ci.yml');
    expect(result.output).toContain('config.yml');
  });

  it('descends into hidden directories under a recursive pattern', async () => {
    const exec = execReturning('/workspace/src/.config/settings.yml\n');
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: 'src/**/*.yml' });

    expect(result.output).toContain('src/.config/settings.yml');
  });

  it('matches files inside an explicitly addressed hidden directory', async () => {
    const exec = execReturning('/workspace/.github/workflows/ci.yml\n');
    const { tool } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '.github/**/*.yml' });

    expect(result.output).toContain('.github/workflows/ci.yml');
  });

  it('shows absolute paths when explicit search root is outside all workspace roots', async () => {
    const exec = execReturning('/extra/test.py\n');
    const { tool, withCwd } = makeTool(
      stubWorkspaceContext('/workspace'),
      { exec },
    );

    const result = await execute(tool, { pattern: '*.py', path: '/extra' });
    expect(result.isError).toBeFalsy();
    expect(result.output).toBe('/extra/test.py');
    withCwd.toHaveBeenCalledWith('/extra');
  });

  it('keeps absolute paths when explicit search root is an additionalDir', async () => {
    const registered = stubWorkspaceContext('/workspace', ['/extra']);
    const exec = execReturning('/extra/test.py\n');
    const { tool } = makeTool(registered, { exec });

    const result = await execute(tool, { pattern: '*.py', path: '/extra' });
    expect(result.isError).toBeFalsy();
    expect(result.output).toBe('/extra/test.py');
  });

  it('allows a relative path argument that resolves inside the workspace', async () => {
    const exec = execReturning('/workspace/relative/path/test.py\n');
    const { tool, withCwd } = makeTool(workspace, { exec });

    const result = await execute(tool, { pattern: '*.py', path: 'relative/path' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('test.py');
    withCwd.toHaveBeenCalledWith('/workspace/relative/path');
    expect(execArgs(exec).at(-1)).toBe('.');
  });

  it('expands a leading "~/" path before searching outside the workspace', async () => {
    const exec = execReturning('');
    const { tool, withCwd } = makeTool(
      stubWorkspaceContext('/workspace'),
      { home: '/home/test', exec },
    );

    const result = await execute(tool, { pattern: '*.py', path: '~/' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toBe('No matches found');
    withCwd.toHaveBeenCalledWith('/home/test');
    expect(execArgs(exec).at(-1)).toBe('.');
  });

  it('allows a path sharing the workspace prefix when it is absolute', async () => {
    const exec = execReturning('');
    const { tool, withCwd } = makeTool(
      stubWorkspaceContext('/parent/workdir'),
      { exec },
    );

    const result = await execute(tool, { pattern: '*.py', path: '/parent/workdir-sneaky' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toBe('No matches found');
    withCwd.toHaveBeenCalledWith('/parent/workdir-sneaky');
    expect(execArgs(exec).at(-1)).toBe('.');
  });

});

describe('splitCompletePaths', () => {
  it('keeps every line when output is complete (trailing newline)', () => {
    expect(splitCompletePaths('/a/b.ts\n/c/d.ts\n', false)).toEqual(['/a/b.ts', '/c/d.ts']);
  });

  it('keeps every line when output is complete even if flagged truncated', () => {
    expect(splitCompletePaths('/a/b.ts\n/c/d.ts\n', true)).toEqual(['/a/b.ts', '/c/d.ts']);
  });

  it('drops a half-written trailing path when output is truncated', () => {
    expect(splitCompletePaths('/a/b.ts\n/c/d.t', true)).toEqual(['/a/b.ts']);
  });

  it('keeps the trailing path when output is not flagged truncated', () => {
    expect(splitCompletePaths('/a/b.ts\n/c/d.ts', false)).toEqual(['/a/b.ts', '/c/d.ts']);
  });

  it('returns an empty list when truncated output has no complete line', () => {
    expect(splitCompletePaths('/partial-no-newline', true)).toEqual([]);
  });
});

describe('GlobTool integration (real ripgrep)', () => {

  let tmpDir: string | undefined;
  let realEnv: IHostEnvironment;
  let realProcessService: IHostProcessService;
  let realFs: IHostFileSystem;
  let tool: GlobTool;

  beforeEach(async () => {
    vi.mocked(ensureRgPath).mockResolvedValue({ path: rgPath, source: 'system-path' });
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-rg-'));
    const info = await probeHostEnvironmentFromNode();
    realEnv = {
      _serviceBrand: undefined,
      osKind: info.osKind,
      osArch: info.osArch,
      osVersion: info.osVersion,
      shellName: info.shellName,
      shellPath: info.shellPath,
      pathClass: info.pathClass,
      homeDir: info.homeDir,
      ready: Promise.resolve(),
    };
    realProcessService = new HostProcessService();
    realFs = new HostFileSystem();
    tool = new GlobTool(createEnvironment(realFs, realEnv, realProcessService), stubWorkspaceContext(tmpDir!), noopTelemetryService);
  });

  afterEach(async () => {
    if (tmpDir !== undefined) {
      await fs.rm(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  async function touch(rel: string, mtime: Date): Promise<void> {
    const full = path.join(tmpDir!, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, '');
    await fs.utimes(full, mtime, mtime);
  }

  it('continues through every match beyond the default page without duplicates', async () => {
    const expected = Array.from({ length: 347 }, (_, index) => `file-${String(index).padStart(3, '0')}.ts`);
    await Promise.all(expected.map((name, index) => touch(name, new Date(1_700_000_000_000 - index * 1000))));
    const recovered: string[] = [];
    for (const offset of [0, 100, 200, 300]) {
      const result = await execute(tool, GlobInputSchema.parse({ pattern: '*.ts', offset }));
      expect(result.isError).not.toBe(true);
      const text = toolContentString(result);
      recovered.push(...text.split('\n').filter((line) => /^file-\d+\.ts$/.test(line)));
      expect(text).toContain(`Showing matches ${String(offset + 1)}–${String(Math.min(offset + 100, 347))} of 347.`);
      if (offset < 300) expect(text).toContain(`offset=${String(offset + 100)}`);
      else expect(text).not.toContain('Continue with');
    }
    expect(recovered).toEqual(expected);
  });

  it('returns files newest-first by modification time (--sortr=modified)', async () => {
    await touch('old.ts', new Date('2020-01-01T00:00:00Z'));
    await touch('mid.ts', new Date('2022-01-01T00:00:00Z'));
    await touch('new.ts', new Date('2024-01-01T00:00:00Z'));

    const result = await execute(tool, { pattern: '*.ts', path: tmpDir! });

    expect(result.output).toBe('new.ts\nmid.ts\nold.ts');
  });

  it('treats a bare pattern (no slash) as recursive across subdirectories', async () => {
    await touch('root.ts', new Date('2024-01-01T00:00:00Z'));
    await touch('src/a.ts', new Date('2023-01-01T00:00:00Z'));
    await touch('src/sub/b.ts', new Date('2022-01-01T00:00:00Z'));

    const result = await execute(tool, { pattern: '*.ts', path: tmpDir! });

    expect(result.output).toContain('root.ts');
    expect(result.output).toContain('src/a.ts');
    expect(result.output).toContain('src/sub/b.ts');
  });

  it('matches brace alternatives across directories', async () => {
    await touch('src/a.ts', new Date('2024-01-01T00:00:00Z'));
    await touch('test/a.ts', new Date('2023-01-01T00:00:00Z'));
    await touch('other/a.ts', new Date('2022-01-01T00:00:00Z'));

    const result = await execute(tool, { pattern: '{src,test}/*.ts', path: tmpDir! });

    expect(result.output).toContain('src/a.ts');
    expect(result.output).toContain('test/a.ts');
    expect(result.output).not.toContain('other/a.ts');
  });

  it('matches a recursive anchored pattern (src/**/*.ts) under an absolute search root', async () => {
    await touch('src/a.ts', new Date('2024-01-01T00:00:00Z'));
    await touch('src/sub/b.ts', new Date('2023-01-01T00:00:00Z'));
    await touch('other/c.ts', new Date('2022-01-01T00:00:00Z'));

    const result = await execute(tool, { pattern: 'src/**/*.ts', path: tmpDir! });

    expect(result.output).toContain('src/a.ts');
    expect(result.output).toContain('src/sub/b.ts');
    expect(result.output).not.toContain('other/c.ts');
  });

  it('treats an escaped brace as a literal filename', async () => {
    await touch('{a,b}.ts', new Date('2024-01-01T00:00:00Z'));

    const result = await execute(tool, { pattern: '\\{a,b\\}.ts', path: tmpDir! });

    expect(result.output).toContain('{a,b}.ts');
  });

  it('matches patterns that start with ./ or the absolute search root like their relative form', async () => {
    const order = ['top.ts', 'src/a.ts', 'src/deep/b.ts', 'nested/src/c.ts'];
    for (const [index, file] of order.entries()) {
      await touch(file, new Date(1_700_000_000_000 - index * 1000));
    }
    const root = tmpDir!.replaceAll('\\', '/');
    const srcRoot = `${root}/src`;
    const cases: ReadonlyArray<{ pattern: string; path?: string; expected: readonly string[] }> = [
      { pattern: './src/*.ts', expected: ['src/a.ts'] },
      { pattern: '././/src/*.ts', expected: ['src/a.ts'] },
      { pattern: './src/**/*.ts', expected: ['src/a.ts', 'src/deep/b.ts'] },
      { pattern: './*.ts', expected: ['top.ts'] },
      { pattern: './**/*.ts', expected: order },
      { pattern: `${root}/src/**/*.ts`, expected: ['src/a.ts', 'src/deep/b.ts'] },
      { pattern: `${root}/*.ts`, expected: ['top.ts'] },
      { pattern: `${root}/{src,nested}/**`, expected: order.slice(1) },
      { pattern: `${srcRoot}/*.ts`, path: srcRoot, expected: ['a.ts'] },
      { pattern: '/src/*.ts', expected: ['src/a.ts'] },
      { pattern: '*.ts', expected: order },
      { pattern: `${root}-sibling/*.ts`, expected: [] },
    ];
    for (const { pattern, path: searchPath, expected } of cases) {
      const result = await execute(tool, { pattern, path: searchPath });
      expect(toolContentString(result), pattern).toBe(expected.length === 0 ? 'No matches found' : expected.join('\n'));
    }
  });

  it('finds the same files as the file system for every way of writing a pattern', async () => {
    const files = ['a.ts', 'b.tsx', 'index.ts', 'readme.md', 'src/a.ts', 'src/a.test.ts', 'src/ui/b.tsx', 'src/ui/index.ts', 'docs/a b/a.ts', 'docs/readme.md', 'nested/src/a.ts', 'nested/src/ui/b.tsx'];
    for (const [index, file] of files.entries()) await touch(file, new Date(1_700_000_000_000 - index * 1000));
    const segment = fc.constantFrom('src', 'docs', 'ui', 'a b', 'nested', '*', '**', '*.ts', '*.{ts,tsx}', '{src,docs}', '[ab].ts', '?.ts', '*.test.*', 's*', 'index.ts');
    const relativePattern = fc.array(segment, { minLength: 1, maxLength: 3 }).map((segments) => segments.join('/'));
    const searchIn = fc.constantFrom(undefined, 'src');
    await fc.assert(
      fc.asyncProperty(relativePattern, searchIn, async (pattern, folder) => {
        const root = folder === undefined ? tmpDir! : path.join(tmpDir!, folder);
        const existing = new Set(globSync(pattern, { cwd: root }).map((file) => file.replaceAll('\\', '/')));
        const expected = files
          .filter((file) => folder === undefined || file.startsWith(`${folder}/`))
          .map((file) => (folder === undefined ? file : file.slice(folder.length + 1)))
          .filter((file) => existing.has(file));
        for (const spelling of [`./${pattern}`, `/${pattern}`, `${root.replaceAll('\\', '/')}/${pattern}`]) {
          const result = await execute(tool, { pattern: spelling, path: root });
          expect(toolContentString(result), spelling).toBe(expected.length === 0 ? 'No matches found' : expected.join('\n'));
        }
      }),
      { seed: 6110, numRuns: 40 },
    );
  }, 60_000);

  it('reads a pattern that repeats the absolute root as absolute even when a subdirectory has the same path', async () => {
    const root = tmpDir!.replaceAll('\\', '/');
    const nested = root.replace(/^[A-Za-z]:/, '').slice(1);
    await touch('top.ts', new Date(1_700_000_000_000));
    await touch(`${nested}/inner.ts`, new Date(1_700_000_000_000));

    const result = await execute(tool, { pattern: `${root}/*.ts` });

    expect(toolContentString(result)).toBe('top.ts');
  });

  it('treats glob characters in the search root literally when the pattern repeats it', async () => {
    await touch('app[1]/src/a.ts', new Date(1_700_000_000_000));
    const root = `${tmpDir!.replaceAll('\\', '/')}/app[1]`;

    const result = await execute(tool, { pattern: `${root}/src/*.ts`, path: root });

    expect(toolContentString(result)).toBe('src/a.ts');
  });

  it('returns absolute paths when the search root is outside the workspace', async () => {
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'glob-ext-'));
    try {
      const extFile = path.join(externalDir, 'pkg.ts');
      await fs.writeFile(extFile, '');
  
      const result = await execute(tool, { pattern: '*.ts', path: externalDir });

      expect(result.output).toBe(extFile.replaceAll('\\', '/'));
    } finally {
      await fs.rm(externalDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'win32')('preserves rooted globs, ignores and output when both the search and workspace roots are long', async () => {
    const shortRoot = path.join(tmpDir!, 'short');
    let longRoot = path.join(tmpDir!, 'long');
    while (288 - longRoot.length > 95) longRoot = path.join(longRoot, 'a'.repeat(90));
    longRoot = path.join(longRoot, 'root[probe]{x}!'.padEnd(288 - longRoot.length - 1, 'b'));
    const files: Record<string, string> = {
      'top.ts': '', 'src/a.ts': '', 'src/deep/b.ts': '', 'nested/src/a.ts': '',
      'ignored/a.ts': '', 'omitted.ts': '', 'src/sub-ignore.ts': '',
      '.git/config': '', '.gitignore': 'ignored/\n', '.ignore': 'omitted.ts\n',
      'src/.gitignore': '/sub-ignore.ts\n', '.env': '', 'src/.env.local': '', 'id_rsa': '',
    };
    for (const root of [shortRoot, longRoot]) {
      let index = 0;
      for (const [name, content] of Object.entries(files)) {
        const target = path.join(root, name);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
        const mtime = new Date(1_700_000_000_000 + index++ * 1000);
        await fs.utimes(target, mtime, mtime);
      }
    }
    const environment = createEnvironment(realFs, realEnv, realProcessService);
    const normal = new GlobTool(environment, stubWorkspaceContext(shortRoot), noopTelemetryService);
    const long = new GlobTool(environment, stubWorkspaceContext(longRoot), noopTelemetryService);
    for (const include_ignored of [false, true]) {
      for (const pattern of ['*.ts', '/top.ts', 'src/*.ts', '/src/**/*.ts', '{src,nested}/*.ts', '!src/*.ts', '**', '!']) {
        const args = { pattern, include_ignored, head_limit: 0 };
        const reference = await execute(normal, { ...args, path: shortRoot });
        const result = await execute(long, { ...args, path: longRoot });
        expect(reference.isError).not.toBe(true);
        expect(result, `${pattern}, include_ignored=${String(include_ignored)}`).toEqual(reference);
      }
    }
    const external = await execute(normal, { pattern: '/top.ts', path: longRoot });
    expect(external.output).toBe(path.join(longRoot, 'top.ts').replaceAll('\\', '/'));
  });
});
