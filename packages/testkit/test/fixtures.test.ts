import { execFile, execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { crc32, inflateSync } from 'node:zlib';

import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createVitest, type TestProject } from 'vitest/node';

import { TestkitError, WaitTimeoutError } from '#/errors';
import { startBrowserSite } from '#/fixtures/browser-site';
import { CLI_BUILD_ENV, CLI_ENTRY_ENV, installedKimiCliEntry, KIMI_SERVICE_URL, kimiCliBuild, kimiCliCommand, kimiCliEnv, kimiServiceStubs } from '#/fixtures/cli';
import { kimiConfigToml, mergeKimiConfig } from '#/fixtures/config';
import { expectGolden, jsonDifferences, REFRESH_ENV, stableJson } from '#/fixtures/golden';
import { isolateProcessEnv, TEST_ENV_DEFAULTS, testEnv, UNIT_TEST_SWITCHES } from '#/fixtures/env';
import {
  bashPathOf,
  createGitRepository,
  createGitRepositoryTemplate,
  createGitWorktree,
  gitOutput,
  runGit,
  startHangingGitRemote,
} from '#/fixtures/git';
import {
  createTestHome,
  osHomeEnv,
  PRODUCT_RECORD_MAX_BYTES,
  productRecords,
  REMOVE_RETRY_BUDGET_MS,
  removeDirectory,
  shortPathOf,
  UNUSUAL_PATH_PART,
  type TestHome,
} from '#/fixtures/home';
import { fakeMcpServer, readMcpCalls, readMcpStarts, writeMcpConfig, type McpServerEntry } from '#/fixtures/mcp';
import { startFakeMcpHttpServer } from '#/fixtures/mcp-http';
import { FAKE_MCP_OAUTH_APPROVE } from '#/fixtures/mcp-oauth';
import { BROKEN_DATA_URLS, dataUrl, mp4Header, ONE_PIXEL_PNG_BASE64, solidPng } from '#/fixtures/media';
import { installNetworkGuard, isLoopback, tcpTargetOf } from '#/fixtures/network';
import { createNormalizer, FIXED_TIME, normalize, slashPathOf } from '#/fixtures/normalize';
import { killProcessTree, nodeShellCommand, readNetworkViolations, TestProcess, type StartTestProcessOptions } from '#/fixtures/process';
import { childProcessTree, listProcesses, processesLeftBehind, processTree, queryFailure, stopProcesses, trackProcesses, type ProcessEntry } from '#/fixtures/process-tree';
import { powerShellBrowserStandIn } from '#/fixtures/powershell-browser-stand-in';
import { programStandIn } from '#/fixtures/program-stand-in';
import { repoPath } from '#/fixtures/repo';
import { contentDigest, directoryChanges, snapshotDirectory } from '#/fixtures/snapshot';
import { systemBrowserEnv } from '#/fixtures/system-browser';
import { TIMEOUTS, timeoutsFor } from '#/fixtures/timeouts';
import { deferred, gate, until, waitForEvent } from '#/fixtures/wait';
import { zipArchive, zipDirectory } from '#/fixtures/zip';
import { fakeModelConfig } from '#/model/provider-config';
import { warmModuleGraph } from '#/vitest/global-setup';
import { useKimiServices } from '#/vitest/index';
import { useFileWatching } from '#/vitest/preset';
import { holdTimeout, nextTimeout } from '#/vitest/timers';

const BLOCKED_CONNECTION = `await new Promise((resolve) => {
  connect({ host: 'blocked.example.test', port: 443, lookup: (_host, _options, callback) => callback(new Error('lookup disabled')) }).once('error', resolve);
});`;

async function startScript(home: TestHome, source: string, options: Partial<StartTestProcessOptions> = {}): Promise<TestProcess> {
  const entry = join(home.root, `probe-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(entry, `import { connect } from 'node:net';\n${source}\n`);
  return TestProcess.start({ label: 'probe', command: { entry }, cwd: home.workspace, env: testEnv(), logDir: home.root, ...options });
}

const EVERYONE = '*S-1-1-0';

async function refuseToRemove(folder: string, link: string): Promise<() => Promise<void>> {
  if (process.platform !== 'win32') {
    await chmod(folder, 0o555);
    return () => chmod(folder, 0o755);
  }
  const icacls = (...args: readonly string[]): void => {
    execFileSync('icacls', args, { windowsHide: true, stdio: 'pipe' });
  };
  icacls(folder, '/deny', `${EVERYONE}:(DC)`);
  icacls(link, '/deny', `${EVERYONE}:(DE)`, '/L');
  return () => {
    icacls(folder, '/remove:d', EVERYONE);
    icacls(link, '/remove:d', EVERYONE, '/L');
    return Promise.resolve();
  };
}

const CAN_HOLD_A_PATH = process.platform === 'darwin' || process.platform === 'win32';

interface HeldPath {
  readonly path: string;
  release(): Promise<void>;
}

async function holdPathDeepIn(home: TestHome): Promise<HeldPath> {
  const deep = join(home.home, 'AppData', 'Local', 'Vendor', 'User Data', 'Default', 'Cache');
  await mkdir(deep, { recursive: true });
  let released = false;
  if (process.platform === 'win32') {
    const holder = await startScript(home, "console.log('ready');\nsetInterval(() => {}, 60_000);", { cwd: deep });
    await holder.waitForLine((line) => line === 'ready');
    return {
      path: deep,
      release: async () => {
        if (!released) await holder.forceKill();
        released = true;
      },
    };
  }
  const locked = join(deep, 'data_0');
  await writeFile(locked, 'x');
  execFileSync('chflags', ['uchg', locked]);
  return {
    path: locked,
    release: async () => {
      if (!released && existsSync(locked)) execFileSync('chflags', ['nouchg', locked]);
      released = true;
    },
  };
}

describe('timeoutsFor', () => {
  it('doubles every limit on Windows and leaves the other platforms alone', () => {
    expect(timeoutsFor('linux')).toEqual({ wait: 10_000, request: 10_000, frame: 10_000, server: 30_000 });
    expect(timeoutsFor('darwin')).toEqual(timeoutsFor('linux'));
    expect(timeoutsFor('win32')).toEqual({ wait: 20_000, request: 20_000, frame: 20_000, server: 60_000 });
  });

  it('gives Windows the limits of the other platforms when TESTKIT_TIMEOUT_FACTOR is 1', () => {
    expect(timeoutsFor('win32', '1')).toEqual(timeoutsFor('linux'));
    expect(timeoutsFor('linux', '1')).toEqual(timeoutsFor('linux'));
    expect(timeoutsFor('win32', '')).toEqual(timeoutsFor('win32'));
  });

  it('rejects any other factor, so the switch cannot lengthen a limit', () => {
    expect(() => timeoutsFor('win32', '3')).toThrow('TESTKIT_TIMEOUT_FACTOR is "3"; set it to 1');
    expect(() => timeoutsFor('linux', '2')).toThrow('TESTKIT_TIMEOUT_FACTOR is "2"; set it to 1');
  });
});

describe('bashPathOf', () => {
  it('spells a Windows path the way Git Bash prints the working directory', () => {
    expect(bashPathOf('C:\\Users\\me\\app', 'win32')).toBe('/c/Users/me/app');
    expect(bashPathOf('D:/work/app', 'win32')).toBe('/d/work/app');
  });

  it('keeps a POSIX path as it is', () => {
    expect(bashPathOf('/tmp/app', 'linux')).toBe('/tmp/app');
    expect(bashPathOf('/private/var/app', 'darwin')).toBe('/private/var/app');
  });
});

describe('slashPathOf', () => {
  it('spells a Windows path with forward slashes, the form the engine reports host paths in', () => {
    expect(slashPathOf('C:\\Users\\me\\app')).toBe('C:/Users/me/app');
    expect(slashPathOf('\\\\server\\share\\app')).toBe('//server/share/app');
  });

  it('keeps a path that already uses forward slashes as it is', () => {
    expect(slashPathOf('/tmp/app')).toBe('/tmp/app');
    expect(slashPathOf('D:/work/app')).toBe('D:/work/app');
  });
});

describe('createGitWorktree', () => {
  it('commits the given files in the main checkout and checks them out in a linked worktree', async () => {
    const home = await createTestHome('git-worktree');
    try {
      const layout = {
        main: join(home.workspace, 'app'),
        worktree: join(home.workspace, 'app-fix'),
      };

      expect(await createGitWorktree(layout, { files: { 'src/tracked.txt': 'one\n' } })).toEqual(layout);

      expect(await readFile(join(layout.worktree, 'src', 'tracked.txt'), 'utf8')).toBe('one\n');
      expect(await readFile(join(layout.worktree, '.git'), 'utf8')).toMatch(/^gitdir: .*worktrees[\\/]app-fix\s*$/);
      expect(existsSync(join(layout.main, '.git', 'HEAD'))).toBe(true);
    } finally {
      await home.remove();
    }
  });
});

describe('createGitRepository', () => {
  it('commits each branch on top of main and leaves main checked out, so runGit can switch to a branch like a user', async () => {
    const home = await createTestHome('git-branches');
    try {
      const dir = join(home.workspace, 'app');
      await createGitRepository(dir, { files: { 'notes.txt': 'alpha\n' }, branches: { feature: { 'notes.txt': 'beta\n' } } });

      expect((await runGit(dir, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('main');
      expect((await runGit(dir, ['config', '--local', '--get', 'core.autocrlf'])).trim()).toBe('false');
      expect(await readFile(join(dir, 'notes.txt'), 'utf8')).toBe('alpha\n');
      await runGit(dir, ['checkout', '-q', 'feature']);
      expect(await readFile(join(dir, 'notes.txt'), 'utf8')).toBe('beta\n');
      expect((await runGit(dir, ['status', '--porcelain'])).trim()).toBe('');
    } finally {
      await home.remove();
    }
  });
});

describe('gitOutput', () => {
  it('runs git synchronously with the testkit identity and returns stdout without the trailing newline', async () => {
    const home = await createTestHome('git-output');
    try {
      const dir = await createGitRepository(join(home.workspace, 'app'));
      await writeFile(join(dir, 'notes.txt'), 'alpha\n');
      gitOutput(dir, 'add', 'notes.txt');
      gitOutput(dir, 'commit', '-q', '-m', 'add notes');

      expect(gitOutput(dir, 'log', '-1', '--format=%an <%ae>|%s')).toBe('Testkit <testkit@example.com>|add notes');
      expect(() => gitOutput(dir, 'config', '--local', '--get', 'user.email')).toThrow();
    } finally {
      await home.remove();
    }
  });
});

describe('createGitRepositoryTemplate', () => {
  it('copies one committed repository into independent checkouts', async () => {
    const home = await createTestHome('git-template');
    const template = await createGitRepositoryTemplate({ files: { 'README.md': 'hello\r\n' } });
    try {
      const first = await template.copyTo(join(home.workspace, 'first'));
      const second = await template.copyTo(join(home.workspace, 'second'));
      gitOutput(first, 'checkout', '-q', '-b', 'only-in-first');

      expect(gitOutput(second, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
      expect(gitOutput(second, 'branch', '--list', 'only-in-first')).toBe('');
      expect(gitOutput(second, 'rev-parse', 'HEAD')).toBe(gitOutput(first, 'rev-parse', 'main'));
      expect(gitOutput(second, 'config', '--local', '--get', 'core.autocrlf')).toBe('false');
      expect(await readFile(join(second, 'README.md'), 'utf8')).toBe('hello\r\n');
      expect(gitOutput(second, 'status', '--porcelain')).toBe('');
    } finally {
      await template.dispose();
      await home.remove();
    }
  });
});

describe('startHangingGitRemote', () => {
  it('adds an origin whose main tracks HEAD and accepts the fetch connection without ever answering', async () => {
    const home = await createTestHome('git-hanging-remote');
    const remote = await startHangingGitRemote();
    try {
      const dir = await createGitRepository(join(home.workspace, 'app'));
      remote.addTo(dir);

      expect(gitOutput(dir, 'remote', 'get-url', 'origin')).toBe(remote.url);
      expect(gitOutput(dir, 'rev-parse', 'refs/remotes/origin/main')).toBe(gitOutput(dir, 'rev-parse', 'HEAD'));

      const fetch = spawn('git', ['fetch', 'origin'], { cwd: dir, stdio: 'ignore' });
      const exited = once(fetch, 'exit');
      await until('git connects to the hanging remote', () => remote.connections > 0);
      expect(fetch.exitCode).toBeNull();
      await remote.close();
      const [code] = await exited;
      expect(code).not.toBe(0);
    } finally {
      await remote.close();
      await home.remove();
    }
  });
});

describe('TestProcess', () => {
  it('refuses to start an entry that does not exist', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const entry = join(home.root, 'missing.mjs');
      expect(() => TestProcess.start({ label: 'probe', command: { entry }, cwd: home.workspace, env: testEnv(), logDir: home.root }))
        .toThrow(`probe cannot start: ${entry} does not exist`);
    } finally {
      await home.remove();
    }
  });

  it('drains a large output, finds the ready line and reports a connection the child swallowed', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, [
        "console.log('starting');",
        'console.log(JSON.stringify({ ready: true }));',
        "process.stdout.write('x'.repeat(2 * 1024 * 1024) + '\\n');",
        BLOCKED_CONNECTION,
        "process.stderr.write('finished\\n');",
      ].join('\n'));
      expect(JSON.parse(await child.waitForLine((line) => line.startsWith('{')))).toEqual({ ready: true });
      await expect(child.closed).resolves.toEqual({ code: 0, signal: null });
      expect(child.stderrTail()).toBe('finished\n');
      await expect(child.networkViolations()).resolves.toEqual(['blocked.example.test:443']);
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('keeps the connections a child tried before it was killed', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, [BLOCKED_CONNECTION, "console.log('ready');", 'setInterval(() => {}, 60_000);'].join('\n'));
      await child.waitForLine((line) => line === 'ready');
      const exit = await child.forceKill();
      expect(process.platform === 'win32' ? exit.code !== 0 : exit.signal === 'SIGKILL').toBe(true);
      await expect(child.networkViolations()).resolves.toEqual(['blocked.example.test:443']);
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('answers stubbed fetches inside the child and still blocks the rest', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, [
        "const stubbed = await fetch('http://stub.example.test/configs', { method: 'POST', body: '{}' });",
        "const other = await fetch('http://other.example.test/').then(() => 'connected', (error) => error.cause?.code ?? error.message);",
        'console.log(JSON.stringify({ stubbed: stubbed.status, other }));',
      ].join('\n'), { fetchStubs: [{ method: 'post', url: 'http://stub.example.test/configs', status: 404 }] });
      expect(JSON.parse(await child.waitForLine((line) => line.startsWith('{')))).toEqual({ stubbed: 404, other: 'ECONNREFUSED' });
      await expect(child.closed).resolves.toEqual({ code: 0, signal: null });
      await expect(child.networkViolations()).resolves.toEqual(['other.example.test:80']);
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('answers every URL under a stubbed prefix and nothing beside it', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, [
        "const status = async (url) => fetch(url).then((response) => response.status, (error) => error.cause?.code ?? error.message);",
        "const nested = await status('http://cdn.example.test/tools/fd/v1/fd.tar.gz');",
        "const sibling = await status('http://cdn.example.test/tools/rg/v1/rg.tar.gz');",
        "const exact = await status('http://exact.example.test/api.json?page=2');",
        'console.log(JSON.stringify({ nested, sibling, exact }));',
      ].join('\n'), {
        fetchStubs: [
          { method: 'GET', url: 'http://cdn.example.test/tools/fd/', status: 404, prefix: true },
          { method: 'GET', url: 'http://exact.example.test/api.json', status: 404 },
        ],
      });
      expect(JSON.parse(await child.waitForLine((line) => line.startsWith('{')))).toEqual({ nested: 404, sibling: 'ECONNREFUSED', exact: 'ECONNREFUSED' });
      await expect(child.closed).resolves.toEqual({ code: 0, signal: null });
      await expect(child.networkViolations()).resolves.toEqual(['cdn.example.test:80', 'exact.example.test:80']);
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('rejects a line wait as soon as the child exits and shows its stderr', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, "process.stderr.write('boom\\n');\nprocess.exit(3);");
      await expect(child.waitForLine(() => false, { description: 'the ready line' })).rejects.toThrow(
        /probe exited before printing the ready line\nprobe pid=\d+ exit=3 signal=null\nstderr:\nboom/,
      );
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('lets a Node grandchild that inherits the preload start and records its connections too', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const grandchild = `${BLOCKED_CONNECTION.replaceAll('\n', ' ')} console.log('grandchild done');`;
      const child = await startScript(home, [
        "import { execFileSync } from 'node:child_process';",
        `const output = execFileSync(process.execPath, [...process.execArgv, '--input-type=module', '-e', ${JSON.stringify(`import { connect } from 'node:net'; ${grandchild}`)}], { encoding: 'utf8' });`,
        'process.stdout.write(output);',
      ].join('\n'));
      await expect(child.waitForLine((line) => line === 'grandchild done')).resolves.toBe('grandchild done');
      await expect(child.closed).resolves.toEqual({ code: 0, signal: null });
      await expect(child.networkViolations()).resolves.toEqual(['blocked.example.test:443']);
    } finally {
      await home.remove();
    }
  }, 20_000);

  it.skipIf(process.platform === 'win32')('reaps the process group of a child that already exited while a grandchild still holds its output', async () => {
    const home = await createTestHome('testkit-process');
    try {
      const child = await startScript(home, [
        "import { spawn } from 'node:child_process';",
        "spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: ['ignore', 'inherit', 'inherit'] });",
        "console.log('spawned');",
        'process.exit(0);',
      ].join('\n'));
      await child.waitForLine((line) => line === 'spawned');
      await until('the child exited while its grandchild holds the pipe', () => child.exited);
      expect(child.exit()).toBeUndefined();
      await expect(child.forceKill()).resolves.toEqual({ code: 0, signal: null });
    } finally {
      await home.remove();
    }
  }, 20_000);

  it('fails closed when a child never loaded the network guard preload', async () => {
    const home = await createTestHome('testkit-process');
    try {
      await expect(readNetworkViolations(join(home.root, 'missing.log'), 'KAP server')).rejects.toThrow(
        /KAP server did not load the testkit network guard preload/,
      );
    } finally {
      await home.remove();
    }
  });
});

describe('child process environment', () => {
  it('points every OS home variable at the test home', () => {
    expect(osHomeEnv('/tmp/os-home')).toEqual({
      HOME: '/tmp/os-home',
      USERPROFILE: '/tmp/os-home',
      XDG_CONFIG_HOME: join('/tmp/os-home', '.config'),
      XDG_CACHE_HOME: join('/tmp/os-home', '.cache'),
      XDG_DATA_HOME: join('/tmp/os-home', '.local', 'share'),
      APPDATA: join('/tmp/os-home', 'AppData', 'Roaming'),
      LOCALAPPDATA: join('/tmp/os-home', 'AppData', 'Local'),
    });
  });

  it('isolates the CLI from the host and points Kimi services at a host the guard blocks', async () => {
    const home = await createTestHome('testkit-cli-env');
    const restore = isolateProcessEnv({ set: { KIMI_CODE_EXPERIMENTAL_FLAG: '1', OPENAI_API_KEY: 'sk-real' } });
    try {
      const env = kimiCliEnv(home, { COLUMNS: '100' });
      expect(env).toMatchObject({
        ...osHomeEnv(home.home),
        KIMI_CODE_HOME: home.dataDir,
        KIMI_CODE_BASE_URL: KIMI_SERVICE_URL,
        KIMI_CODE_NO_AUTO_UPDATE: '1',
        COLUMNS: '100',
      });
      expect(env).not.toHaveProperty('KIMI_CODE_EXPERIMENTAL_FLAG');
      expect(env).not.toHaveProperty('OPENAI_API_KEY');
      expect(existsSync(repoPath('apps', 'kimi-code', 'src', 'main.ts'))).toBe(true);
      expect(kimiServiceStubs()).toEqual([
        { method: 'POST', url: `${KIMI_SERVICE_URL}/client_configs`, status: 404 },
        { method: 'POST', url: `${KIMI_SERVICE_URL}/client_configs/batch`, status: 404 },
        { method: 'POST', url: `${KIMI_SERVICE_URL}/resource_configs`, status: 404 },
      ]);
    } finally {
      restore();
      await home.remove();
    }
  });

  it('runs the CLI from source unless the built bundle is asked for', () => {
    onTestFinished(isolateProcessEnv({ set: { [CLI_BUILD_ENV]: undefined } }));
    expect(kimiCliBuild(undefined)).toBe('source');
    expect(kimiCliBuild('')).toBe('source');
    expect(kimiCliBuild('source')).toBe('source');
    expect(kimiCliBuild('dist')).toBe('dist');
    expect(() => kimiCliBuild('built')).toThrow('TESTKIT_CLI_BUILD must be "source" or "dist", got "built"');
    expect(kimiCliCommand('source')).toMatchObject({ entry: repoPath('apps', 'kimi-code', 'src', 'main.ts'), env: { KIMI_CODE_DEV_SERVER: '1' } });
    expect(kimiCliCommand('dist')).toEqual({ entry: repoPath('apps', 'kimi-code', 'dist', 'main.mjs') });
    const restore = isolateProcessEnv({ set: { [CLI_BUILD_ENV]: 'dist' } });
    try {
      expect(kimiCliCommand()).toEqual(kimiCliCommand('dist'));
    } finally {
      restore();
    }
  });

  it('runs an installed CLI package from outside the repository when its entry is given', async () => {
    onTestFinished(isolateProcessEnv({ set: { [CLI_BUILD_ENV]: undefined } }));
    const installed = await mkdtemp(join(tmpdir(), 'testkit-installed-cli-'));
    onTestFinished(() => rm(installed, { recursive: true, force: true }));
    const entry = join(installed, 'main.mjs');
    await writeFile(entry, '');
    expect(installedKimiCliEntry({})).toBeUndefined();
    expect(installedKimiCliEntry({ [CLI_ENTRY_ENV]: '' })).toBeUndefined();
    expect(installedKimiCliEntry({ [CLI_ENTRY_ENV]: entry, [CLI_BUILD_ENV]: '' })).toBe(entry);
    const restore = isolateProcessEnv({ set: { [CLI_ENTRY_ENV]: entry } });
    try {
      expect(kimiCliCommand()).toEqual({ entry, env: { NODE_PATH: '' } });
      expect(kimiCliCommand('source')).toMatchObject({ entry: repoPath('apps', 'kimi-code', 'src', 'main.ts') });
      expect(kimiCliCommand('dist')).toEqual({ entry: repoPath('apps', 'kimi-code', 'dist', 'main.mjs') });
    } finally {
      restore();
    }
  });

  it('refuses an installed CLI entry that would test something else than the installed package', async () => {
    const installed = await mkdtemp(join(tmpdir(), 'testkit-installed-cli-'));
    onTestFinished(() => rm(installed, { recursive: true, force: true }));
    const entry = join(installed, 'main.mjs');
    await writeFile(entry, '');
    expect(() => installedKimiCliEntry({ [CLI_ENTRY_ENV]: entry, [CLI_BUILD_ENV]: 'dist' })).toThrow(`Set ${CLI_ENTRY_ENV} or ${CLI_BUILD_ENV}, not both`);
    expect(() => installedKimiCliEntry({ [CLI_ENTRY_ENV]: 'dist/main.mjs' })).toThrow('must be an absolute path');
    expect(() => installedKimiCliEntry({ [CLI_ENTRY_ENV]: join(installed, 'missing.mjs') })).toThrow('which does not exist');
    expect(() => installedKimiCliEntry({ [CLI_ENTRY_ENV]: repoPath('apps', 'kimi-code', 'package.json') })).toThrow('points inside the repository');
    expect(() => installedKimiCliEntry({ [CLI_ENTRY_ENV]: repoPath() })).toThrow('points inside the repository');
  });
});

describe('killProcessTree', () => {
  it.each([0, 1, -1, NaN])('rejects an invalid child PID %s', pid => {
    expect(() => killProcessTree(pid)).toThrow(RangeError);
  });

  it('reaps a process group even when a grandchild holds its output pipe open', async () => {
    const grandchildCode = "process.stdout.write(String(process.pid) + '\\n'); setInterval(() => {}, 60_000)";
    const parentCode = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: ['ignore', 1, 2] })`;
    const child = spawn(process.execPath, ['-e', parentCode], {
      detached: process.platform !== 'win32',
      stdio: 'pipe',
    });
    const stdout = child.stdout.setEncoding('utf8');
    let grandchildPid: number | undefined;
    try {
      const [data] = await once(stdout, 'data', { signal: AbortSignal.timeout(5_000) });
      grandchildPid = Number(String(data).trim());
      expect(grandchildPid).toBeGreaterThan(1);
      const closed = once(child, 'close', { signal: AbortSignal.timeout(5_000) });
      killProcessTree(child.pid!);
      const [code, signal] = await closed;
      expect(code !== 0 || signal !== null).toBe(true);
      grandchildPid = undefined;
    } finally {
      if (grandchildPid !== undefined && grandchildPid > 1) killProcessTree(grandchildPid);
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
    }
  }, 15_000);
});

function groupedEntry(pid: number, parent: number, group: number, started: string): ProcessEntry {
  return { pid, parent, group, started, command: `process ${pid}` };
}

describe('process tree', () => {
  it('lists this test process under its parent', async () => {
    const self = (await listProcesses()).find((entry) => entry.pid === process.pid);
    expect(self).toMatchObject({ parent: process.ppid });
    expect(self?.command).not.toBe('');
  });

  it('says whether a failed process listing ran out of time or what it reported, without the encoded command', async () => {
    const failing = async (code: string, timeout: number): Promise<string> => {
      const failure: unknown = await promisify(execFile)(process.execPath, ['-e', code], { timeout }).catch((error: unknown) => error);
      return queryFailure(failure, timeout);
    };
    const progress = '#< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="progress" RefId="0"><AV>Preparing modules for first use.</AV></Obj>';
    const reported = `${progress}<S S="Error">Get-CimInstance : Access is denied. _x000D__x000A_</S><S S="Error">At line:1_x000D__x000A_</S></Objs>`;
    expect(await failing('setInterval(() => {}, 60_000)', 300)).toBe('no answer within 300 ms');
    expect(await failing(`process.stderr.write(${JSON.stringify(reported)}); process.exitCode = 1`, 10_000)).toBe('it ended with 1: Get-CimInstance : Access is denied. At line:1');
    expect(await failing(`process.stderr.write(${JSON.stringify(`${progress}</Objs>`)}); process.exitCode = 1`, 10_000)).toBe('it ended with 1 and reported no error');
    expect(await failing("process.stderr.write('out of memory'); process.exitCode = 3", 10_000)).toBe('it ended with 3: out of memory');
  }, 30_000);

  it.runIf(process.platform === 'win32')('names the time it gave PowerShell when that was too short', async () => {
    await expect(listProcesses(1)).rejects.toThrow(/^PowerShell could not list the Windows processes: no answer within 1 ms$/);
  });

  it('takes the tree of a process only when this test process started it, and says so when it did not', async () => {
    await expect(childProcessTree(process.ppid)).rejects.toThrow(`Process ${process.ppid} is not a child of this test process`);
    expect(await childProcessTree(undefined)).toEqual([]);
  });

  it('follows children from a root and leaves out unrelated processes and self-parented entries', () => {
    const entry = (pid: number, parent: number, started: string): ProcessEntry => ({ pid, parent, started, command: `process ${pid}` });
    const table = [entry(0, 0, '0'), entry(10, 1, '100'), entry(11, 10, '110'), entry(12, 11, '120'), entry(20, 1, '105'), entry(21, 20, '106')];
    expect(processTree(10, table).map((found) => found.pid)).toEqual([10, 11, 12]);
    expect(processTree(30, table)).toEqual([]);
  });

  it('keeps following a process found in an earlier listing after the process that started it exits', () => {
    const self = groupedEntry(process.pid, process.ppid, 1, '1');
    const shell = groupedEntry(600, 500, 600, '20');
    const background = groupedEntry(601, 600, 601, '30');
    const follow = trackProcesses([groupedEntry(500, process.pid, 500, '10'), shell]);
    expect(follow([self, shell, background]).map((found) => found.pid)).toEqual([600, 601]);
    expect(follow([self, { ...background, parent: 1 }]).map((found) => found.pid)).toEqual([601]);
  });

  it('counts a process group only while a process it already knew is in it, and never the group of this test process', () => {
    const self = groupedEntry(process.pid, process.ppid, 1, '1');
    const shell = groupedEntry(600, 500, 600, '20');
    const joined = groupedEntry(602, 1, 600, '40');
    expect(trackProcesses([shell])([self, shell, joined]).map((found) => found.pid)).toEqual([600, 602]);
    expect(trackProcesses([shell])([self, groupedEntry(600, 1, 600, '90'), groupedEntry(603, 600, 600, '95')])).toEqual([]);
    const started = groupedEntry(701, process.pid, 1, '6');
    expect(trackProcesses([started])([self, groupedEntry(700, process.ppid, 1, '5'), started]).map((found) => found.pid)).toEqual([701]);
  });

  it('passes over a process that exits while it is being stopped, and lists the ones it could not stop', async () => {
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore' });
    try {
      const tree = await childProcessTree(sleeper.pid);
      const kill = vi.spyOn(process, 'kill');
      try {
        kill.mockImplementation(() => {
          throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        });
        await expect(stopProcesses(tree)).resolves.toBeUndefined();
        kill.mockImplementation(() => {
          throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
        });
        await expect(stopProcesses(tree)).rejects.toThrow(`Could not stop 1 process(es):\n- pid ${sleeper.pid} (parent ${process.pid}`);
      } finally {
        kill.mockRestore();
      }
    } finally {
      sleeper.kill('SIGKILL');
    }
  });

  it('reports a process that outlived the process that started it, until it is stopped', async () => {
    const leftoverCode = "process.stdout.write(String(process.pid) + '\\n'); setInterval(() => {}, 60_000)";
    const parentCode = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(leftoverCode)}], { stdio: ['ignore', 1, 2], detached: process.platform === 'win32' }); setInterval(() => {}, 60_000)`;
    const parent = spawn(process.execPath, ['-e', parentCode], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'inherit'] });
    let leftoverPid: number | undefined;
    try {
      const [data] = await once(parent.stdout.setEncoding('utf8'), 'data', { signal: AbortSignal.timeout(5_000) });
      leftoverPid = Number(String(data).trim());
      const tree = await childProcessTree(parent.pid);
      expect(tree.map((found) => found.pid)).toEqual([parent.pid, leftoverPid]);
      const exited = once(parent, 'exit', { signal: AbortSignal.timeout(5_000) });
      process.kill(parent.pid!, 'SIGKILL');
      await exited;
      const left = await processesLeftBehind(tree, { timeoutMs: 1_000 });
      expect(left.map((found) => found.pid)).toEqual([leftoverPid]);
      await stopProcesses(left);
      expect(await processesLeftBehind(tree, { timeoutMs: TIMEOUTS.wait })).toEqual([]);
      leftoverPid = undefined;
    } finally {
      if (leftoverPid !== undefined && leftoverPid > 1) killProcessTree(leftoverPid);
      if (parent.pid !== undefined && parent.exitCode === null && parent.signalCode === null) killProcessTree(parent.pid);
    }
  }, 30_000);
});

describe('nodeShellCommand', () => {
  it('runs the source unchanged through the platform shell, escapes and shell metacharacters included', () => {
    const source = 'process.stdout.write(JSON.stringify(["a\\nb", "say \\"hi\\"", "50% & $HOME > `x` | %PATH%"]))';
    const output = execSync(nodeShellCommand(source), { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual(['a\nb', 'say "hi"', '50% & $HOME > `x` | %PATH%']);
  });
});

describe('programStandIn', () => {
  it('runs the script under the given program name with the arguments, input, output and exit code of the caller', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'program stand-in-'));
    const program = await programStandIn(directory, 'ssh', `
      import { readFileSync } from 'node:fs';
      process.stdout.write(JSON.stringify([process.argv.slice(2), readFileSync(0, 'utf8')]));
      process.stderr.write('refused');
      process.exitCode = 7;
    `);
    const args = ['-T', "me@example.test's password: ", 'say "hi"', String.raw`C:\\a b\\`, '测'];
    const result = spawnSync(program, args, { encoding: 'utf8', input: 'typed', windowsHide: true });
    expect(JSON.parse(result.stdout)).toEqual([args, 'typed']);
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 7, stderr: 'refused' });
  }, 60_000);
});

describe('powerShellBrowserStandIn', () => {
  it.runIf(process.platform === 'win32')('records the address the product opens in the browser', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'browser-stand-in-'));
    const log = join(directory, 'opened.txt');
    const source = kimiCliCommand('source');
    const env = {
      ...process.env,
      ...source.env,
      ...systemBrowserEnv(log),
      PATH: [await powerShellBrowserStandIn(), process.env['PATH']].join(delimiter),
    };
    const url = "http://127.0.0.1:9/device?user_code=TESTKIT-1&note=it's 登录 页";
    const openUrl = pathToFileURL(repoPath('apps', 'kimi-code', 'src', 'utils', 'open-url.ts')).href;
    const script = `import { openUrl } from ${JSON.stringify(openUrl)}; openUrl(${JSON.stringify(url)}, (error) => { throw error; });`;

    execFileSync(process.execPath, [...(source.imports ?? []).flatMap((module) => ['--import', module]), '--input-type=module', '--eval', script], { cwd: directory, env, windowsHide: true });

    expect(await readFile(log, 'utf8')).toBe(`${url}\n`);
  }, 60_000);

  it.runIf(process.platform === 'win32').each([
    'Start-Process -FilePath $target',
    'Start-Process -FilePath $env:TESTKIT_UNSET_ADDRESS',
  ])('refuses a command whose address it cannot tell, and records the command: %s', async (script) => {
    const powershell = join(await powerShellBrowserStandIn(), 'powershell.exe');
    const log = join(await mkdtemp(join(tmpdir(), 'browser-stand-in-')), 'opened.txt');
    const refused = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, ...systemBrowserEnv(log) },
      encoding: 'utf8',
      windowsHide: true,
    });
    const problem = `The testkit PowerShell stand-in cannot tell what this command opens: ${script}`;
    expect({ status: refused.status, stderr: refused.stderr.trim(), log: await readFile(log, 'utf8') }).toEqual({ status: 1, stderr: problem, log: `${problem}\n` });
  }, 60_000);

  it.runIf(process.platform === 'win32')('records the quoted address of an encoded Start-Process instead of opening it, and hands every other command to Windows PowerShell', async () => {
    const powershell = join(await powerShellBrowserStandIn(), 'powershell.exe');
    const log = join(await mkdtemp(join(tmpdir(), 'browser-stand-in-')), 'opened.txt');
    const env = { ...process.env, ...systemBrowserEnv(log) };
    const url = "http://127.0.0.1:9/device?user_code=TESTKIT-1&note=it's";
    const script = `try { Start-Process -FilePath '${url.replaceAll("'", "''")}' -ErrorAction Stop } catch { exit 1 }`;

    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env, windowsHide: true });
    const edition = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output "edition $($PSVersionTable.PSEdition)"'], { env, encoding: 'utf8', windowsHide: true });
    const failed = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', 'exit 3'], { env, windowsHide: true });

    expect(await readFile(log, 'utf8')).toBe(`${url}\n`);
    expect(edition.trim()).toBe('edition Desktop');
    expect(failed.status).toBe(3);
  }, 60_000);
});

describe('testEnv', () => {
  it('drops KIMI_ variables, vendor keys, GitHub tokens and proxies, then applies the test defaults', () => {
    const env = testEnv({
      base: {
        PATH: '/usr/bin',
        KIMI_CODE_EXPERIMENTAL_FLAG: '1',
        KIMI_MODEL_NAME: 'real',
        OPENAI_API_KEY: 'sk-real',
        GH_TOKEN: 'YOUR_GITHUB_TOKEN',
        GITHUB_TOKEN: 'YOUR_GITHUB_TOKEN',
        HTTPS_PROXY: 'http://proxy.example.test',
      },
    });
    expect(env).toEqual({ PATH: '/usr/bin', ...TEST_ENV_DEFAULTS });
  });

  it('keeps listed variables and applies overrides, including removals', () => {
    const env = testEnv({
      base: { KIMI_CODE_HOME: '/data', KIMI_SHELL_PATH: '/bin/zsh' },
      keep: ['KIMI_SHELL_PATH'],
      set: { KIMI_CODE_HOME: '/tmp/home', KIMI_DISABLE_TELEMETRY: undefined },
    });
    expect(env['KIMI_SHELL_PATH']).toBe('/bin/zsh');
    expect(env['KIMI_CODE_HOME']).toBe('/tmp/home');
    expect(env).not.toHaveProperty('KIMI_DISABLE_TELEMETRY');
  });

  it('applies the unit-test switches by default and drops them when each is set to undefined', () => {
    const switches = Object.keys(UNIT_TEST_SWITCHES);
    expect(switches.length).toBeGreaterThan(0);
    expect(testEnv({ base: {} })).toMatchObject(UNIT_TEST_SWITCHES);
    const productDefaults = testEnv({ base: {}, set: Object.fromEntries(switches.map((name) => [name, undefined])) });
    for (const name of switches) expect(productDefaults).not.toHaveProperty(name);
    expect(productDefaults['KIMI_DISABLE_TELEMETRY']).toBe('1');
  });

  it('drops inherited git variables and points git at the testkit configuration only', async () => {
    const env = testEnv({
      base: {
        PATH: '/usr/bin',
        GIT_DIR: '/work/repo/.git',
        GIT_WORK_TREE: '/work/repo',
        GIT_INDEX_FILE: '/work/repo/.git/index',
        GIT_CONFIG_GLOBAL: '/home/dev/.gitconfig',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'commit.gpgsign',
        GIT_CONFIG_VALUE_0: 'true',
        GIT_CONFIG_PARAMETERS: "'commit.gpgsign'='true'",
      },
    });
    expect(Object.keys(env).filter((name) => name.startsWith('GIT_')).toSorted()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']);
    expect(env['GIT_CONFIG_NOSYSTEM']).toBe('1');
    expect(await readFile(env['GIT_CONFIG_GLOBAL']!, 'utf8')).toBe('[core]\n\texcludesFile = /dev/null\n\tattributesFile = /dev/null\n');
  });

  it('keeps the developer git configuration and the enclosing repository away from test repositories', async () => {
    const home = await createTestHome('testkit-git-isolation');
    try {
      const outer = join(home.root, 'outer');
      await createGitRepository(outer, { files: { 'outer.txt': 'outer\n' } });
      const outerRefs = gitOutput(outer, 'for-each-ref', '--format=%(refname) %(objectname)');
      const hooks = join(home.home, 'hooks');
      await mkdir(hooks);
      await writeFile(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n');
      await chmod(join(hooks, 'pre-commit'), 0o755);
      await writeFile(
        join(home.home, '.gitconfig'),
        `[commit]\n\tgpgsign = true\n[tag]\n\tgpgsign = true\n[gpg]\n\tprogram = ${join(home.root, 'missing-signer').replaceAll('\\', '/')}\n[core]\n\thooksPath = ${hooks.replaceAll('\\', '/')}\n`,
      );
      await mkdir(join(home.home, '.config', 'git'), { recursive: true });
      await writeFile(join(home.home, '.config', 'git', 'ignore'), 'ignored.txt\n');
      const env = testEnv({
        base: { ...process.env, ...osHomeEnv(home.home), GIT_DIR: join(outer, '.git'), GIT_INDEX_FILE: join(outer, '.git', 'index') },
      });
      const repo = home.workspace;
      const git = (...args: string[]): string =>
        execFileSync('git', ['-c', 'user.name=Probe', '-c', 'user.email=probe@example.com', ...args], { cwd: repo, env, encoding: 'utf8' }).trimEnd();

      git('init', '-q', '-b', 'main');
      await writeFile(join(repo, 'ignored.txt'), 'probe\n');
      expect(git('status', '--porcelain', '--untracked-files=all')).toBe('?? ignored.txt');
      git('add', 'ignored.txt');
      git('commit', '-q', '-m', 'first');
      git('tag', 'v1');

      expect(git('log', '--format=%s')).toBe('first');
      expect(git('tag', '--list')).toBe('v1');
      expect(gitOutput(outer, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(outerRefs);
    } finally {
      await home.remove();
    }
  });

  it('isolates process.env and restores it exactly', () => {
    vi.stubEnv('KIMI_TESTKIT_PROBE', 'outer');
    const before = { ...process.env };
    const restore = isolateProcessEnv({ set: { TESTKIT_ADDED: 'yes' } });
    try {
      expect(process.env['KIMI_TESTKIT_PROBE']).toBeUndefined();
      expect(process.env['TESTKIT_ADDED']).toBe('yes');
      expect(process.env['KIMI_DISABLE_TELEMETRY']).toBe('1');
    } finally {
      restore();
    }
    expect({ ...process.env }).toEqual(before);
  });
});

describe('useKimiServices', () => {
  const services = useKimiServices();

  it('points the product at the fake Kimi services so their requests stay on this machine', async () => {
    expect(process.env['KIMI_CODE_BASE_URL']).toBe(services().baseUrl);

    const response = await fetch(`${process.env['KIMI_CODE_BASE_URL']}/client_configs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'survey_popup' }),
    });

    expect(response.status).toBe(404);
    expect(services().requests().map((request) => request.endpoint)).toEqual(['client-configs']);
  });

  it('answers a scripted reply inside the test that scripted it', async () => {
    services().pluginMarketplace({ plugins: [] });

    const response = await fetch(`${process.env['KIMI_CODE_BASE_URL']}/plugins/marketplace`);

    expect(response.status).toBe(200);
  });

  it.fails('fails the test that leaves a scripted reply unused', () => {
    services().pluginMarketplace({ plugins: [] });

    expect(services().problems()).toEqual([]);
  });

  it('starts every test with no scripted replies and no recorded requests', async () => {
    const response = await fetch(`${process.env['KIMI_CODE_BASE_URL']}/plugins/marketplace`);

    expect(response.status).toBe(404);
    expect(services().requests().map((request) => request.endpoint)).toEqual(['plugin-marketplace']);
  });
});

describe('useIsolatedTestProcess', () => {
  it('gives the test file an empty home of its own instead of the user\'s home', () => {
    const home = process.env['HOME'];
    expect(home).toBeDefined();
    expect(homedir()).toBe(home);
    expect(home).not.toBe(userInfo().homedir);
    expect(dirname(home ?? '')).toBe(realpathSync(dirname(tmpdir())));
    expect(basename(home ?? '').startsWith(`testkit-process${UNUSUAL_PATH_PART}-`)).toBe(true);
    expect(process.env['USERPROFILE']).toBe(home);
    expect(process.env['XDG_CONFIG_HOME']).toBe(join(home ?? '', '.config'));
  });

  it('points TMPDIR, TMP and TEMP at a temp folder of the test file\'s own, next to its home', () => {
    const temp = tmpdir();
    expect(basename(temp).startsWith(`tk${UNUSUAL_PATH_PART}-`)).toBe(true);
    expect(realpathSync(dirname(temp))).toBe(dirname(process.env['HOME'] ?? ''));
    for (const key of ['TMPDIR', 'TMP', 'TEMP']) expect(process.env[key]).toBe(temp);
  });

  it('names the home folder the way native realpath does', () => {
    const home = process.env['HOME'] ?? '';
    expect(realpathSync.native(home)).toBe(home);
  });

  it.runIf(process.platform === 'win32')('expands 8.3 short names in the temp folder, as native realpath does on Windows', () => {
    const temp = tmpdir();
    expect(realpathSync.native(temp)).toBe(temp);
  });

  it.runIf(process.platform === 'win32')('spells a folder named with spaces, %TEMP% and non-ASCII characters in 8.3 form that opens the same folder', async () => {
    const folder = await mkdtemp(join(tmpdir(), `long folder %TEMP%${UNUSUAL_PATH_PART}-`));
    await writeFile(join(folder, 'probe.txt'), 'same folder');
    const shortPath = shortPathOf(folder);
    expect(basename(shortPath)).toMatch(/~\d/);
    expect(shortPath.includes(UNUSUAL_PATH_PART)).toBe(false);
    expect(realpathSync.native(shortPath)).toBe(folder);
    expect(await readFile(join(shortPath, 'probe.txt'), 'utf8')).toBe('same folder');
  });

  it.runIf(process.platform !== 'win32')('refuses to give an 8.3 short name off Windows', () => {
    expect(() => shortPathOf(tmpdir())).toThrow(TestkitError);
  });

  it('names every test home with a space and a non-ASCII character, also outside the preset temp folder', async () => {
    expect(UNUSUAL_PATH_PART).toContain(' ');
    expect(UNUSUAL_PATH_PART).toMatch(/[^\x00-\x7f]/);
    const testHome = await createTestHome('unusual-path');
    try {
      expect(basename(testHome.root).startsWith(`unusual-path${UNUSUAL_PATH_PART}-`)).toBe(true);
      for (const path of [testHome.home, testHome.dataDir, testHome.workspace]) expect(path.startsWith(testHome.root)).toBe(true);
    } finally {
      await testHome.remove();
    }
  });

  it('removes what the test file and its child processes leave in the temp folder', async () => {
    const systemTemp = await mkdtemp(join(tmpdir(), 'system-temp-'));
    try {
      const { code, stderr } = await runFixtureFile('temp-dir.test.ts', [], { ...process.env, TMPDIR: systemTemp, TMP: systemTemp, TEMP: systemTemp });
      expect(code, stderr).toBe(0);
      expect(await readdir(systemTemp)).toEqual([]);
    } finally {
      await rm(systemTemp, { recursive: true, force: true });
    }
  });

  it.each([
    { failures: 'none', code: 0 },
    { failures: 'temp', code: 1 },
    { failures: 'home', code: 1 },
    { failures: 'both', code: 1 },
  ])('settles both independent directories and reports $failures cleanup failures', async ({ failures, code }) => {
    const systemTemp = await mkdtemp(join(tmpdir(), 'cleanup-probe-'));
    try {
      const result = await runFixtureFile('cleanup.test.ts', [], {
        ...process.env, TMPDIR: systemTemp, TMP: systemTemp, TEMP: systemTemp, TEST_CLEANUP_FAILURES: failures,
      });
      expect(result.code, result.stderr).toBe(code);
      const [suite] = result.report.testResults;
      expect(suite?.assertionResults).toMatchObject([{ status: 'passed' }]);
      expect(suite?.message?.includes('temp removal failed') ?? false).toBe(failures === 'temp' || failures === 'both');
      expect(suite?.message?.includes('home removal failed') ?? false).toBe(failures === 'home' || failures === 'both');
      expect(await readdir(systemTemp)).toEqual([]);
    } finally {
      await rm(systemTemp, { recursive: true, force: true });
    }
  });

  it('checks manually scripted models in the test that used them without obscuring earlier failures', async () => {
    const { code, report, stderr } = await runFixtureFile('manual-model.test.ts');
    expect(code, stderr).toBe(1);
    expect(report.testResults[0]?.message).toContain('suite reply');
    const failed = (message: string) => ({ status: 'failed', failureMessages: [expect.stringContaining(message)] });
    expect(report.testResults[0]?.assertionResults).toMatchObject([
      failed('unread server reply'),
      failed('late reply'),
      failed('shared reply'),
      failed('original failure'),
      { status: 'passed' },
      { status: 'passed' },
      failed('reply after reload'),
    ]);
  });

  it('reports undeclared failures, including those emitted during teardown', async () => {
    const { code, report, stderr } = await runFixtureFile('reported-failures.test.ts');
    expect(code, stderr).toBe(1);
    const mismatch = { status: 'failed', failureMessages: [expect.stringContaining('Unexpected or missing operation failures')] };
    expect(report.testResults[0]?.assertionResults).toMatchObject([
      mismatch, mismatch, mismatch, mismatch,
      { status: 'failed', failureMessages: [expect.stringContaining('different error')] },
      { status: 'passed' },
      { status: 'passed' },
    ]);
  });

  it('fails a test that passes only on a retry and keeps a first-attempt pass green', async () => {
    const { code, report, stderr } = await runFixtureFile('retry-guard.test.ts');
    expect(code, stderr).toBe(1);
    expect(report.testResults[0]?.assertionResults).toMatchObject([
      {
        status: 'failed',
        failureMessages: [
          expect.stringContaining('expected 1 to be 2'),
          expect.stringContaining('"fails on the first attempt and passes on the retry" failed and then passed on retry, so it is flaky'),
        ],
      },
      { status: 'passed' },
    ]);
  });

  it('keeps a Unix socket in a folder made in the temp folder under the 104-byte macOS path limit', async () => {
    const socketPath = join(await mkdtemp(join(tmpdir(), 'kimi-host-remote-')), 'daemon.sock');
    expect(Buffer.byteLength(socketPath)).toBeLessThan(104);
  });

  it('creates the AppData folders Windows resolves from USERPROFILE, so Electron can start under the isolated home', () => {
    const home = process.env['USERPROFILE'] ?? '';
    expect(process.env['APPDATA']).toBe(join(home, 'AppData', 'Roaming'));
    expect(process.env['LOCALAPPDATA']).toBe(join(home, 'AppData', 'Local'));
    expect(existsSync(join(home, 'AppData', 'Roaming'))).toBe(true);
    expect(existsSync(join(home, 'AppData', 'Local'))).toBe(true);
  });

  it('keeps product and git settings of the machine out of the test', () => {
    expect(Object.keys(process.env).filter((key) => key.startsWith('KIMI_') && !(key in TEST_ENV_DEFAULTS))).toEqual(process.platform === 'darwin' ? ['KIMI_CODE_WATCH'] : []);
    expect(process.env['KIMI_CODE_HOME']).toBeUndefined();
    expect(process.env['GIT_CONFIG_NOSYSTEM']).toBe('1');
    for (const [key, value] of Object.entries(TEST_ENV_DEFAULTS)) expect(process.env[key]).toBe(value);
  });
});

describe('file watching', () => {
  it('is off by default on macOS only', () => {
    expect(process.env['KIMI_CODE_WATCH']).toBe(process.platform === 'darwin' ? '0' : undefined);
  });

  describe('with useFileWatching', () => {
    useFileWatching();

    it.each(['first', 'second'])('is on for the %s test', () => {
      expect(process.env['KIMI_CODE_WATCH']).toBeUndefined();
    });
  });
});

describe('useIsolatedTestProcess stubs', () => {
  const isolatedHome = process.env['HOME'];
  const nativeFetch = globalThis.fetch;
  const seen: { byOwnAfterEach?: string; byLaterBeforeAll?: string } = {};

  describe('a test that stubs', () => {
    afterEach(() => {
      seen.byOwnAfterEach = process.env['TESTKIT_STUB_PROBE'];
    });

    it('stubs environment variables and globals for itself', () => {
      vi.stubEnv('TESTKIT_STUB_PROBE', 'stubbed');
      vi.stubEnv('HOME', join(isolatedHome ?? '', 'stubbed'));
      vi.stubGlobal('testkitStubProbe', 'stubbed');
      vi.stubGlobal('fetch', () => Promise.reject(new Error('stubbed fetch')));
      expect(process.env['TESTKIT_STUB_PROBE']).toBe('stubbed');
    });
  });

  describe('what runs after it', () => {
    beforeAll(() => {
      seen.byLaterBeforeAll = process.env['TESTKIT_STUB_PROBE'];
      vi.stubEnv('TESTKIT_STUB_FROM_BEFORE_ALL', 'stubbed');
    });

    it('restores a stub made in beforeAll before the first test starts', () => {
      expect(process.env['TESTKIT_STUB_FROM_BEFORE_ALL']).toBeUndefined();
    });

    it('keeps a test\'s stubs through its own afterEach and restores them before anything else runs', () => {
      expect(seen.byOwnAfterEach).toBe('stubbed');
      expect(seen.byLaterBeforeAll).toBeUndefined();
      expect(process.env['TESTKIT_STUB_PROBE']).toBeUndefined();
      expect(process.env['HOME']).toBe(isolatedHome);
      expect('testkitStubProbe' in globalThis).toBe(false);
      expect(globalThis.fetch).toBe(nativeFetch);
    });
  });
});

describe('warmModuleGraph', () => {
  const virtualData = {
    name: 'warm-module-graph-virtual-data',
    resolveId: (id: string) => (id === 'virtual:warm-data' ? '\0virtual:warm-data' : undefined),
    load: (id: string) => (id === '\0virtual:warm-data' ? 'export default 3;\n' : undefined),
  };

  async function vitestProject(files: Record<string, string>): Promise<TestProject> {
    const root = realpathSync.native(await mkdtemp(join(tmpdir(), 'warm-module-graph-')));
    for (const [name, source] of Object.entries(files)) await writeFile(join(root, name), source);
    const output = new PassThrough().resume();
    const vitest = await createVitest('test', { root, config: false, watch: false }, { logLevel: 'silent', plugins: [virtualData] }, { stdout: output, stderr: output });
    onTestFinished(() => vitest.close());
    const [project] = vitest.projects;
    if (project === undefined) throw new Error('Vitest created no project for the test root.');
    return project;
  }

  function transformedModules(project: TestProject, environment: string): string[] {
    const modules = [...(project.vite.environments[environment]?.moduleGraph.idToModuleMap.values() ?? [])];
    return modules.filter((module) => module.transformResult !== null).map((module) => basename(module.id ?? '')).toSorted();
  }

  it('transforms every module the entries reach, statically or dynamically, without running any of them', async () => {
    const project = await vitestProject({
      'entry.ts': "import { shared } from './shared';\nimport data from 'virtual:warm-data';\nexport const load = () => import('./lazy');\nexport const total = shared + data;\n",
      'shared.ts': "(globalThis as Record<string, unknown>)['warmModuleGraphRan'] = true;\nexport const shared = 1;\n",
      'lazy.ts': 'export const lazy = 2;\n',
      'unused.ts': 'export const unused = 4;\n',
    });

    await warmModuleGraph(project, ['/entry.ts']);

    expect(transformedModules(project, 'ssr')).toEqual(['\0virtual:warm-data', 'entry.ts', 'lazy.ts', 'shared.ts']);
    expect(transformedModules(project, 'client')).toEqual(['\0virtual:warm-data', 'entry.ts', 'lazy.ts', 'shared.ts']);
    expect('warmModuleGraphRan' in globalThis).toBe(false);
  });

  it('skips a reached module that does not transform, but fails with Vite\'s own error for an entry that does not', async () => {
    const project = await vitestProject({
      'entry.ts': "import { broken } from './broken';\nexport const value = broken;\n",
      'broken.ts': 'export const broken = ;\n',
    });

    await warmModuleGraph(project, ['/entry.ts']);

    expect(transformedModules(project, 'ssr')).toEqual(['entry.ts']);
    await expect(warmModuleGraph(project, ['/broken.ts'])).rejects.toMatchObject({
      message: expect.stringMatching(/^Vite could not transform \/broken\.ts in the (ssr|client) environment of project /),
      cause: expect.objectContaining({ message: expect.stringContaining('broken.ts') }),
    });
    await expect(warmModuleGraph(project, ['/missing.ts'])).rejects.toMatchObject({
      message: expect.stringMatching(/^Vite could not transform \/missing\.ts in the (ssr|client) environment of project /),
      cause: expect.objectContaining({ message: expect.stringContaining('missing.ts') }),
    });
  });
});

describe('kimiConfigToml', () => {
  it('writes the product config keys in snake case and quotes keys that need it', () => {
    const toml = kimiConfigToml({
      defaultModel: 'e2e/stub',
      defaultPermissionMode: 'yolo',
      defaultPlanMode: true,
      providers: { e2e: { type: 'kimi', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-test', customHeaders: { 'X-Test': '1' } } },
      models: { 'e2e/stub': { provider: 'e2e', model: 'stub', maxContextSize: 128_000, capabilities: ['image_in'], supportEfforts: ['low', 'high'], defaultEffort: 'high' } },
      loopControl: { max_attempts_per_step: 1 },
      hooks: [{ event: 'Stop', command: 'echo stopped' }],
    });
    expect(toml).toBe(
      [
        'default_model = "e2e/stub"',
        'default_permission_mode = "yolo"',
        'default_plan_mode = true',
        '',
        '[providers.e2e]',
        'type = "kimi"',
        'base_url = "http://127.0.0.1:1/v1"',
        'api_key = "sk-test"',
        '',
        '[providers.e2e.custom_headers]',
        'X-Test = "1"',
        '',
        '[models."e2e/stub"]',
        'provider = "e2e"',
        'model = "stub"',
        'max_context_size = 128000',
        'capabilities = [ "image_in" ]',
        'support_efforts = [ "low", "high" ]',
        'default_effort = "high"',
        '',
        '[loop_control]',
        'max_attempts_per_step = 1',
        '',
        '[[hooks]]',
        'event = "Stop"',
        'command = "echo stopped"',
        '',
      ].join('\n'),
    );
  });

  it('points a fake model config at any endpoint, so a test that never prompts needs no running model', () => {
    const toml = kimiConfigToml(
      fakeModelConfig(
        { origin: 'http://127.0.0.1:1', baseUrl: 'http://127.0.0.1:1/v1' },
        { type: 'openai', capabilities: ['thinking'], supportEfforts: ['low', 'high'], defaultEffort: 'low' },
      ),
    );
    expect(toml).toBe(
      [
        'default_model = "testkit"',
        '',
        '[providers.testkit]',
        'type = "openai"',
        'base_url = "http://127.0.0.1:1/v1"',
        'api_key = "sk-testkit"',
        '',
        '[models.testkit]',
        'provider = "testkit"',
        'model = "testkit-model"',
        'max_context_size = 262144',
        'capabilities = [ "thinking" ]',
        'support_efforts = [ "low", "high" ]',
        'default_effort = "low"',
        '',
      ].join('\n'),
    );
  });

  it('appends raw text so tests can write a broken config on purpose', () => {
    const toml = kimiConfigToml({ defaultModel: 'm', raw: '[providers.broken\ntype = ' });
    expect(toml).toBe('default_model = "m"\n\n[providers.broken\ntype = \n');
  });

  it('merges configs so a test can extend a base config', () => {
    const merged = mergeKimiConfig(
      { defaultModel: 'a', providers: { one: { type: 'openai' } }, hooks: [{ event: 'Stop', command: 'x' }] },
      { providers: { two: { type: 'kimi' } }, hooks: [{ event: 'Notification', command: 'y' }], raw: '# trailing' },
    );
    expect(merged.defaultModel).toBe('a');
    expect(Object.keys(merged.providers ?? {})).toEqual(['one', 'two']);
    expect(merged.hooks?.map((hook) => hook['event'])).toEqual(['Stop', 'Notification']);
    expect(merged.raw).toBe('# trailing');
  });
});

describe('createTestHome', () => {
  it('creates separate home, data and workspace directories and removes them', async () => {
    const home = await createTestHome('testkit-self-test');
    expect(new Set([home.home, home.dataDir, home.workspace]).size).toBe(3);
    for (const path of [home.home, home.dataDir, home.workspace]) {
      expect(path.startsWith(home.root)).toBe(true);
      expect(existsSync(path)).toBe(true);
    }
    await home.remove();
    expect(existsSync(home.root)).toBe(false);
  });

  it('lists the logs and the files inside each session the product left in the data directory, named by a short session id', async () => {
    const home = await createTestHome('testkit-records');
    try {
      expect(await productRecords(home)).toEqual([]);
      const session = join(home.dataDir, 'sessions', 'wm_1', 'session_062f87fe-8ae5-4768-864b-3dbdca8414a1');
      const written = [
        join(home.dataDir, 'logs', 'kimi-code.log'),
        join(home.dataDir, 'logs', 'incidents', 'incident.json'),
        join(session, 'agents', 'main', 'wire.jsonl'),
        join(session, 'agents', 'agent-1', 'wire.jsonl'),
        join(session, 'logs', 'kimi-code.log'),
        join(session, 'state.json'),
        join(session, 'agents', 'main', 'file-history', 'blob@v1'),
        join(session, 'presence', '1234.json'),
        join(home.dataDir, 'sessions', '.index-cache', 'scan.json'),
        join(home.dataDir, 'sessions', '.index-dirty', 'session_062f87fe-8ae5-4768-864b-3dbdca8414a1.1796292527341'),
        join(home.dataDir, 'config.toml'),
        join(home.dataDir, 'session_index.jsonl'),
        join(home.dataDir, 'cache', 'query-store', 'cluster.meta.json'),
      ];
      for (const path of written) {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, '{}\n');
      }
      const snapshots = join(home.root, 'product-records');
      const sessionSnapshot = join(snapshots, 'sessions', 'wm_1', 'session_062f87fe-8ae5-4768-864b-3dbdca8414a1');
      const records = await productRecords(home);
      expect(records).toEqual([
        { name: 'product-log-incidents/incident.json', path: join(snapshots, 'logs', 'incidents', 'incident.json') },
        { name: 'product-log-kimi-code.log', path: join(snapshots, 'logs', 'kimi-code.log') },
        { name: 'product-session-062f87fe/agents/agent-1/wire.jsonl', path: join(sessionSnapshot, 'agents', 'agent-1', 'wire.jsonl') },
        { name: 'product-session-062f87fe/agents/main/wire.jsonl', path: join(sessionSnapshot, 'agents', 'main', 'wire.jsonl') },
        { name: 'product-session-062f87fe/logs/kimi-code.log', path: join(sessionSnapshot, 'logs', 'kimi-code.log') },
        { name: 'product-session-062f87fe/state.json', path: join(sessionSnapshot, 'state.json') },
      ]);
      for (const record of records) expect('path' in record && (await readFile(record.path, 'utf8'))).toBe('{}\n');
    } finally {
      await home.remove();
    }
  });

  it('keeps what a product record held after the product replaces or removes the file', async () => {
    const home = await createTestHome('testkit-records');
    try {
      const session = join(home.dataDir, 'sessions', 'wm_1', 'session_062f87fe-8ae5-4768-864b-3dbdca8414a1');
      const state = join(session, 'state.json');
      const pending = join(session, 'state.json.tmp.17372.a475e11a');
      await mkdir(session, { recursive: true });
      await writeFile(state, '{"turn":1}\n');
      await writeFile(pending, '{"turn":2}\n');
      const records = await productRecords(home);
      await rename(pending, state);
      const held = await Promise.all(records.map(async (record) => [record.name, 'path' in record ? await readFile(record.path, 'utf8') : record.body]));
      expect(held).toEqual([
        ['product-session-062f87fe/state.json', '{"turn":1}\n'],
        ['product-session-062f87fe/state.json.tmp.17372.a475e11a', '{"turn":2}\n'],
      ]);
    } finally {
      await home.remove();
    }
  });

  it('names a product record over the size limit instead of attaching it', async () => {
    const home = await createTestHome('testkit-records');
    try {
      const wire = join(home.dataDir, 'sessions', 'wm_1', 'session_062f87fe-8ae5-4768-864b-3dbdca8414a1', 'agents', 'main', 'wire.jsonl');
      await mkdir(dirname(wire), { recursive: true });
      await writeFile(wire, Buffer.alloc(PRODUCT_RECORD_MAX_BYTES + 1));
      expect(await productRecords(home)).toEqual([
        {
          name: 'product-session-062f87fe/agents/main/wire.jsonl.too-large.txt',
          body: `${wire} was not attached: it has ${PRODUCT_RECORD_MAX_BYTES + 1} bytes, over the limit of ${PRODUCT_RECORD_MAX_BYTES} bytes.`,
        },
      ]);
    } finally {
      await home.remove();
    }
  });
});

describe('removeDirectory', () => {
  it.runIf(CAN_HOLD_A_PATH)('gives up within seconds and names the path when something deep in the directory stays held', async () => {
    const home = await createTestHome('testkit-remove');
    const held = await holdPathDeepIn(home);
    try {
      await expect(removeDirectory(home.root)).rejects.toThrow(held.path);
    } finally {
      await held.release();
      await home.remove();
    }
  }, 20_000);

  it.runIf(CAN_HOLD_A_PATH)('retries after failing on a held path and removes the directory once the path is released', async () => {
    const home = await createTestHome('testkit-remove');
    const held = await holdPathDeepIn(home);
    const listedByFirstAttempt = join(home.root, 'listed-by-first-attempt');
    const listedByRetry = join(home.root, 'listed-by-retry');
    await writeFile(listedByFirstAttempt, 'x');
    try {
      const removal = removeDirectory(home.root);
      await vi.waitFor(() => expect(existsSync(listedByFirstAttempt)).toBe(false), { timeout: 2_000 });
      await writeFile(listedByRetry, 'x');
      await vi.waitFor(() => expect(existsSync(listedByRetry)).toBe(false), { timeout: 2_000 });
      expect(existsSync(held.path)).toBe(true);
      await held.release();
      await removal;
      expect(existsSync(home.root)).toBe(false);
    } finally {
      await held.release();
      await home.remove();
    }
  }, 20_000);
});

describe('linkDirectory', () => {
  async function repositoryLinkedInto(home: TestHome): Promise<{ readonly repository: TestHome; readonly source: string; readonly app: string; readonly link: string }> {
    const repository = await createTestHome('linked-repository');
    const source = join(repository.workspace, 'native');
    await mkdir(join(source, 'src'), { recursive: true });
    await writeFile(join(source, 'main.c'), 'not committed\n');
    await writeFile(join(source, 'src', 'part.c'), 'not committed either\n');
    const app = join(home.root, 'app');
    await mkdir(app);
    const link = join(app, 'native');
    await home.linkDirectory(source, link);
    return { repository, source, app, link };
  }

  it('reads through to the folder it points at, and removing the test home leaves that folder whole', async () => {
    const home = await createTestHome('links');
    const { repository, source, link } = await repositoryLinkedInto(home);
    try {
      const before = await snapshotDirectory(source);
      expect(await readFile(join(link, 'main.c'), 'utf8')).toBe('not committed\n');

      await home.remove();

      expect(existsSync(home.root)).toBe(false);
      expect(directoryChanges(before, await snapshotDirectory(source))).toEqual([]);
    } finally {
      await home.remove();
      await repository.remove();
    }
  });

  it('stops without touching the folder a link points at when the system refuses to remove the link', async () => {
    const home = await createTestHome('refused-links');
    const { repository, source, app, link } = await repositoryLinkedInto(home);
    const release = await refuseToRemove(app, link);
    try {
      const before = await snapshotDirectory(source);
      const refusals: (string | undefined)[] = [];

      await expect(home.remove((error) => refusals.push(error.syscall))).rejects.toThrow(/EPERM|EACCES/u);

      expect(directoryChanges(before, await snapshotDirectory(source))).toEqual([]);
      expect(existsSync(join(link, 'main.c'))).toBe(true);
      expect(refusals).toEqual(['unlink']);
      await expect(rmdir(link)).rejects.toThrow(/EPERM|EACCES|ENOTDIR/u);
    } finally {
      await release();
      await home.remove();
      await repository.remove();
    }
  }, REMOVE_RETRY_BUDGET_MS * 3);
});

describe('snapshotDirectory', () => {
  it('reports exactly the files that were added, removed or changed between two snapshots', async () => {
    const home = await createTestHome('testkit-snapshot');
    try {
      await mkdir(join(home.workspace, 'nested'));
      await Promise.all([
        writeFile(join(home.workspace, 'kept.txt'), 'kept\n'),
        writeFile(join(home.workspace, 'edited.txt'), 'old\n'),
        writeFile(join(home.workspace, 'nested', 'removed.txt'), 'gone\n'),
      ]);
      const before = await snapshotDirectory(home.workspace);
      expect(before).toEqual({
        'edited.txt': contentDigest('old\n'),
        'kept.txt': contentDigest('kept\n'),
        'nested/removed.txt': contentDigest('gone\n'),
      });
      expect(directoryChanges(before, await snapshotDirectory(home.workspace))).toEqual([]);

      await Promise.all([
        writeFile(join(home.workspace, 'edited.txt'), 'new\n'),
        writeFile(join(home.workspace, 'nested', 'added.txt'), 'fresh\n'),
        rm(join(home.workspace, 'nested', 'removed.txt')),
      ]);
      expect(directoryChanges(before, await snapshotDirectory(home.workspace))).toEqual([
        { path: 'edited.txt', kind: 'changed' },
        { path: 'nested/added.txt', kind: 'added' },
        { path: 'nested/removed.txt', kind: 'removed' },
      ]);
    } finally {
      await home.remove();
    }
  });

  it('leaves a skipped top-level directory unread, so files that git creates and removes there cannot break the snapshot', async () => {
    const home = await createTestHome('testkit-snapshot');
    const git = join(home.workspace, '.git');
    try {
      await mkdir(join(git, 'objects'), { recursive: true });
      await Promise.all([writeFile(join(home.workspace, 'notes.txt'), 'kept\n'), writeFile(join(git, 'index.lock'), 'held\n')]);
      await chmod(git, 0o000);
      expect(await snapshotDirectory(home.workspace, { skip: ['.git'] })).toEqual({ 'notes.txt': contentDigest('kept\n') });
    } finally {
      await chmod(git, 0o755);
      await home.remove();
    }
  });

  it('tells a rewritten file with the same bytes from a changed one', async () => {
    const home = await createTestHome('testkit-snapshot');
    try {
      await writeFile(join(home.workspace, 'a.txt'), 'same\n');
      const before = await snapshotDirectory(home.workspace);
      await writeFile(join(home.workspace, 'a.txt'), 'same\n');
      expect(directoryChanges(before, await snapshotDirectory(home.workspace))).toEqual([]);
      expect(directoryChanges(before, { 'a.txt': contentDigest('same') })).toEqual([{ path: 'a.txt', kind: 'changed' }]);
    } finally {
      await home.remove();
    }
  });

  it('reports a file named like an Object.prototype member as added or removed, not changed', () => {
    const digest = contentDigest('content\n');
    expect(directoryChanges({}, { constructor: digest, toString: digest })).toEqual([
      { path: 'constructor', kind: 'added' },
      { path: 'toString', kind: 'added' },
    ]);
    expect(directoryChanges({ constructor: digest }, {})).toEqual([{ path: 'constructor', kind: 'removed' }]);
  });

  it.runIf(process.platform !== 'win32')('records a symbolic link by its target instead of following it', async () => {
    const home = await createTestHome('testkit-snapshot');
    try {
      await writeFile(join(home.workspace, 'target.txt'), 'content\n');
      await symlink('target.txt', join(home.workspace, 'link.txt'));
      expect(await snapshotDirectory(home.workspace)).toEqual({ 'link.txt': 'link:target.txt', 'target.txt': contentDigest('content\n') });
    } finally {
      await home.remove();
    }
  });
});

describe('media fixtures', () => {
  it('builds a valid solid PNG of the requested size', () => {
    const png = solidPng(3, 2, [0, 128, 255, 255]);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(3);
    expect(png.readUInt32BE(20)).toBe(2);
    const idatLength = png.readUInt32BE(33);
    const pixels = inflateSync(png.subarray(41, 41 + idatLength));
    expect(pixels.length).toBe(2 * (1 + 3 * 4));
    expect([...pixels.subarray(1, 5)]).toEqual([0, 128, 255, 255]);
  });

  it('ships a decodable one pixel PNG and an MP4 file type box', () => {
    const png = Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64');
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1);
    expect(png.readUInt32BE(20)).toBe(1);
    const mp4 = mp4Header();
    expect(mp4.readUInt32BE(0)).toBe(mp4.length);
    expect(mp4.subarray(4, 8).toString('ascii')).toBe('ftyp');
  });

  it('builds data URLs and keeps the broken variants broken', () => {
    expect(dataUrl('image/png', Buffer.from('ab'))).toBe('data:image/png;base64,YWI=');
    expect(BROKEN_DATA_URLS.missingComma.includes(',')).toBe(false);
  });
});

describe('zipArchive', () => {
  it('stores each entry uncompressed with its CRC and lists them in the central directory', () => {
    const archive = Buffer.from(zipArchive({ 'plugin.json': '{"name":"demo"}', 'skills/demo/SKILL.md': new Uint8Array([104, 105]) }));

    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
    expect(archive.readUInt16LE(8)).toBe(0);
    expect(archive.readUInt32LE(14)).toBe(crc32('{"name":"demo"}'));
    expect(archive.subarray(30, 30 + 'plugin.json'.length).toString('utf8')).toBe('plugin.json');
    const end = archive.length - 22;
    expect(archive.readUInt32LE(end)).toBe(0x06054b50);
    expect(archive.readUInt16LE(end + 10)).toBe(2);
    const central = archive.readUInt32LE(end + 16);
    expect(archive.readUInt32LE(central)).toBe(0x02014b50);
    expect(archive.includes(Buffer.from('skills/demo/SKILL.md'))).toBe(true);
  });

  it('zips a directory under slash-separated names in sorted order, with an entry per folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'zip-directory-'));
    await mkdir(join(root, 'skills', 'demo'), { recursive: true });
    await writeFile(join(root, 'skills', 'demo', 'SKILL.md'), 'hi');
    await writeFile(join(root, 'kimi.plugin.json'), '{"name":"demo"}');

    expect(Buffer.from(await zipDirectory(root))).toEqual(Buffer.from(zipArchive({
      'kimi.plugin.json': '{"name":"demo"}',
      'skills/': '',
      'skills/demo/': '',
      'skills/demo/SKILL.md': 'hi',
    })));
  });

  it('keeps every file of a directory in name order, also numeric names and names an object key would swallow', async () => {
    const root = await mkdtemp(join(tmpdir(), 'zip-directory-names-'));
    for (const name of ['2', '10', '__proto__']) await writeFile(join(root, name), name);

    const archive = Buffer.from(await zipDirectory(root));
    const names: string[] = [];
    for (let offset = 0; archive.readUInt32LE(offset) === 0x04034b50;) {
      const nameLength = archive.readUInt16LE(offset + 26);
      names.push(archive.toString('utf8', offset + 30, offset + 30 + nameLength));
      offset += 30 + nameLength + archive.readUInt32LE(offset + 18);
    }

    expect(names).toEqual(['10', '2', '__proto__']);
  });
});

describe('normalize', () => {
  it('numbers each distinct id by first appearance and keeps relations', () => {
    const value = normalize({
      first: '0f8fad5b-d9cb-469f-a165-70867728950e',
      again: 'see 0F8FAD5B-D9CB-469F-A165-70867728950E',
      second: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      at: '2026-11-18T07:40:32.123Z',
    });
    expect(value).toEqual({ first: '<uuid:1>', again: 'see <uuid:1>', second: '<uuid:2>', at: '<time>' });
  });

  it('replaces paths with tokens, including macOS private and Windows forms, and CRLF', () => {
    const value = normalize(
      ['/private/var/folders/x/home/a.txt', '/var/folders/x/home/b.txt', 'C:\\var\\folders\\x\\home', 'one\r\ntwo'],
      { paths: { '<home>': '/var/folders/x/home' } },
    );
    expect(value).toEqual(['<home>/a.txt', '<home>/b.txt', 'C:<home>', 'one\ntwo']);
  });

  it('finds a Windows path leaked into nested values, which a search of the raw JSON misses', () => {
    const repo = 'C:\\Users\\dev\\repo 测';
    const records = [{ properties: { path: repo } }, { properties: { cwd: slashPathOf(`${repo}\\sub`) } }];
    expect(JSON.stringify(records)).not.toContain(repo);
    expect(normalize(records, { paths: { '<repo>': repo } })).toEqual([
      { properties: { path: '<repo>' } },
      { properties: { cwd: '<repo>/sub' } },
    ]);
  });

  it('keeps one token per value across keys, ID arrays and inline UUIDs', () => {
    const normalizer = createNormalizer({ idKeys: ['item_id', 'prompt_ids'] });
    const prompt = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(normalizer({ item_id: prompt, prompt_ids: [prompt, 'p-2'], text: `see ${prompt.toUpperCase()}` })).toEqual({
      item_id: '<item_id:1>',
      prompt_ids: ['<item_id:1>', '<prompt_ids:1>'],
      text: 'see <item_id:1>',
    });
  });

  it('can keep time fields parseable for consumers that read them', () => {
    const value = normalize(
      { created_at: '2026-11-19T08:00:00.000Z', duration_ms: 1234, note: 'at 2026-11-19T08:00:00Z' },
      { timeKeys: ['created_at', 'duration_ms'], timePlaceholder: 'fixed' },
    );
    expect(value).toEqual({ created_at: FIXED_TIME, duration_ms: 0, note: `at ${FIXED_TIME}` });
    expect(Number.isNaN(Date.parse(value.created_at))).toBe(false);
  });

  it('tokenizes chosen keys and keeps numbering across calls of one normalizer', () => {
    const normalizer = createNormalizer({ idKeys: ['session_id'], timeKeys: ['created_at'] });
    expect(normalizer({ session_id: 'a', created_at: 17 })).toEqual({ session_id: '<session_id:1>', created_at: '<time>' });
    expect(normalizer([{ session_id: 'b' }, { session_id: 'a' }])).toEqual([{ session_id: '<session_id:2>' }, { session_id: '<session_id:1>' }]);
  });
});

describe('wait helpers', () => {
  it('until resolves with the first ready value and times out with the last value', async () => {
    let calls = 0;
    await expect(until('third call', () => (++calls >= 3 ? calls : false), { intervalMs: 1 })).resolves.toBe(3);
    await expect(until('never', () => false, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      /Timed out after 20 ms waiting for never \(last value: false\)/,
    );
  });

  it('waitForEvent settles once, unsubscribes, and reports what it waited for', async () => {
    let unsubscribed = 0;
    const settled = waitForEvent<number>(
      (settle) => {
        queueMicrotask(() => {
          settle(1);
          settle(2);
        });
        return () => {
          unsubscribed += 1;
        };
      },
      { timeoutMs: 1000, describe: () => 'a number' },
    );
    await expect(settled).resolves.toBe(1);
    expect(unsubscribed).toBe(1);
    const timedOut = waitForEvent<number>(() => () => undefined, { timeoutMs: 10, describe: () => 'nothing' });
    await expect(timedOut).rejects.toBeInstanceOf(WaitTimeoutError);
  });

  it('deferred and gate settle exactly once', async () => {
    const value = deferred<number>();
    value.resolve(1);
    value.resolve(2);
    await expect(value.promise).resolves.toBe(1);
    expect(value.settled).toBe(true);
    const door = gate();
    expect(door.isOpen).toBe(false);
    door.open();
    await door.wait();
    expect(door.isOpen).toBe(true);
  });

  it('nextTimeout settles once a timer of exactly that delay is scheduled, without moving the fake clock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const fakeSetTimeout = globalThis.setTimeout;
      const fired: number[] = [];
      let settled = false;
      const armed = nextTimeout(300).then(() => {
        settled = true;
      });
      setTimeout(() => fired.push(100), 100);
      await Promise.resolve();
      expect(settled).toBe(false);
      setTimeout(() => fired.push(300), 300);
      await armed;
      expect(fired).toEqual([]);
      expect(globalThis.setTimeout).toBe(fakeSetTimeout);
      await vi.advanceTimersByTimeAsync(299);
      expect(fired).toEqual([100]);
      await vi.advanceTimersByTimeAsync(1);
      expect(fired).toEqual([100, 300]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holdTimeout keeps the timer of that delay until the test fires it and schedules other delays normally', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const fired: string[] = [];
    let scheduled = false;
    const held = holdTimeout(60_000);
    void held.scheduled.then(() => {
      scheduled = true;
    });
    const other = setTimeout(() => fired.push('other'), 30_000);
    await Promise.resolve();
    expect(scheduled).toBe(false);
    clearTimeout(other);
    setTimeout((label: string) => fired.push(label), 60_000, 'held');
    await held.scheduled;
    expect(globalThis.setTimeout).toBe(realSetTimeout);
    expect(fired).toEqual([]);
    held.fire();
    expect(fired).toEqual(['held']);
    expect(() => held.fire()).toThrow('no setTimeout of 60000ms has been scheduled');
  });

  it('nextTimeout leaves the real setTimeout in place when fake timers are torn down before mocks are restored', async () => {
    const realSetTimeout = globalThis.setTimeout;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const armed = nextTimeout(5);
      setTimeout(() => undefined, 5);
      await armed;
    } finally {
      vi.useRealTimers();
    }
    vi.restoreAllMocks();
    expect(globalThis.setTimeout).toBe(realSetTimeout);
  });

  it('holdTimeout puts setTimeout back when the test ends before the code under test schedules that delay', () => {
    const realSetTimeout = globalThis.setTimeout;
    onTestFinished(() => {
      expect(globalThis.setTimeout).toBe(realSetTimeout);
    });
    void holdTimeout(7);
    expect(globalThis.setTimeout).not.toBe(realSetTimeout);
  });

  it('refuses a second timer wait while the first is still waiting', () => {
    void nextTimeout(5);
    expect(() => holdTimeout(6)).toThrow('another nextTimeout or holdTimeout is still waiting for its timer');
    expect(() => nextTimeout(5)).toThrow('another nextTimeout or holdTimeout is still waiting for its timer');
  });
});

describe('network guard', () => {
  it('resolves numeric port strings to the same TCP host as numeric ports', () => {
    for (const port of [443, '443', '00443', '0x1bb', '4e2', ' +443 ', '0', '65535']) {
      expect(tcpTargetOf([port, '127.0.0.1'])).toEqual({ host: '127.0.0.1', port });
    }
    expect(tcpTargetOf(['443'])).toEqual({ host: 'localhost', port: '443' });
    expect(tcpTargetOf(['443', ''])).toEqual({ host: 'localhost', port: '443' });
  });

  it('leaves IPC paths and invalid positional port strings to Node', () => {
    for (const path of ['./443', '-1', 'example.sock', String.raw`\\.\pipe\example`]) {
      expect(tcpTargetOf([path])).toBeUndefined();
    }
    expect(tcpTargetOf([{ path: '443' }])).toBeUndefined();
    for (const port of ['', '  ', '65536', '0.5', 'Infinity']) {
      expect(tcpTargetOf([port, '127.0.0.1'])).toBeUndefined();
    }
  });

  it('uses a TCP port when the options contain an empty IPC path', () => {
    const options = { host: '127.0.0.1', port: '443', path: '' };
    expect(tcpTargetOf([options])).toEqual({ host: '127.0.0.1', port: '443' });
    expect(tcpTargetOf([[options, null]])).toEqual({ host: '127.0.0.1', port: '443' });
  });

  it('recognizes the IPv4 loopback range only for valid IPv4 literals', () => {
    const loopback = [
      '127.0.0.1', '127.255.255.255', 'localhost', 'app.localhost', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1',
    ];
    const other = ['192.0.2.1', '127.example.test', '127.0.0.256', '[127.0.0.1]'];
    expect(loopback.filter(isLoopback)).toEqual(loopback);
    expect(other.filter(isLoopback)).toEqual([]);
  });

  it('fails a test that handled a blocked connection and clears the violation for the next test', async () => {
    const { code, report, stderr } = await runFixtureFile('network-guard.test.ts', ['--disableConsoleIntercept']);
    expect(code).toBe(1);
    const violation = expect.stringContaining('The test tried to reach 1 non-loopback address(es); tests must stay offline:\n- blocked.example.test:443');
    expect(report.testResults[0]?.assertionResults).toMatchObject([
      { status: 'failed', failureMessages: [violation] },
      { status: 'failed', failureMessages: [violation] },
      { status: 'failed', failureMessages: [expect.stringContaining('setup.example.test:443\n- teardown.example.test:443')] },
      { status: 'failed', failureMessages: [violation] },
      { status: 'failed', failureMessages: [expect.stringContaining('first.example.test:443\n- shared.example.test:443')] },
      { status: 'failed', failureMessages: [expect.stringContaining('second.example.test:443\n- shared.example.test:443')] },
      { status: 'passed' },
    ]);
    expect(stderr).toContain('reports KAP diagnostics for a network failure\ntestkit fake model state:');
    expect(stderr.match(/KAP WebSocket frames:\n\(none received\)\nKAP server logs:/g)).toHaveLength(1);
    expect(stderr).toContain('network diagnostic server started');
  });

  it('loads under jsdom and fails the tests whose fetch, XMLHttpRequest or WebSocket leaves the machine', async () => {
    const { code, report, stderr } = await runFixtureFile('jsdom-preset.test.ts');
    expect(code, stderr).toBe(1);
    const violation = expect.stringContaining('The test tried to reach 1 non-loopback address(es); tests must stay offline:\n- blocked.example.test:443');
    expect(report.testResults[0]?.assertionResults).toMatchObject([
      { status: 'passed' },
      { status: 'failed', failureMessages: [violation] },
      { status: 'failed', failureMessages: [violation] },
      { status: 'failed', failureMessages: [violation] },
    ]);
  });

  it('lets loopback connections through', async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const guard = installNetworkGuard();
    try {
      await expect(get(`http://127.0.0.1:${address.port}/`)).resolves.toBe('connected');
      expect(guard.violations()).toEqual([]);
    } finally {
      guard.uninstall();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('fake MCP server', () => {
  it('launches a PATH shim with exact arguments and reports a server failure', async () => {
    const home = await createTestHome('fake-mcp-shim');
    try {
      const binDir = join(home.root, 'bin');
      const argvLog = join(home.root, 'argv.json');
      const startLog = join(home.root, 'starts.jsonl');
      const callLog = join(home.root, 'calls.jsonl');
      const entry = fakeMcpServer('shim', {
        shim: { binDir, argvLog, args: ['two words', '你好 世界'] },
        startLog,
        callLog,
        tools: [{ name: 'ping', reply: 'shim reached' }],
      });
      expect(entry.command).toMatch(/^fake-mcp-shim-[a-f0-9-]+$/);
      const script = await readFile(join(binDir, `${entry.command}${process.platform === 'win32' ? '.cmd' : ''}`));
      expect([...script].every((byte) => byte < 128)).toBe(true);
      const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
      vi.stubEnv(pathKey, [binDir, process.env[pathKey]].filter((value) => value !== undefined).join(delimiter));
      const client = new Client({ name: 'testkit-test', version: '0.0.0' });
      try {
        await client.connect(new StdioClientTransport({ ...stdioParams(entry), env: { ...testEnv(), ...entry.env } }));
        expect(await client.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'shim reached' }] });
        expect(JSON.parse(await readFile(argvLog, 'utf8'))).toEqual([entry.args[0], 'two words', '你好 世界']);
        expect(await readMcpCalls(callLog)).toEqual([{ server: 'shim', tool: 'ping', arguments: {} }]);
        expect((await readMcpStarts(startLog)).map(({ server }) => server)).toEqual(['shim']);
      } finally {
        await client.close();
      }

      const failing = fakeMcpServer('broken-shim', {
        shim: { binDir, argvLog, args: ['two words', '你好 世界'] },
        tools: [],
        exitBeforeConnect: { code: 2, stderr: 'shim server failed' },
      });
      const transport = new StdioClientTransport({ ...stdioParams(failing), env: { ...testEnv(), ...failing.env }, stderr: 'pipe' });
      const stderr = text(transport.stderr as Readable);
      const brokenClient = new Client({ name: 'testkit-test', version: '0.0.0' });
      try {
        await expect(brokenClient.connect(transport)).rejects.toThrow();
        expect(await stderr).toContain('shim server failed');
        expect(JSON.parse(await readFile(argvLog, 'utf8'))).toEqual([failing.args[0], 'two words', '你好 世界']);
      } finally {
        await brokenClient.close();
      }
    } finally {
      await home.remove();
    }
  });

  it('answers the official MCP client over stdio and logs every call', async () => {
    const home = await createTestHome('fake-mcp');
    try {
      const callLog = join(home.root, 'mcp-calls.jsonl');
      const entry = fakeMcpServer('docs', {
        callLog,
        tools: [
          { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' },
          { name: 'ping' },
        ],
      });
      const client = new Client({ name: 'testkit-test', version: '0.0.0' });
      await client.connect(new StdioClientTransport({ command: entry.command, args: [...entry.args] }));
      try {
        expect((await client.listTools()).tools).toEqual([
          { name: 'search', description: 'Search the docs.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
          { name: 'ping', inputSchema: { type: 'object', properties: {} } },
        ]);
        expect(await client.callTool({ name: 'search', arguments: { query: 'cache' } })).toMatchObject({ content: [{ type: 'text', text: 'found 2 pages' }] });
        expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({ content: [{ type: 'text', text: 'ping done' }] });
        expect(await client.callTool({ name: 'missing', arguments: {} })).toMatchObject({ isError: true });
      } finally {
        await client.close();
      }
      expect(await readMcpCalls(callLog)).toEqual([
        { server: 'docs', tool: 'search', arguments: { query: 'cache' } },
        { server: 'docs', tool: 'ping', arguments: {} },
        { server: 'docs', tool: 'missing', arguments: {} },
      ]);
    } finally {
      await home.remove();
    }
  });

  it('writes the mcp.json that the product reads, and reads no calls before the first one', async () => {
    const home = await createTestHome('fake-mcp-config');
    try {
      const entry = fakeMcpServer('docs', { tools: [{ name: 'ping' }] });
      const path = await writeMcpConfig(join(home.dataDir, 'mcp.json'), { docs: entry });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ mcpServers: { docs: { command: process.execPath, args: [...entry.args] } } });
      expect(await readMcpCalls(join(home.root, 'never-written.jsonl'))).toEqual([]);
      await writeMcpConfig(path, { docs: entry, wiki: { transport: 'http', url: 'http://127.0.0.1:9/mcp', deferred: true } });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
        mcpServers: { docs: { command: process.execPath, args: [...entry.args] }, wiki: { transport: 'http', url: 'http://127.0.0.1:9/mcp', deferred: true } },
      });
    } finally {
      await home.remove();
    }
  });

  it('renders replies from the call arguments, its environment, its cwd and the client name', async () => {
    const home = await createTestHome('fake-mcp-replies');
    try {
      const structured = { rows: [{ id: 1 }], total: 1 };
      const entry = fakeMcpServer('replies', {
        tools: [
          { name: 'echo', reply: { text: { argument: 'text' } } },
          { name: 'read_env', reply: { text: { envNamedBy: 'name' } } },
          { name: 'get_cwd', reply: { text: { cwd: true } } },
          { name: 'whoami', reply: { text: { clientName: true } } },
          { name: 'boom', reply: { text: 'boom!', isError: true } },
          { name: 'structured', reply: { structuredContent: structured, meta: { 'example.com/trace': 'abc123' } } },
        ],
      });
      const client = await connectStdio(entry, { cwd: home.workspace, env: { ...testEnv(), EXAMPLE_VALUE: 'from-env' } });
      try {
        const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
        expect(await call('echo', { text: 'hello' })).toEqual({ content: [{ type: 'text', text: 'hello' }] });
        expect(await call('read_env', { name: 'EXAMPLE_VALUE' })).toEqual({ content: [{ type: 'text', text: 'from-env' }] });
        expect(await call('read_env', { name: 'EXAMPLE_MISSING' })).toEqual({ content: [{ type: 'text', text: '' }] });
        expect(await call('whoami')).toEqual({ content: [{ type: 'text', text: 'testkit-test' }] });
        expect(await call('boom')).toEqual({ content: [{ type: 'text', text: 'boom!' }], isError: true });
        expect(await call('structured')).toEqual({ content: [], structuredContent: structured, _meta: { 'example.com/trace': 'abc123' } });
        const cwd = await call('get_cwd');
        expect(cwd.content).toEqual([{ type: 'text', text: expect.any(String) }]);
        expect(realpathSync((cwd.content as Array<{ text: string }>)[0]!.text)).toBe(realpathSync(home.workspace));
      } finally {
        await client.close();
      }
    } finally {
      await home.remove();
    }
  });

  it('logs where it started, then fails or exits on cue', async () => {
    const home = await createTestHome('fake-mcp-lifecycle');
    try {
      const startLog = join(home.root, 'mcp-starts.jsonl');
      const failing = new StdioClientTransport({ ...stdioParams(fakeMcpServer('broken', { tools: [], startLog, exitBeforeConnect: { code: 2, stderr: 'fatal: missing API token' } })), stderr: 'pipe' });
      const stderr = failing.stderr === null ? Promise.resolve('') : text(failing.stderr as Readable);
      await expect(new Client({ name: 'testkit-test', version: '0.0.0' }).connect(failing)).rejects.toThrow();
      expect(await stderr).toContain('fatal: missing API token');

      const replying = await connectStdio(fakeMcpServer('replying', { tools: [{ name: 'exit_after_reply', reply: 'bye', exitAfterReply: { code: 0 } }] }));
      const repliedThenClosed = closed(replying);
      expect(await replying.callTool({ name: 'exit_after_reply', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'bye' }] });
      await repliedThenClosed;

      const exitSignal = join(home.root, 'exit');
      const crashing = await connectStdio(fakeMcpServer('crashing', { tools: [{ name: 'ping' }], exitAfterConnect: { whenFile: exitSignal } }));
      const crashed = closed(crashing);
      expect(await crashing.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
      await writeFile(exitSignal, '');
      await crashed;

      expect((await readMcpStarts(startLog)).map((start) => start.server)).toEqual(['broken']);
      expect(realpathSync((await readMcpStarts(startLog))[0]!.cwd)).toBe(realpathSync(process.cwd()));
    } finally {
      await home.remove();
    }
  });

  it('can leave tools/list unanswered so the client times out', async () => {
    const client = await connectStdio(fakeMcpServer('hanging', { tools: [{ name: 'ping' }], hangListTools: true }));
    try {
      await expect(client.listTools(undefined, { timeout: 200 })).rejects.toThrow(/timed out/i);
      expect(await client.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
    } finally {
      await client.close();
    }
  });

  it('hands out tools/list in pages and refuses a cursor it never issued', async () => {
    const client = await connectStdio(fakeMcpServer('paged', { tools: [{ name: 'search' }, { name: 'read' }, { name: 'write' }], toolsPerPage: 2 }));
    try {
      const first = await client.listTools();
      expect(first.tools.map((tool) => tool.name)).toEqual(['search', 'read']);
      const second = await client.listTools({ cursor: first.nextCursor });
      expect(second.tools.map((tool) => tool.name)).toEqual(['write']);
      expect(second.nextCursor).toBeUndefined();
      await expect(client.listTools({ cursor: 'made-up' })).rejects.toThrow('Unknown cursor made-up');
    } finally {
      await client.close();
    }
  });

  it('serves every streamable HTTP client its own session and announces tool changes to each', async () => {
    const server = await startFakeMcpHttpServer({ tools: [{ name: 'echo', reply: { text: { argument: 'text' } } }] });
    const clients = [await connectHttp(server.url), await connectHttp(server.url)];
    try {
      const announced = clients.map(() => 0);
      clients.forEach((client, index) => {
        client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
          announced[index] = (announced[index] ?? 0) + 1;
        });
      });
      expect(await clients[1]!.callTool({ name: 'echo', arguments: { text: 'second session' } })).toEqual({ content: [{ type: 'text', text: 'second session' }] });

      server.addTool({ name: 'added', description: 'Initial description' });
      await until('both clients hear about the added tool', () => announced.every((count) => count === 1));
      const listed = server.answered.filter((request) => request.rpcMethods.includes('tools/list')).length;
      expect((await clients[0]!.listTools()).tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
      expect(server.answered.filter((request) => request.rpcMethods.includes('tools/list'))).toHaveLength(listed + 1);
      expect(server.answered.every((request) => server.requests.includes(request))).toBe(true);
      server.updateTool('added', { description: 'Updated description' });
      await until('both clients hear about the updated tool', () => announced.every((count) => count === 2));
      expect((await clients[0]!.listTools()).tools.find((tool) => tool.name === 'added')?.description).toBe('Updated description');
      server.removeTool('added');
      await until('both clients hear about the removed tool', () => announced.every((count) => count === 3));
      expect((await clients[1]!.listTools()).tools.map((tool) => tool.name)).toEqual(['echo']);
      expect(server.requests.filter((request) => request.rpcMethods.includes('initialize'))).toHaveLength(2);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await server.close();
    }
  });

  it('drops every MCP session on disconnect, so a client has to initialize again', async () => {
    const server = await startFakeMcpHttpServer({ tools: [{ name: 'ping' }] });
    const clients: Client[] = [];
    try {
      clients.push(await connectHttp(server.url));
      await server.disconnect();
      await expect(clients[0]!.listTools()).rejects.toMatchObject({ code: 404 });
      clients.push(await connectHttp(server.url));
      expect((await clients[1]!.listTools()).tools.map((tool) => tool.name)).toEqual(['ping']);
      expect(server.requests.filter((request) => request.rpcMethods.includes('initialize'))).toHaveLength(2);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await server.close();
    }
  });

  it('turns away requests without the bearer token and lets the test answer a request itself', async () => {
    let failures = 1;
    const server = await startFakeMcpHttpServer({
      tools: [{ name: 'ping' }],
      bearerToken: 'good-token',
      intercept: () => (failures-- > 0 ? { status: 503, text: 'Temporarily unavailable' } : undefined),
    });
    try {
      await expect(connectHttp(server.url, 'good-token')).rejects.toMatchObject({ code: 503 });
      await expect(connectHttp(server.url)).rejects.toMatchObject({ code: 401 });
      const client = await connectHttp(server.url, 'good-token');
      try {
        expect(await client.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
      } finally {
        await client.close();
      }
      expect(server.requests[0]).toMatchObject({ method: 'POST', path: '/mcp', rpcMethods: ['initialize'] });
    } finally {
      await server.close();
    }
  });

  it('asks for OAuth the way a real MCP server does and serves its tools only with the token issued after the user approves', async () => {
    const server = await startFakeMcpHttpServer({ name: 'tracker', tools: [{ name: 'ping', reply: 'pong' }], oauth: true });
    try {
      const refused = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' });
      expect(refused.status).toBe(401);
      expect(refused.headers.get('www-authenticate')).toBe(`Bearer error="invalid_token", resource_metadata="${server.origin}/.well-known/oauth-protected-resource/mcp"`);

      const client = memoryOAuthClient('http://127.0.0.1:9/callback');
      expect(await auth(client.provider, { serverUrl: server.url })).toBe('REDIRECT');
      const page = await fetch(client.authorizationUrl());
      const html = await page.text();
      expect(html).toContain('<title>Authorize tracker</title>');
      expect(html).toContain(`<button type="submit">${FAKE_MCP_OAUTH_APPROVE}</button>`);
      const approval = await fetch(new URL(/action="([^"]+)"/.exec(html)![1]!, server.origin), { method: 'POST', body: new URLSearchParams({ request: /name="request" value="([^"]+)"/.exec(html)![1]! }), redirect: 'manual' });
      expect(approval.status).toBe(302);
      const callback = new URL(approval.headers.get('location')!);
      expect(`${callback.origin}${callback.pathname}`).toBe('http://127.0.0.1:9/callback');
      expect(callback.searchParams.get('state')).toBe(client.provider.state?.());
      const code = callback.searchParams.get('code')!;

      const wrongVerifier = await fetch(`${server.origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: 'not-the-verifier', client_id: client.clientId(), redirect_uri: 'http://127.0.0.1:9/callback' }) });
      expect(wrongVerifier.status).toBe(400);
      expect(await auth(client.provider, { serverUrl: server.url, authorizationCode: code })).toBe('AUTHORIZED');
      await expect(auth(client.provider, { serverUrl: server.url, authorizationCode: code })).rejects.toThrow(/already used/);
      expect(server.oauth).toMatchObject({ registrations: 1, approvals: 1 });
      expect(server.oauth?.issuedTokens).toEqual([client.accessToken()]);

      await expect(connectHttp(server.url, 'made-up-token')).rejects.toMatchObject({ code: 401 });
      const connected = await connectHttp(server.url, client.accessToken());
      try {
        expect(await connected.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'pong' }] });
      } finally {
        await connected.close();
      }
    } finally {
      await server.close();
    }
  });

  it('refuses an authorization request from an unregistered client or for an unregistered redirect URI', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], oauth: true });
    try {
      const unknown = await fetch(`${server.origin}/oauth/authorize?response_type=code&client_id=nobody&redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fcallback&code_challenge=x&code_challenge_method=S256`);
      expect(unknown.status).toBe(400);
      expect(await unknown.text()).toContain('unknown client_id');
      const registered = (await (await fetch(`${server.origin}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://127.0.0.1:9/callback'] }) })).json()) as { client_id: string };
      const elsewhere = await fetch(`${server.origin}/oauth/authorize?response_type=code&client_id=${registered.client_id}&redirect_uri=http%3A%2F%2F127.0.0.1%3A8%2Fcallback&code_challenge=x&code_challenge_method=S256`);
      expect(elsewhere.status).toBe(400);
      expect(await elsewhere.text()).toContain('was not registered');
      await expect(startFakeMcpHttpServer({ tools: [], oauth: true, bearerToken: 'fixed' })).rejects.toThrow(/either a fixed bearerToken or oauth/);
    } finally {
      await server.close();
    }
  });

  it('refuses requests that leave out the resource indicator or carry a malformed PKCE verifier, as the MCP authorization spec requires', async () => {
    const server = await startFakeMcpHttpServer({ tools: [], oauth: true });
    const redirectUri = 'http://127.0.0.1:9/callback';
    try {
      const { client_id: clientId } = (await (await fetch(`${server.origin}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: [redirectUri] }) })).json()) as { client_id: string };
      const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
      const authorize = (query: Record<string, string>) =>
        fetch(`${server.origin}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge_method: 'S256', ...query }).toString()}`);
      const codeFor = async (challenge: string) => {
        const html = await (await authorize({ code_challenge: challenge, resource: server.url })).text();
        const approval = await fetch(`${server.origin}/oauth/approve`, { method: 'POST', body: new URLSearchParams({ request: /name="request" value="([^"]+)"/.exec(html)![1]! }), redirect: 'manual' });
        return new URL(approval.headers.get('location')!).searchParams.get('code')!;
      };
      const exchange = (form: Record<string, string>) => fetch(`${server.origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri, ...form }) });
      const verifier = 'a'.repeat(43);

      const withoutResource = await authorize({ code_challenge: challengeOf(verifier) });
      expect(withoutResource.status).toBe(400);
      expect(await withoutResource.text()).toContain('resource');
      const otherResource = await authorize({ code_challenge: challengeOf(verifier), resource: `${server.origin}/other` });
      expect(otherResource.status).toBe(400);
      const malformedChallenge = await authorize({ code_challenge: 'x', resource: server.url });
      expect(malformedChallenge.status).toBe(400);
      expect(await malformedChallenge.text()).toContain('code_challenge');

      const missingVerifier = await exchange({ code: await codeFor(challengeOf('')), resource: server.url });
      expect(missingVerifier.status).toBe(400);
      const shortVerifier = await exchange({ code: await codeFor(challengeOf('abc')), code_verifier: 'abc', resource: server.url });
      expect(shortVerifier.status).toBe(400);
      expect(await shortVerifier.json()).toMatchObject({ error: 'invalid_grant' });
      const tokenWithoutResource = await exchange({ code: await codeFor(challengeOf(verifier)), code_verifier: verifier });
      expect(tokenWithoutResource.status).toBe(400);
      expect(await exchange({ code: await codeFor(challengeOf(verifier)), code_verifier: verifier, resource: server.url })).toMatchObject({ status: 200 });
      expect(server.oauth?.issuedTokens).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});

interface MemoryOAuthClient {
  readonly provider: OAuthClientProvider;
  authorizationUrl(): URL;
  clientId(): string;
  accessToken(): string;
}

function memoryOAuthClient(redirectUrl: string): MemoryOAuthClient {
  let client: Awaited<ReturnType<OAuthClientProvider['clientInformation']>>;
  let tokens: Awaited<ReturnType<OAuthClientProvider['tokens']>>;
  let verifier = '';
  let authorizationUrl: URL | undefined;
  const state = 'state-from-the-client';
  return {
    provider: {
      redirectUrl,
      clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'], client_name: 'Testkit' },
      state: () => state,
      clientInformation: () => client,
      saveClientInformation: (information) => {
        client = information;
      },
      tokens: () => tokens,
      saveTokens: (saved) => {
        tokens = saved;
      },
      redirectToAuthorization: (url) => {
        authorizationUrl = url;
      },
      saveCodeVerifier: (saved) => {
        verifier = saved;
      },
      codeVerifier: () => verifier,
    },
    authorizationUrl: () => {
      if (authorizationUrl === undefined) throw new Error('The client was never sent to the authorization page.');
      return authorizationUrl;
    },
    clientId: () => client?.client_id ?? '',
    accessToken: () => tokens?.access_token ?? '',
  };
}

function stdioParams(entry: McpServerEntry): { command: string; args: string[] } {
  return { command: entry.command, args: [...entry.args] };
}

async function connectStdio(entry: McpServerEntry, options: { cwd?: string; env?: Record<string, string> } = {}): Promise<Client> {
  const client = new Client({ name: 'testkit-test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ ...stdioParams(entry), ...options }));
  return client;
}

async function connectHttp(url: string, bearerToken?: string): Promise<Client> {
  const client = new Client({ name: 'testkit-test', version: '0.0.0' });
  const headers = bearerToken === undefined ? undefined : { authorization: `Bearer ${bearerToken}` };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

function closed(client: Client): Promise<void> {
  return new Promise((resolve) => {
    client.onclose = resolve;
  });
}

interface FixtureRun {
  readonly code: number | null;
  readonly report: { testResults: { message?: string; assertionResults: { status: string; failureMessages: string[] }[] }[] };
  readonly stderr: string;
}

async function runFixtureFile(file: string, extraArgs: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): Promise<FixtureRun> {
  const vitest = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
  const args = [vitest, 'run', file, '--dir', 'test-fixtures', '--reporter=json', ...extraArgs];
  const probe = spawn(process.execPath, args, { cwd: resolve(import.meta.dirname, '..'), env });
  const [stdout, stderr, [code]] = await Promise.all([text(probe.stdout), text(probe.stderr), once(probe, 'close')]);
  return { code: code as number | null, report: JSON.parse(stdout) as FixtureRun['report'], stderr };
}

function get(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, (response) => {
      response.resume();
      resolve('connected');
    });
    request.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'HPE_INVALID_CONSTANT') resolve('connected');
      else reject(error);
    });
    request.end();
  });
}

describe('expectGolden', () => {
  const options = { kind: 'probe', refreshCommand: 'pnpm qa:refresh probe' };

  it('lists every changed field with its JSON pointer and the refresh command', async () => {
    const home = await createTestHome('testkit-golden');
    try {
      const path = join(home.root, 'golden.json');
      await writeFile(path, stableJson({ a: 1, list: [1, 2], nested: { 'x/y': 'old', gone: true } }));
      await expect(expectGolden(path, { a: 1, list: [1, 3, 4], nested: { 'x/y': 'new', added: 1 } }, options)).rejects.toThrow(
        [
          'differs from the committed golden in 5 place(s):',
          '- /list/1: expected 2, received 3',
          '- /list/2: expected <absent>, received 4',
          '- /nested/added: expected <absent>, received 1',
          '- /nested/gone: expected true, received <absent>',
          '- /nested/x~1y: expected "old", received "new"',
          'To accept the change intentionally: pnpm qa:refresh probe',
        ].join('\n'),
      );
    } finally {
      await home.remove();
    }
  });

  it('accepts a checkout with CRLF line endings and reports missing goldens', async () => {
    const home = await createTestHome('testkit-golden');
    try {
      const path = join(home.root, 'golden.json');
      await writeFile(path, stableJson({ b: [1], a: 'x' }).replaceAll('\n', '\r\n'));
      await expect(expectGolden(path, { a: 'x', b: [1] }, options)).resolves.toBeUndefined();
      await expect(expectGolden(join(home.root, 'missing.json'), {}, options)).rejects.toThrow(/Missing golden .*pnpm qa:refresh probe/);
    } finally {
      await home.remove();
    }
  });

  it('writes only when the matching refresh is requested and never in CI', async () => {
    const home = await createTestHome('testkit-golden');
    vi.stubEnv(REFRESH_ENV, 'probe');
    vi.stubEnv('CI', undefined);
    try {
      const path = join(home.root, 'nested', 'golden.json');
      await expectGolden(path, { z: 1, a: 2 }, options);
      await expect(readFile(path, 'utf8')).resolves.toBe('{\n  "a": 2,\n  "z": 1\n}\n');
      vi.stubEnv('CI', 'true');
      await expect(expectGolden(path, { z: 3 }, options)).rejects.toThrow(/CI only verifies committed goldens/);
      vi.stubEnv(REFRESH_ENV, 'other');
      await expect(expectGolden(path, { z: 1, a: 2 }, options)).resolves.toBeUndefined();
    } finally {
      await home.remove();
    }
  });

  it('reports structural differences only', () => {
    expect(jsonDifferences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
    expect(jsonDifferences([1], { 0: 1 })).toEqual([{ pointer: '', expected: [1], actual: { 0: 1 } }]);
  });
});

it('serves a receipt and counts the unfinished archive only when the client disconnects', async () => {
  const site = await startBrowserSite();
  try {
    const receipt = await fetch(`${site.origin}/receipt.csv`);
    expect(receipt.headers.get('content-disposition')).toBe('attachment; filename="receipt.csv"');
    expect(await receipt.text()).toBe('batch,items\nDecember,17\n');

    const archive = await fetch(`${site.origin}/archive.bin`);
    expect(archive.headers.get('content-disposition')).toBe('attachment; filename="archive.bin"');
    expect(archive.headers.has('content-length')).toBe(false);
    expect(site.interruptedArchiveBytes).toBeUndefined();
    const interrupted = site.waitForArchiveInterruption();
    await archive.body!.cancel();
    const bytes = await interrupted;
    expect(site.interruptedArchiveBytes).toBeGreaterThan(0);
    expect(bytes).toBe(site.interruptedArchiveBytes);
    await expect(site.waitForArchiveInterruption()).resolves.toBe(bytes);
    const next = await fetch(`${site.origin}/archive.bin`);
    expect(site.interruptedArchiveBytes).toBeUndefined();
    await expect(site.waitForArchiveInterruption()).rejects.toThrow('single /archive.bin request');
    await next.body!.cancel();
  } finally {
    await site.close();
  }
});

async function readArchive(response: Response) {
  const reader = response.body!.getReader();
  let received = 0;
  while (received < 101 * 1_024 ** 2) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('The server ended the archive response');
    received += chunk.value.byteLength;
  }
  return reader;
}

it('allows a prompt disconnect after a slow archive transfer crosses the original five-second deadline', async () => {
  const site = await startBrowserSite();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const interrupted = site.waitForArchiveInterruption();
    const response = await fetch(`${site.origin}/archive.bin`);
    vi.advanceTimersByTime(4_430);
    const reader = await readArchive(response);
    vi.advanceTimersByTime(806);
    expect(site.interruptedArchiveBytes).toBeUndefined();
    await reader.cancel();
    await expect(interrupted).resolves.toBe(101 * 1_024 ** 2);
  } finally {
    vi.useRealTimers();
    await site.close();
  }
});

it.each([
  { sendMs: 1_000, remainingMs: 5_000 },
  { sendMs: 8_000, remainingMs: 2_000 },
])('gives the client $remainingMs ms to disconnect after a $sendMs ms archive transfer', async ({ sendMs, remainingMs }) => {
  const site = await startBrowserSite();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    let settled = false;
    const interrupted = site.waitForArchiveInterruption().finally(() => { settled = true; });
    const rejected = expect(interrupted).rejects.toThrow('disconnect from /archive.bin');
    const response = await fetch(`${site.origin}/archive.bin`);
    vi.advanceTimersByTime(sendMs);
    const reader = await readArchive(response);
    await vi.advanceTimersByTimeAsync(remainingMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(site.interruptedArchiveBytes).toBeUndefined();
    await reader.cancel();
  } finally {
    vi.useRealTimers();
    await site.close();
  }
});

it('distinguishes a missing archive request from a transfer still open at the deadline', async () => {
  const site = await startBrowserSite();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const missing = expect(site.waitForArchiveInterruption()).rejects.toThrow('request /archive.bin');
    await vi.advanceTimersByTimeAsync(5_000);
    await missing;
    const stalled = expect(site.waitForArchiveInterruption()).rejects.toThrow(/last chunk of \/archive\.bin \(wrote [1-9]\d* bytes\)/);
    await vi.advanceTimersByTimeAsync(4_000);
    const archive = await fetch(`${site.origin}/archive.bin`);
    await vi.advanceTimersByTimeAsync(6_000);
    await stalled;
    expect(site.interruptedArchiveBytes).toBeUndefined();
    await archive.body!.cancel();
    await expect(site.waitForArchiveInterruption()).resolves.toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
    await site.close();
  }
});

it('does not count closing the site as the browser interrupting the archive', async () => {
  const site = await startBrowserSite();
  const pending = expect(site.waitForArchiveInterruption()).rejects.toThrow('Browser site closed');
  try {
    await fetch(`${site.origin}/archive.bin`);
  } finally {
    await Promise.all([pending, site.close()]);
  }
  expect(site.interruptedArchiveBytes).toBeUndefined();
});

it('records saves and uploaded file names only after the browser site receives their POSTs', async () => {
  const site = await startBrowserSite();
  try {
    expect(site.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${site.origin}/save`)).text()).toContain('Save sends the receipt');
    expect(await (await fetch(`${site.origin}/upload`)).text()).toContain('<label>Receipt');
    expect(site.saves).toBe(0);
    expect(site.files).toEqual([]);
    expect((await fetch(`${site.origin}/save`, { method: 'POST' })).status).toBe(204);
    expect((await fetch(`${site.origin}/files`, { method: 'POST', body: JSON.stringify(['receipt.txt']) })).status).toBe(204);
    expect((await fetch(`${site.origin}/files`, { method: 'POST', body: JSON.stringify([42]) })).status).toBe(400);
    expect((await fetch(`${site.origin}/cancel`, { method: 'POST' })).status).toBe(204);
    expect(site.saves).toBe(1);
    expect(site.files).toEqual(['receipt.txt']);
    expect(site.cancels).toBe(1);
    expect((await fetch(`${site.origin}/missing`)).status).toBe(404);
  } finally {
    await site.close();
  }
  await expect(fetch(`${site.origin}/save`)).rejects.toThrow();
});
