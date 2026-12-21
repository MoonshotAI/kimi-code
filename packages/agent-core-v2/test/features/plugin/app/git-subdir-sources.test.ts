import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginManager } from '#/features/plugin/app/manager';

function runGitSync(args: readonly string[], cwd: string): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Acme Bot',
      '-c',
      'user.email=bot@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  ).trim();
}

async function writePluginFiles(
  pluginDir: string,
  options: {
    readonly id: string;
    readonly version: string;
    readonly skillName: string;
    readonly mcpName?: string;
  },
): Promise<void> {
  await rm(path.join(pluginDir, 'skills'), { recursive: true, force: true });
  await mkdir(path.join(pluginDir, 'skills', options.skillName), { recursive: true });
  await writeFile(
    path.join(pluginDir, 'kimi.plugin.json'),
    JSON.stringify({
      name: options.id,
      version: options.version,
      description: `${options.id} plugin`,
      skills: ['./skills'],
      ...(options.mcpName === undefined
        ? {}
        : {
            mcpServers: {
              [options.mcpName]: {
                transport: 'stdio',
                command: 'node',
                args: ['server.js'],
              },
            },
          }),
    }),
    'utf8',
  );
  await writeFile(
    path.join(pluginDir, 'skills', options.skillName, 'SKILL.md'),
    `---\nname: ${options.skillName}\ndescription: Skill for ${options.id}\n---\n\nBody`,
    'utf8',
  );
}

async function startGitHttpServer(projectRoot: string): Promise<{
  readonly server: Server;
  readonly baseUrl: string;
}> {
  const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  const backendBin = path.join(gitExecPath, 'git-http-backend');

  const server = createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const child = spawn(backendBin, [], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decodeURIComponent(parsed.pathname),
        QUERY_STRING: parsed.search.startsWith('?') ? parsed.search.slice(1) : '',
        REQUEST_METHOD: req.method ?? 'GET',
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: req.headers['content-length'] ?? '',
        REMOTE_ADDR: '127.0.0.1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    req.pipe(child.stdin);

    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on('error', (error) => {
      res.writeHead(500);
      res.end(error.message);
    });
    child.on('close', () => {
      const output = Buffer.concat(chunks);
      const crlfSep = output.indexOf('\r\n\r\n');
      const lfSep = output.indexOf('\n\n');
      const useCrlf = crlfSep !== -1 && (lfSep === -1 || crlfSep < lfSep);
      const sepIndex = useCrlf ? crlfSep : lfSep;
      const sepLen = useCrlf ? 4 : 2;
      if (sepIndex === -1) {
        res.writeHead(500);
        res.end('invalid cgi output');
        return;
      }
      const headerText = output.subarray(0, sepIndex).toString('utf8');
      const body = output.subarray(sepIndex + sepLen);
      let statusCode = 200;
      const headers: Record<string, string> = {};
      for (const line of headerText.split(/\r?\n/)) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim();
        const value = line.slice(colon + 1).trim();
        if (key.toLowerCase() === 'status') {
          statusCode = Number.parseInt(value.split(/\s+/)[0] ?? '200', 10) || 200;
        } else {
          headers[key] = value;
        }
      }
      res.writeHead(statusCode, headers);
      res.end(body);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Failed to bind Git HTTP test server');
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

describe('Git repository and subdirectory plugin sources end-to-end', () => {
  const createdDirs: string[] = [];
  const servers: Server[] = [];
  let homeDir: string;

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    createdDirs.push(dir);
    return dir;
  }

  beforeEach(async () => {
    homeDir = await makeTempDir('plugin-git-subdir-home-');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    while (servers.length > 0) {
      const server = servers.pop();
      if (server !== undefined) await closeServer(server);
    }
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function setupMonorepoGitFixture(): Promise<{
    readonly bareRepoDir: string;
    readonly workRepoDir: string;
    readonly httpBaseUrl: string;
    readonly initialMainSha: string;
    readonly slashBranchSha: string;
    readonly tagV1Sha: string;
  }> {
    const gitRoot = await makeTempDir('plugin-git-project-root-');
    const bareRepoDir = path.join(gitRoot, 'acme', 'team', 'plugins.git');
    await mkdir(bareRepoDir, { recursive: true });
    runGitSync(['init', '--bare', '--initial-branch=main'], bareRepoDir);

    const workRepoDir = await makeTempDir('plugin-git-work-');
    runGitSync(['init', '-b', 'main'], workRepoDir);
    runGitSync(['remote', 'add', 'origin', bareRepoDir], workRepoDir);

    await writePluginFiles(path.join(workRepoDir, 'packages', 'acme-board'), {
      id: 'acme-board',
      version: '1.0.0',
      skillName: 'board-skill',
      mcpName: 'board-mcp',
    });
    await writePluginFiles(path.join(workRepoDir, 'packages', 'acme-chart'), {
      id: 'acme-chart',
      version: '1.0.0',
      skillName: 'chart-skill',
    });
    await writeFile(path.join(workRepoDir, 'README.md'), 'Acme plugin monorepo\n', 'utf8');

    runGitSync(['add', '.'], workRepoDir);
    runGitSync(['commit', '-m', 'feat: add initial monorepo plugins'], workRepoDir);
    const initialMainSha = runGitSync(['rev-parse', 'HEAD'], workRepoDir);
    runGitSync(['tag', '-a', 'v1.0.0', '-m', 'Release 1.0.0'], workRepoDir);
    runGitSync(['push', 'origin', 'main', '--tags'], workRepoDir);

    runGitSync(['checkout', '-b', 'feat/board/v2'], workRepoDir);
    await writePluginFiles(path.join(workRepoDir, 'packages', 'acme-board'), {
      id: 'acme-board',
      version: '1.2.0-beta.1',
      skillName: 'board-v2-skill',
      mcpName: 'board-mcp',
    });
    runGitSync(['add', '.'], workRepoDir);
    runGitSync(['commit', '-m', 'feat: slash branch update'], workRepoDir);
    const slashBranchSha = runGitSync(['rev-parse', 'HEAD'], workRepoDir);
    runGitSync(['push', 'origin', 'feat/board/v2'], workRepoDir);
    runGitSync(['checkout', 'main'], workRepoDir);

    const gitHttp = await startGitHttpServer(gitRoot);
    servers.push(gitHttp.server);

    return {
      bareRepoDir,
      workRepoDir,
      httpBaseUrl: gitHttp.baseUrl,
      initialMainSha,
      slashBranchSha,
      tagV1Sha: initialMainSha,
    };
  }

  it('installs, inspects, checks updates, and upgrades GitLab multi-group and fragment subdirectory sources', async () => {
    const repo = await setupMonorepoGitFixture();
    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();

    const gitlabSlashUrl = `${repo.httpBaseUrl}/acme/team/plugins/-/tree/feat/board/v2/packages/acme-board`;
    const preview = await manager.inspect(gitlabSlashUrl, {
      expectedPluginId: 'acme-board',
    });
    expect(preview.skills.map((skill) => skill.name)).toEqual(['board-v2-skill']);
    expect(preview.mcpServers.map((server) => server.name)).toEqual(['board-mcp']);

    const slashInstalled = await manager.install(gitlabSlashUrl);
    expect(slashInstalled).toMatchObject({
      id: 'acme-board',
      source: 'git',
      state: 'ok',
      manifest: { version: '1.2.0-beta.1' },
      git: {
        repoUrl: `${repo.httpBaseUrl}/acme/team/plugins.git`,
        ref: { kind: 'branch', value: 'feat/board/v2' },
        subpath: 'packages/acme-board',
        installedSha: repo.slashBranchSha,
      },
    });
    await expect(stat(path.join(slashInstalled.root, '.git'))).rejects.toThrow();

    const defaultHeadSubdirUrl = `${repo.httpBaseUrl}/acme/team/plugins.git#:packages/acme-board`;
    const mainInstalled = await manager.install(defaultHeadSubdirUrl);
    expect(mainInstalled.manifest?.version).toBe('1.0.0');
    expect(mainInstalled.git).toMatchObject({
      ref: { kind: 'branch', value: 'main' },
      subpath: 'packages/acme-board',
      installedSha: repo.initialMainSha,
    });

    const tagPinnedUrl = `${pathToFileURL(repo.bareRepoDir).href}#v1.0.0:packages/acme-chart`;
    const tagInstalled = await manager.install(tagPinnedUrl);
    expect(tagInstalled).toMatchObject({
      id: 'acme-chart',
      source: 'git',
      git: {
        ref: { kind: 'tag', value: 'v1.0.0' },
        subpath: 'packages/acme-chart',
        installedSha: repo.tagV1Sha,
      },
    });

    await expect(manager.checkUpdates()).resolves.toEqual([
      {
        id: 'acme-board',
        source: 'git',
        current: { kind: 'branch', value: 'main' },
        latest: { kind: 'branch', value: 'main' },
        displayVersion: repo.initialMainSha.slice(0, 12),
        updateAvailable: false,
      },
      {
        id: 'acme-chart',
        source: 'git',
        current: { kind: 'tag', value: 'v1.0.0' },
        latest: { kind: 'tag', value: 'v1.0.0' },
        displayVersion: 'v1.0.0',
        updateAvailable: false,
      },
    ]);

    await writePluginFiles(path.join(repo.workRepoDir, 'packages', 'acme-board'), {
      id: 'acme-board',
      version: '1.1.0',
      skillName: 'board-updated-skill',
      mcpName: 'board-mcp',
    });
    runGitSync(['add', '.'], repo.workRepoDir);
    runGitSync(['commit', '-m', 'feat: release acme-board 1.1.0'], repo.workRepoDir);
    const nextMainSha = runGitSync(['rev-parse', 'HEAD'], repo.workRepoDir);
    runGitSync(['push', 'origin', 'main'], repo.workRepoDir);

    await expect(manager.checkUpdates()).resolves.toEqual([
      {
        id: 'acme-board',
        source: 'git',
        current: { kind: 'branch', value: 'main' },
        latest: { kind: 'branch', value: 'main' },
        displayVersion: nextMainSha.slice(0, 12),
        updateAvailable: true,
      },
      {
        id: 'acme-chart',
        source: 'git',
        current: { kind: 'tag', value: 'v1.0.0' },
        latest: { kind: 'tag', value: 'v1.0.0' },
        displayVersion: 'v1.0.0',
        updateAvailable: false,
      },
    ]);

    const updated = await manager.update('acme-board');
    expect(updated.manifest?.version).toBe('1.1.0');
    expect(updated.git?.installedSha).toBe(nextMainSha);
    expect(updated.skills?.map((skill) => skill.name)).toEqual(['board-updated-skill']);

    const unchangedTag = await manager.update('acme-chart');
    expect(unchangedTag.git?.installedSha).toBe(repo.tagV1Sha);

    const legacyDir = await makeTempDir('plugin-legacy-record-');
    await writePluginFiles(legacyDir, {
      id: 'legacy-local',
      version: '0.9.0',
      skillName: 'legacy-skill',
    });
    const installedPath = path.join(homeDir, 'plugins', 'installed.json');
    const persisted = JSON.parse(await readFile(installedPath, 'utf8')) as {
      version: 1;
      plugins: Array<Record<string, unknown>>;
    };
    persisted.plugins.push({
      id: 'legacy-local',
      root: legacyDir,
      source: 'local-path',
      enabled: true,
      installedAt: '2025-01-01T00:00:00.000Z',
    });
    await writeFile(installedPath, JSON.stringify(persisted, null, 2), 'utf8');

    const reloadedManager = new PluginManager({ kimiHomeDir: homeDir });
    await reloadedManager.load();
    expect(reloadedManager.summaries().map((summary) => [summary.id, summary.source, summary.origin])).toEqual([
      ['acme-board', 'git', 'custom'],
      ['acme-chart', 'git', 'custom'],
      ['legacy-local', 'local-path', 'unknown'],
    ]);
  });

  it('rejects symlinks escaping the checked-out Git repository root and supports ZIP #subdir= archives', async () => {
    const outsideDir = await makeTempDir('plugin-outside-target-');
    await writePluginFiles(outsideDir, {
      id: 'outside-secret',
      version: '1.0.0',
      skillName: 'outside-skill',
    });

    const bareDir = await makeTempDir('plugin-git-symlink-bare-');
    const bareRepo = path.join(bareDir, 'evil.git');
    await mkdir(bareRepo, { recursive: true });
    runGitSync(['init', '--bare', '--initial-branch=main'], bareRepo);

    const workDir = await makeTempDir('plugin-git-symlink-work-');
    runGitSync(['init', '-b', 'main'], workDir);
    runGitSync(['remote', 'add', 'origin', bareRepo], workDir);
    await mkdir(path.join(workDir, 'packages'), { recursive: true });
    await symlink(outsideDir, path.join(workDir, 'packages', 'escape-subdir'));
    await writePluginFiles(path.join(workDir, 'packages', 'nested-link'), {
      id: 'nested-link',
      version: '1.0.0',
      skillName: 'safe-skill',
    });
    await symlink(outsideDir, path.join(workDir, 'packages', 'nested-link', 'escaped-child'));
    runGitSync(['add', '.'], workDir);
    runGitSync(['commit', '-m', 'chore: add escaping symlinks'], workDir);
    runGitSync(['push', 'origin', 'main'], workDir);

    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await expect(
      manager.install(`${bareRepo}#main:packages/escape-subdir`),
    ).rejects.toThrow(/escapes source root/);
    await expect(
      manager.install(`${bareRepo}#main:packages/nested-link`),
    ).rejects.toThrow(/escapes source root/);

    const wrappedMonorepoZip = Buffer.from(
      zipArchive({
        'acme-monorepo-1.0.0/packages/acme-board/kimi.plugin.json': JSON.stringify({
          name: 'acme-board',
          version: '2.0.0',
          skills: ['./skills'],
        }),
        'acme-monorepo-1.0.0/packages/acme-board/skills/board/SKILL.md':
          '---\nname: board\ndescription: Board skill\n---\n\nBody',
        'acme-monorepo-1.0.0/packages/acme-chart/kimi.plugin.json': JSON.stringify({
          name: 'acme-chart',
          version: '2.0.0',
        }),
      }),
    );

    const zipServer = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(wrappedMonorepoZip);
    });
    await new Promise<void>((resolve) => zipServer.listen(0, '127.0.0.1', resolve));
    servers.push(zipServer);
    const zipAddr = zipServer.address();
    if (zipAddr === null || typeof zipAddr === 'string') throw new Error('bad zip server address');

    const zipSubdirUrl = `http://127.0.0.1:${zipAddr.port}/monorepo.zip#subdir=packages/acme-board`;
    const sha256 = createHash('sha256').update(wrappedMonorepoZip).digest('hex');

    const zipPreview = await manager.inspect(zipSubdirUrl, {
      expectedSha256: sha256,
      expectedPluginId: 'acme-board',
    });
    expect(zipPreview.skills.map((skill) => skill.name)).toEqual(['board']);

    const zipInstalled = await manager.install(zipSubdirUrl, {
      expectedSha256: sha256,
      expectedPluginId: 'acme-board',
      origin: 'marketplace',
      catalogId: 'acme-board',
    });
    expect(zipInstalled).toMatchObject({
      id: 'acme-board',
      source: 'zip-url',
      origin: 'marketplace',
      manifest: { version: '2.0.0' },
    });
  });

  it('automatically falls back from HTTPS to non-interactive SSH when self-hosted GitLab rejects HTTPS with 401 or SSO 302 redirect', async () => {
    const repo = await setupMonorepoGitFixture();
    const gitRoot = path.dirname(path.dirname(path.dirname(repo.bareRepoDir)));

    let httpMode: '401' | 'sso-302' = '401';
    const gatedHttpServer = createServer((req, res) => {
      if (httpMode === '401') {
        res.writeHead(401, {
          'www-authenticate': 'Basic realm="Self-Hosted Git"',
          'content-type': 'text/plain; charset=utf-8',
        });
        res.end('HTTP Basic: Access denied');
        return;
      }
      if ((req.url ?? '').startsWith('/users/sign_in')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>Sign in via SSO</body></html>');
        return;
      }
      res.writeHead(302, { location: '/users/sign_in' });
      res.end();
    });
    await new Promise<void>((resolve) => gatedHttpServer.listen(0, '127.0.0.1', resolve));
    servers.push(gatedHttpServer);
    const gatedAddr = gatedHttpServer.address();
    if (gatedAddr === null || typeof gatedAddr === 'string') {
      throw new Error('Failed to bind gated HTTP server');
    }

    const sshDir = await makeTempDir('plugin-fake-ssh-');
    const sshLogPath = path.join(sshDir, 'ssh-calls.log');
    const fakeSshScript = path.join(sshDir, 'fake-ssh.mjs');
    await writeFile(
      fakeSshScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { appendFileSync } from 'node:fs';",
        "import path from 'node:path';",
        'const [rootDir, logPath, ...sshArgs] = process.argv.slice(2);',
        'const remoteCmd = sshArgs.at(-1) ?? "";',
        'const userHost = sshArgs.at(-2) ?? "";',
        'appendFileSync(logPath, `${userHost} :: ${remoteCmd}\\n`, "utf8");',
        'if (process.env.FAKE_SSH_DENY === "1") {',
        '  process.stderr.write(`${userHost}: Permission denied (publickey).\\n`);',
        '  process.exit(255);',
        '}',
        'const match = /[\'"]([^\'"]+)[\'"]/.exec(remoteCmd);',
        'const relRepo = (match ? match[1] : remoteCmd.split(/\\s+/).at(-1) ?? "").replace(/^\\/+/, "");',
        'const repoDir = path.join(rootDir, relRepo);',
        'const child = spawn("git-upload-pack", [repoDir], { stdio: "inherit" });',
        'child.on("exit", (code) => process.exit(code ?? 1));',
      ].join('\n'),
      'utf8',
    );

    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv(
      'GIT_CONFIG_KEY_0',
      `url.http://127.0.0.1:${gatedAddr.port}/.insteadOf`,
    );
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://git.example.com/');
    vi.stubEnv(
      'GIT_SSH_COMMAND',
      `${JSON.stringify(process.execPath)} ${JSON.stringify(fakeSshScript)} ${JSON.stringify(gitRoot)} ${JSON.stringify(sshLogPath)}`,
    );

    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();

    const browserSubdirUrl =
      'https://git.example.com/acme/team/plugins/-/tree/main/packages/acme-board';

    const inspected = await manager.inspect(browserSubdirUrl, {
      expectedPluginId: 'acme-board',
    });
    expect(inspected.skills.map((skill) => skill.name)).toEqual(['board-skill']);

    httpMode = 'sso-302';
    const installed = await manager.install(browserSubdirUrl);
    expect(installed).toMatchObject({
      id: 'acme-board',
      source: 'git',
      originalSource: browserSubdirUrl,
      manifest: { version: '1.0.0' },
      git: {
        repoUrl: 'git@git.example.com:acme/team/plugins.git',
        ref: { kind: 'branch', value: 'main' },
        subpath: 'packages/acme-board',
        installedSha: repo.initialMainSha,
      },
    });

    const sshCalls = await readFile(sshLogPath, 'utf8');
    expect(sshCalls).toContain('git@git.example.com ::');
    expect(sshCalls).toContain('acme/team/plugins.git');

    await writePluginFiles(path.join(repo.workRepoDir, 'packages', 'acme-board'), {
      id: 'acme-board',
      version: '1.4.0',
      skillName: 'board-ssh-upgraded-skill',
      mcpName: 'board-mcp',
    });
    runGitSync(['add', '.'], repo.workRepoDir);
    runGitSync(['commit', '-m', 'feat: release acme-board 1.4.0 over ssh fallback'], repo.workRepoDir);
    const nextSha = runGitSync(['rev-parse', 'HEAD'], repo.workRepoDir);
    runGitSync(['push', 'origin', 'main'], repo.workRepoDir);

    await expect(manager.checkUpdates()).resolves.toEqual([
      {
        id: 'acme-board',
        source: 'git',
        current: { kind: 'branch', value: 'main' },
        latest: { kind: 'branch', value: 'main' },
        displayVersion: nextSha.slice(0, 12),
        updateAvailable: true,
      },
    ]);

    const upgraded = await manager.update('acme-board');
    expect(upgraded.manifest?.version).toBe('1.4.0');
    expect(upgraded.git?.repoUrl).toBe('git@git.example.com:acme/team/plugins.git');
    expect(upgraded.git?.installedSha).toBe(nextSha);
    expect(upgraded.skills?.map((skill) => skill.name)).toEqual(['board-ssh-upgraded-skill']);

    vi.stubEnv('FAKE_SSH_DENY', '1');
    await expect(
      manager.install('https://git.example.com/acme/team/plugins/-/tree/main/packages/acme-chart'),
    ).rejects.toThrow(/SSH fallback to git@git\.example\.com:acme\/team\/plugins\.git also failed/);
  });
});
