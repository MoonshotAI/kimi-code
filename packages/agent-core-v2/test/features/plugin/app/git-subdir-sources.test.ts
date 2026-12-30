import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { startHttpFixture, zipArchive, type HttpEndpoint } from '@moonshot-ai/testkit/fixtures';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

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
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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

async function startGitHttpServer(projectRoot: string): Promise<HttpEndpoint> {
  const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  const backendBin = path.join(gitExecPath, 'git-http-backend');

  return startHttpFixture((req, res) => {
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
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('close', () => {
      const output = Buffer.concat(chunks);
      const crlfSep = output.indexOf('\r\n\r\n');
      const lfSep = output.indexOf('\n\n');
      const useCrlf = crlfSep !== -1 && (lfSep === -1 || crlfSep < lfSep);
      const sepIndex = useCrlf ? crlfSep : lfSep;
      const sepLen = useCrlf ? 4 : 2;
      const headers: Record<string, string> = {};
      let statusCode = 200;
      for (const line of output.subarray(0, sepIndex).toString('utf8').split(/\r?\n/)) {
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
      res.end(output.subarray(sepIndex + sepLen));
    });
  });
}

describe('Git repository and monorepo subdirectory plugin sources', () => {
  const createdDirs: string[] = [];
  const endpoints: HttpEndpoint[] = [];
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
    vi.unstubAllEnvs();
    while (endpoints.length > 0) {
      const endpoint = endpoints.pop();
      if (endpoint !== undefined) await endpoint.close();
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
    endpoints.push(gitHttp);

    return {
      bareRepoDir,
      workRepoDir,
      httpBaseUrl: gitHttp.origin,
      initialMainSha,
      slashBranchSha,
    };
  }

  it('restores a broken GitLab subdirectory from its original branch even at the same version', async () => {
    const repo = await setupMonorepoGitFixture();
    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();
    const source = `${repo.httpBaseUrl}/acme/team/plugins/-/tree/main/packages/acme-board`;
    const { root, id } = await manager.install(source);
    await writeFile(path.join(root, 'kimi.plugin.json'), '{ invalid');
    await manager.reload();
    expect(manager.get(id)?.state).toBe('error');
    const { record } = await manager.reloadInstalled(id, true);
    expect(record).toMatchObject({ id, state: 'ok', originalSource: source, manifest: { version: '1.0.0' } });
    expect(record.skills?.map((skill) => skill.name)).toEqual(['board-skill']);
  });

  it('installs, inspects, checks updates, and upgrades GitLab multi-group and #ref:subpath sources', async () => {
    const repo = await setupMonorepoGitFixture();
    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();

    const gitlabSlashUrl = `${repo.httpBaseUrl}/acme/team/plugins/-/tree/feat/board/v2/packages/acme-board`;
    const preview = await manager.inspect(gitlabSlashUrl, { expectedPluginId: 'acme-board' });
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

    const mainSubdirUrl = `${repo.httpBaseUrl}/acme/team/plugins/-/tree/main/packages/acme-board`;
    const mainPreviewBefore = await manager.inspect(mainSubdirUrl, {
      expectedPluginId: 'acme-board',
    });
    expect(mainPreviewBefore.skills.map((skill) => skill.name)).toEqual(['board-skill']);

    const mainInstalled = await manager.install(mainSubdirUrl);
    expect(mainInstalled.manifest?.version).toBe('1.0.0');
    expect(mainInstalled.git?.installedSha).toBe(repo.initialMainSha);

    const tagInstalled = await manager.install(
      `${repo.httpBaseUrl}/acme/team/plugins.git#v1.0.0:packages/acme-chart`,
    );
    expect(tagInstalled.git).toMatchObject({
      ref: { kind: 'tag', value: 'v1.0.0' },
      subpath: 'packages/acme-chart',
      installedSha: repo.initialMainSha,
    });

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

    const mainPreviewAfter = await manager.inspect(mainSubdirUrl, {
      expectedPluginId: 'acme-board',
    });
    expect(mainPreviewAfter.skills.map((skill) => skill.name)).toEqual(['board-updated-skill']);

    expect(manager.summaries().filter((plugin) => plugin.canCheckUpdates).map((plugin) => plugin.id))
      .toEqual(['acme-board']);
    await expect(manager.checkPluginUpdate('acme-board')).resolves.toEqual({ version: '1.1.0' });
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

    const shortShaUrl = `${repo.httpBaseUrl}/acme/team/plugins/-/tree/${repo.initialMainSha.slice(0, 8)}/packages/acme-board`;
    const shortShaInstalled = await manager.install(shortShaUrl);
    expect(shortShaInstalled.manifest?.version).toBe('1.0.0');
    expect(shortShaInstalled.git?.installedSha).toBe(repo.initialMainSha);
    await expect(manager.checkPluginUpdate('acme-board')).rejects.toMatchObject({ code: 'validation.failed' });
  });

  it('rejects symlinks escaping the copied plugin root even when target stays inside the Git repository checkout', async () => {
    const outsideDir = await makeTempDir('plugin-outside-target-');
    await writePluginFiles(outsideDir, {
      id: 'outside-secret',
      version: '1.0.0',
      skillName: 'outside-skill',
    });

    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.symlinks');
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'true');

    const gitRoot = await makeTempDir('plugin-git-symlink-root-');
    const bareRepo = path.join(gitRoot, 'evil.git');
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
    await writeFile(path.join(workDir, 'repo-root-secret.txt'), 'in-repo-but-outside-plugin\n', 'utf8');
    await writePluginFiles(path.join(workDir, 'packages', 'deep', 'nested', 'in-repo-escape'), {
      id: 'in-repo-escape',
      version: '1.0.0',
      skillName: 'safe-skill',
    });
    await symlink(
      '../../../../repo-root-secret.txt',
      path.join(workDir, 'packages', 'deep', 'nested', 'in-repo-escape', 'leaked.txt'),
    );
    runGitSync(['add', '.'], workDir);
    runGitSync(['commit', '-m', 'chore: add escaping symlinks'], workDir);
    runGitSync(['push', 'origin', 'main'], workDir);

    const gitHttp = await startGitHttpServer(gitRoot);
    endpoints.push(gitHttp);

    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await expect(
      manager.install(`${gitHttp.origin}/evil.git#main:packages/escape-subdir`),
    ).rejects.toThrow(/escapes source root/);
    await expect(
      manager.install(`${gitHttp.origin}/evil.git#main:packages/nested-link`),
    ).rejects.toThrow(/escapes source root/);
    await expect(
      manager.install(`${gitHttp.origin}/evil.git#main:packages/deep/nested/in-repo-escape`),
    ).rejects.toThrow(/escapes source root/);
  });

  it('falls back from HTTPS to non-interactive SSH when self-hosted GitLab rejects HTTPS with 401 or SSO 302', async () => {
    const repo = await setupMonorepoGitFixture();
    const gitRoot = path.dirname(path.dirname(path.dirname(repo.bareRepoDir)));

    let httpMode: '401' | 'sso-302' = '401';
    const gatedHttp = await startHttpFixture((req, res) => {
      if (httpMode === '401') {
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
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
    endpoints.push(gatedHttp);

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
        'const child = spawn("git-upload-pack", [path.join(rootDir, relRepo)], { stdio: "inherit" });',
        'child.on("exit", (code) => process.exit(code ?? 1));',
      ].join('\n'),
      'utf8',
    );

    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${gatedHttp.origin}/.insteadOf`);
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://git.example.com/');
    vi.stubEnv(
      'GIT_SSH_COMMAND',
      `${JSON.stringify(process.execPath)} ${JSON.stringify(fakeSshScript)} ${JSON.stringify(gitRoot)} ${JSON.stringify(sshLogPath)}`,
    );

    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();

    const browserSubdirUrl =
      'https://git.example.com/acme/team/plugins/-/tree/main/packages/acme-board';
    const inspected = await manager.inspect(browserSubdirUrl, { expectedPluginId: 'acme-board' });
    expect(inspected.skills.map((skill) => skill.name)).toEqual(['board-skill']);

    httpMode = 'sso-302';
    const installed = await manager.install(browserSubdirUrl);
    expect(installed.git).toMatchObject({
      repoUrl: 'git@git.example.com:acme/team/plugins.git',
      ref: { kind: 'branch', value: 'main' },
      subpath: 'packages/acme-board',
      installedSha: repo.initialMainSha,
    });
    expect(await readFile(sshLogPath, 'utf8')).toContain('git@git.example.com ::');

    vi.stubEnv('FAKE_SSH_DENY', '1');
    await expect(
      manager.install('https://git.example.com/acme/team/plugins/-/tree/main/packages/acme-chart'),
    ).rejects.toThrow(/SSH fallback to git@git\.example\.com:acme\/team\/plugins\.git also failed/);
  });

  it('handles bare self-hosted GitLab single-plugin URLs, bare monorepo root URLs with subdirectory guidance, #ref:subpath fragments, and HTML .zip responses', async () => {
    const gitRoot = await makeTempDir('plugin-bare-gitlab-root-');

    const singleBareDir = path.join(gitRoot, 'team', 'my-plugin.git');
    await mkdir(singleBareDir, { recursive: true });
    runGitSync(['init', '--bare', '--initial-branch=main'], singleBareDir);
    const singleWorkDir = await makeTempDir('plugin-bare-single-work-');
    runGitSync(['init', '-b', 'main'], singleWorkDir);
    runGitSync(['remote', 'add', 'origin', singleBareDir], singleWorkDir);
    await writePluginFiles(singleWorkDir, {
      id: 'my-plugin',
      version: '1.0.0',
      skillName: 'my-plugin-skill',
    });
    runGitSync(['add', '.'], singleWorkDir);
    runGitSync(['commit', '-m', 'feat: add single plugin repo'], singleWorkDir);
    const singleHeadSha = runGitSync(['rev-parse', 'HEAD'], singleWorkDir);
    runGitSync(['push', 'origin', 'main'], singleWorkDir);

    const monoBareDir = path.join(gitRoot, 'team', 'extensions.git');
    await mkdir(monoBareDir, { recursive: true });
    runGitSync(['init', '--bare', '--initial-branch=main'], monoBareDir);
    const monoWorkDir = await makeTempDir('plugin-bare-mono-work-');
    runGitSync(['init', '-b', 'main'], monoWorkDir);
    runGitSync(['remote', 'add', 'origin', monoBareDir], monoWorkDir);
    await writePluginFiles(path.join(monoWorkDir, 'plugins', 'alpha'), {
      id: 'alpha-plugin',
      version: '1.2.0',
      skillName: 'alpha-skill',
    });
    await writePluginFiles(path.join(monoWorkDir, 'plugins', 'beta'), {
      id: 'beta-plugin',
      version: '1.3.0',
      skillName: 'beta-skill',
    });
    await writeFile(path.join(monoWorkDir, 'README.md'), '# Team Extensions Monorepo\n', 'utf8');
    runGitSync(['add', '.'], monoWorkDir);
    runGitSync(['commit', '-m', 'feat: add monorepo plugins'], monoWorkDir);
    const monoHeadSha = runGitSync(['rev-parse', 'HEAD'], monoWorkDir);
    runGitSync(['push', 'origin', 'main'], monoWorkDir);

    const ssoHtmlServer = await startHttpFixture((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html><head><title>Sign in · GitLab</title></head><body>SSO Login</body></html>');
    });
    endpoints.push(ssoHtmlServer);

    const sshDir = await makeTempDir('plugin-bare-fake-ssh-');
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
        'const match = /[\'"]([^\'"]+)[\'"]/.exec(remoteCmd);',
        'const relRepo = (match ? match[1] : remoteCmd.split(/\\s+/).at(-1) ?? "").replace(/^\\/+/, "");',
        'const child = spawn("git-upload-pack", [path.join(rootDir, relRepo)], { stdio: "inherit" });',
        'child.on("exit", (code) => process.exit(code ?? 1));',
      ].join('\n'),
      'utf8',
    );

    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${ssoHtmlServer.origin}/.insteadOf`);
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://git.example.com/');
    vi.stubEnv(
      'GIT_SSH_COMMAND',
      `${JSON.stringify(process.execPath)} ${JSON.stringify(fakeSshScript)} ${JSON.stringify(gitRoot)} ${JSON.stringify(sshLogPath)}`,
    );

    const manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();

    const singleInstalled = await manager.install('https://git.example.com/team/my-plugin');
    expect(singleInstalled).toMatchObject({
      id: 'my-plugin',
      source: 'git',
      originalSource: 'https://git.example.com/team/my-plugin',
      manifest: { version: '1.0.0' },
      git: {
        repoUrl: 'git@git.example.com:team/my-plugin.git',
        ref: { kind: 'branch', value: 'main' },
        installedSha: singleHeadSha,
      },
    });
    expect(singleInstalled.skills?.map((skill) => skill.name)).toEqual(['my-plugin-skill']);

    let monorepoError = '';
    await manager.install('https://git.example.com/team/extensions').catch((error: unknown) => {
      monorepoError = error instanceof Error ? error.message : String(error);
    });
    expect(monorepoError).toContain('No kimi.plugin.json at repository root');
    expect(monorepoError).toContain('found 2 plugins in subdirectories (plugins/alpha, plugins/beta)');
    expect(monorepoError).toContain(
      'https://git.example.com/team/extensions/-/tree/main/plugins/alpha',
    );
    expect(monorepoError).toContain(
      'git@git.example.com:team/extensions.git#main:plugins/alpha',
    );

    const fragmentInstalled = await manager.install(
      'https://git.example.com/team/extensions#main:plugins/beta',
    );
    expect(fragmentInstalled).toMatchObject({
      id: 'beta-plugin',
      source: 'git',
      manifest: { version: '1.3.0' },
      git: {
        repoUrl: 'git@git.example.com:team/extensions.git',
        ref: { kind: 'branch', value: 'main' },
        subpath: 'plugins/beta',
        installedSha: monoHeadSha,
      },
    });
    expect(fragmentInstalled.skills?.map((skill) => skill.name)).toEqual(['beta-skill']);

    const badZipUrl = `${ssoHtmlServer.origin}/releases/protected-plugin.zip`;
    await expect(manager.install(badZipUrl)).rejects.toThrow(
      /returned an HTML page \(possibly a login page or repository web page\) instead of a \.zip archive/,
    );
  });
});

describe('Git plugin sources a user types by hand', () => {
  let sandbox: string;
  let homeDir: string;
  let boardSha: string;
  let manager: PluginManager;

  beforeAll(async () => {
    sandbox = await mkdtemp(path.join(tmpdir(), 'plugin-git-typed-'));
    const repoDir = path.join(sandbox, 'team', 'plugins');
    await mkdir(repoDir, { recursive: true });
    runGitSync(['init', '-b', 'main'], repoDir);
    runGitSync(['config', 'core.symlinks', 'true'], repoDir);
    for (const id of ['alpha', 'linked']) {
      await writePluginFiles(path.join(repoDir, 'packages', id), { id, version: '1.0.0', skillName: 'shared-skill' });
    }
    await symlink('skills', path.join(repoDir, 'packages', 'linked', 'prompts'));
    runGitSync(['add', '.'], repoDir);
    runGitSync(['commit', '-m', 'feat: add plugins'], repoDir);
    runGitSync(['tag', 'v1.0.0'], repoDir);
    runGitSync(['checkout', '-b', 'dangling'], repoDir);
    await symlink('missing', path.join(repoDir, 'packages', 'alpha', 'prompts'));
    runGitSync(['add', '.'], repoDir);
    runGitSync(['commit', '-m', 'feat: link prompts'], repoDir);
    runGitSync(['checkout', '-b', 'feat/board', 'main'], repoDir);
    await writePluginFiles(path.join(repoDir, 'packages', 'alpha'), {
      id: 'alpha',
      version: '1.1.0-beta.1',
      skillName: 'board-skill',
    });
    runGitSync(['commit', '-a', '-m', 'feat: board'], repoDir);
    boardSha = runGitSync(['rev-parse', 'HEAD'], repoDir);
    runGitSync(['checkout', 'main'], repoDir);
    await mkdir(path.join(sandbox, 'team', 'empty'));
    runGitSync(['init', '-b', 'main'], path.join(sandbox, 'team', 'empty'));
  });

  afterAll(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const team = path.join(sandbox, 'team');
    const rewrites = [
      ['core.symlinks', 'true'],
      [`url.${team}/plugins.insteadOf`, 'http://git.example.com/team/plugins.git'],
      [`url.${team}/plugins.insteadOf`, 'https://github.com/team/plugins.git'],
      [`url.${team}/plugins.insteadOf`, 'git@git.example.com:team/plugins.git'],
      [`url.${team}/empty.insteadOf`, 'http://git.example.com/team/empty.git'],
    ] as const;
    vi.stubEnv('GIT_CONFIG_COUNT', String(rewrites.length));
    for (const [index, [key, value]] of rewrites.entries()) {
      vi.stubEnv(`GIT_CONFIG_KEY_${index}`, key);
      vi.stubEnv(`GIT_CONFIG_VALUE_${index}`, value);
    }
    homeDir = await mkdtemp(path.join(sandbox, 'home-'));
    manager = new PluginManager({ kimiHomeDir: homeDir });
    await manager.load();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    {
      label: 'a branch or tag that does not exist',
      source: 'http://git.example.com/team/plugins.git#release:packages/alpha',
      message: 'Git ref "release" was not found in http://git.example.com/team/plugins.git',
    },
    {
      label: 'a folder that does not exist',
      source: 'http://git.example.com/team/plugins.git#main:packages/missing',
      message: 'Plugin subdirectory "packages/missing" does not exist in source',
    },
    {
      label: 'a file instead of a folder',
      source: 'http://git.example.com/team/plugins.git#main:packages/alpha/kimi.plugin.json',
      message: 'Plugin subdirectory "packages/alpha/kimi.plugin.json" is not a directory',
    },
    {
      label: 'a plugin with a link that leads nowhere',
      source: 'http://git.example.com/team/plugins.git#dangling:packages/alpha',
      message: 'Plugin symlink "prompts" escapes source root',
    },
    {
      label: 'a repository without commits',
      source: 'http://git.example.com/team/empty.git',
      message: 'Could not resolve default HEAD commit from Git repository http://git.example.com/team/empty.git',
    },
    {
      label: 'a GitHub tag that holds several plugins',
      source: 'https://github.com/team/plugins.git#v1.0.0',
      message:
        'Cannot install plugin from https://github.com/team/plugins.git#v1.0.0: No kimi.plugin.json at repository root, but found 2 plugins in subdirectories (packages/alpha, packages/linked). Install a specific plugin subdirectory, e.g. https://github.com/team/plugins/tree/v1.0.0/packages/alpha',
    },
    {
      label: 'an SSH repository that holds several plugins',
      source: 'git@git.example.com:team/plugins.git',
      message:
        'Cannot install plugin from git@git.example.com:team/plugins.git: No kimi.plugin.json at repository root, but found 2 plugins in subdirectories (packages/alpha, packages/linked). Install a specific plugin subdirectory, e.g. git@git.example.com:team/plugins.git#main:packages/alpha',
    },
  ])('explains why $label cannot be installed and keeps nothing of it', async ({ source, message }) => {
    await expect(manager.install(source)).rejects.toThrow(expect.objectContaining({ message }));

    expect(manager.list()).toEqual([]);
    await expect(stat(path.join(homeDir, 'plugins'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('installs the commit named after # and stays on it', async () => {
    const pinned = await manager.install(
      `http://git.example.com/team/plugins.git#${boardSha.slice(0, 10)}:packages/alpha`,
    );

    expect(pinned.manifest?.version).toBe('1.1.0-beta.1');
    expect(pinned.git).toEqual({
      repoUrl: 'http://git.example.com/team/plugins.git',
      ref: { kind: 'sha', value: boardSha },
      subpath: 'packages/alpha',
      installedSha: boardSha,
    });
    await expect(manager.update('alpha')).resolves.toBe(pinned);
  });

  it('keeps the installed plugin when the branch it follows no longer exists', async () => {
    const repoDir = path.join(sandbox, 'team', 'plugins');
    runGitSync(['branch', 'feat/short-lived', 'main'], repoDir);
    await manager.install('http://git.example.com/team/plugins.git#feat/short-lived:packages/alpha');
    runGitSync(['branch', '-D', 'feat/short-lived'], repoDir);

    await expect(manager.update('alpha')).rejects.toThrow(
      'Could not resolve branch "feat/short-lived" in Git repository http://git.example.com/team/plugins.git',
    );
    expect(manager.get('alpha')?.manifest?.version).toBe('1.0.0');
  });

  it('accepts a plugin whose links stay inside its own folder', async () => {
    const linked = await manager.install('http://git.example.com/team/plugins.git#main:packages/linked');

    expect(linked).toMatchObject({ id: 'linked', state: 'ok', diagnostics: [], skillCount: 1 });
  });

  it('downloads the plugin when an address that looks like a repository serves an archive', async () => {
    const zip = zipArchive({ 'kimi.plugin.json': JSON.stringify({ name: 'packaged', version: '1.0.0' }) });
    const download = await startHttpFixture((req, res) => {
      if (req.url === '/downloads/packaged') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        res.end(zip);
      } else if (req.url?.startsWith('/pages/') === true) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!DOCTYPE html>\n<html>\n<body>Plugin page</body>\n</html>\n');
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    onTestFinished(() => download.close());

    const installed = await manager.install(`${download.origin}/downloads/packaged`);
    expect(installed).toMatchObject({
      id: 'packaged',
      source: 'zip-url',
      originalSource: `${download.origin}/downloads/packaged`,
      git: undefined,
    });

    await expect(manager.install(`${download.origin}/pages/packaged`)).rejects.toThrow(
      /returned an HTML page \(possibly a login page or repository web page\) instead of a \.zip archive/,
    );
    await expect(manager.install(`${download.origin}/missing/packaged`)).rejects.toThrow(
      /^Git command failed .*ls-remote.*\/missing\/packaged/,
    );
    expect(manager.list().map((record) => record.id)).toEqual(['packaged']);
  });
});
