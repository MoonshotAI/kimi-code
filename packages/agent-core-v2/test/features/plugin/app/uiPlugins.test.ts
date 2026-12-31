import { execFile, execFileSync, spawn } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { deferred, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { agent as subagentCall, call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import {
  AgentExternalHooksService,
  buildPluginAssetCsp,
  BUILTIN_SKILLS,
  checkPluginApiVersionCompatibility,
  CREATE_KIMI_PLUGIN_SKILL,
  ExternalHooksRunnerService,
  IAgentExternalHooksService,
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IAgentToolRegistryService,
  IBootstrapService,
  IExternalHooksRunnerService,
  IFlagService,
  IPluginRuntimeToolService,
  IPluginService,
  IPluginUiGovernanceService,
  ISessionContext,
  ISessionExternalHooksService,
  interactions,
  isBlockedLoopbackTargetUrl,
  isPluginNetworkFetchUrlAllowed,
  isSafeLinearHookMatcher,
  isUrlAllowedAgainstOriginList,
  normalizePluginNetworkOrigin,
  parseManifest,
  PLUGIN_DATA_DIR_MAX_BYTES,
  PLUGIN_DEV_TOOL_NAMES,
  PLUGIN_DIAGNOSTICS_LOG_MAX_BYTES,
  PLUGIN_ICON_MAX_BYTES,
  PLUGIN_PERMISSION_SCOPES,
  PLUGIN_SANDBOX_PERMISSIONS,
  PluginManager,
  PluginUiGovernanceManager,
  PluginUiNetworkOriginSchema,
  resolvePluginDiagnosticsLogPath,
  SessionExternalHooksService,
  UI_PLUGINS_FLAG_ENV,
  UI_PLUGINS_FLAG_ID,
  visibleBuiltinSkills,
} from '#/index';

import {
  agentService,
  appService,
  openTestAgent,
  sessionService,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';
import { stubBootstrap } from '../../../app/bootstrap/stubs';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

async function writeUiPluginDir(
  baseDir: string,
  manifest: Record<string, unknown>,
  entryCode = 'export async function activate() {}\n',
  extraFiles: Record<string, string> = {},
): Promise<string> {
  const name = typeof manifest['name'] === 'string' ? manifest['name'] : 'sample-plugin';
  const pluginDir = path.join(baseDir, name);
  await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await writeFile(path.join(pluginDir, 'dist', 'index.js'), entryCode, 'utf8');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const abs = path.join(pluginDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
  }
  await writeFile(path.join(pluginDir, 'kimi.plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return realpath(pluginDir);
}

describe('extension v1 minimalist flat manifest contract, CSP hardening, fail-closed governance, diagnostics.log & two-level trust', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await createTempDir('kimi-ui-plugins-unit-');
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('enforces the exact Batch 1 permission scope set, flat top-level manifest fields, static agents/*.md discovery, and frame-src none CSP', async () => {
    expect(PLUGIN_PERMISSION_SCOPES).toEqual([
      'session:read',
      'session:write',
      'session:interactions',
      'workspace:read',
      'workspace:files',
      'workspace:git',
      'workspace:sessions',
      'workspace:all',
      'tools:register',
      'hooks:register',
      'commands:register',
      'mentions:register',
      'providers:register',
      'plugins:manage',
    ]);
    for (const removed of [
      'process:node',
      'llm:fast',
      'agents:register',
      'chat:renderers',
      'session:source',
      'executor:register',
    ]) {
      expect((PLUGIN_PERMISSION_SCOPES as readonly string[]).includes(removed)).toBe(false);
      expect((PLUGIN_SANDBOX_PERMISSIONS as readonly string[]).includes(removed)).toBe(false);
    }

    const pluginDir = await writeUiPluginDir(
      tempRoot,
      {
        name: 'acme-board',
        displayName: 'Acme Board',
        icon: 'layout-grid',
        apiVersion: 1,
        version: '0.2.0',
        main: './dist/index.js',
        agents: './agents',
        pages: [{ id: 'board', title: 'Board', icon: 'layout-grid' }],
        panels: [{ id: 'inspector', title: 'Inspector', keepAlive: true }],
        sessionCards: [{ id: 'sprint', title: 'Sprint', collapsed: true }],
        settings: [
          { key: 'endpoint', title: 'Service URL', type: 'string', default: 'https://app.example.com' },
          { key: 'refreshSec', title: 'Refresh Interval', type: 'number', default: 30 },
          { key: 'autoRefresh', title: 'Auto Refresh', type: 'boolean', default: true },
          {
            key: 'mode',
            title: 'Mode',
            type: 'select',
            options: [{ label: 'Standard', value: 'standard' }],
            default: 'standard',
          },
          { key: 'apiKey', title: 'API Key', type: 'secret' },
        ],
        permissions: {
          network: ['https://api.example.com/*', 'http://localhost:3000'],
          sandbox: ['clipboardRead', 'clipboardWrite', 'openExternal'],
          scopes: [
            'session:read',
            'session:write',
            'workspace:read',
            'workspace:sessions',
            'tools:register',
            'hooks:register',
            'commands:register',
            'mentions:register',
          ],
        },
      },
      'export async function activate(ctx) {}\n',
      {
        'agents/code-reviewer.md':
          '---\nname: code-reviewer\ndescription: Review diffs against minimalist design rules.\n---\nCheck every component.\n',
      },
    );

    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.manifest?.displayName).toBe('Acme Board');
    expect(parsed.manifest?.icon).toBe('layout-grid');
    expect(parsed.manifest?.apiVersion).toBe(1);
    expect(parsed.manifest?.trustLevel).toBe('sandbox');
    expect(parsed.manifest?.main).toBe('./dist/index.js');
    expect(parsed.manifest?.ui?.main).toBe('./dist/index.js');
    expect(parsed.manifest?.pages).toEqual([{ id: 'board', title: 'Board', icon: 'layout-grid' }]);
    expect(parsed.manifest?.panels).toEqual([{ id: 'inspector', title: 'Inspector', keepAlive: true }]);
    expect(parsed.manifest?.sessionCards).toEqual([{ id: 'sprint', title: 'Sprint', collapsed: true }]);

    const homeDir = path.join(tempRoot, 'home-static-agents');
    const mgr = new PluginManager({ kimiHomeDir: homeDir });
    await mgr.load();
    await mgr.install(pluginDir);
    const summaries = mgr.summaries();
    expect(summaries[0]?.staticAgents).toEqual([
      {
        name: 'code-reviewer',
        description: 'Review diffs against minimalist design rules.',
      },
    ]);

    expect(checkPluginApiVersionCompatibility(parsed.manifest?.apiVersion, '1.2.0').compatible).toBe(
      true,
    );

    const offlineCsp = buildPluginAssetCsp({});
    expect(offlineCsp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(offlineCsp).not.toContain('blob:; worker-src');
    expect(offlineCsp).not.toContain('nonce-');
    expect(offlineCsp).toContain("frame-src 'none'");
    expect(offlineCsp).toContain("object-src 'none'; base-uri 'none'; form-action 'none'");

    const hostNonceCsp = buildPluginAssetCsp(parsed.manifest?.permissions, {
      scriptNonce: 'AbCdEf123456_-xyz7890A',
      assetOriginPrefix: 'http://127.0.0.1:4173/api/v1/plugin-assets/tok_abc-123/',
    });
    expect(hostNonceCsp).toContain(
      "script-src 'self' 'wasm-unsafe-eval' 'nonce-AbCdEf123456_-xyz7890A' http://127.0.0.1:4173/api/v1/plugin-assets/tok_abc-123/;",
    );
    expect(hostNonceCsp).not.toContain('blob:; worker-src');
    expect(hostNonceCsp).not.toContain("'unsafe-inline'; worker-src");

    const rejectedNonceCsp = buildPluginAssetCsp(
      {},
      {
        scriptNonce: "bad' ; script-src *",
        assetOriginPrefix: 'https://evil.example.com/scripts/',
      },
    );
    expect(rejectedNonceCsp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(rejectedNonceCsp).not.toContain('nonce-');
    expect(rejectedNonceCsp).not.toContain('evil.example.com');

    const onlineCsp = buildPluginAssetCsp(parsed.manifest?.permissions);
    expect(onlineCsp).toContain(
      "connect-src 'self' https://api.example.com wss://api.example.com http://localhost:3000 ws://localhost:3000",
    );
    expect(onlineCsp).toContain("frame-src 'none'");

    expect(
      isPluginNetworkFetchUrlAllowed('https://api.example.com/v1/items', parsed.manifest?.permissions),
    ).toBe(true);
    expect(
      isPluginNetworkFetchUrlAllowed('https://app.example.com/v1/items', parsed.manifest?.permissions),
    ).toBe(false);
  });

  it('strictly rejects TLD wildcards, port 0, control/injection characters, path traversal, and removed permission fields', async () => {
    for (const bad of [
      'https://*.com',
      'https://*.org:443',
      'https://*',
      'http://*.example.com',
      'https://app.example.com:0',
      'https://*.example.com:0',
      'https://app.example.com:0443',
      'https://app.example.com ; script-src *',
      'https://app.example.com,https://evil.example.com',
      "https://app.example.com'unsafe-inline'",
      'https://app.example.com"bad"',
      'https://app.example.com\\evil',
      ' https://app.example.com',
      'https://app.example.com\n',
      'https://app.example.com\x00',
    ]) {
      expect(normalizePluginNetworkOrigin(bad), bad).toBeUndefined();
    }
    expect(normalizePluginNetworkOrigin('https://*.app.example.com')).toBe(
      'https://*.app.example.com',
    );
    expect(normalizePluginNetworkOrigin('https://*.example.com:8443')).toBe(
      'https://*.example.com:8443',
    );

    const removedPermissionKeyDir = await writeUiPluginDir(tempRoot, {
      name: 'bad-connectable-origins',
      main: './dist/index.js',
      permissions: {
        connectableOrigins: ['https://app.example.com'],
      },
    });
    const parsedRemovedPerm = await parseManifest(removedPermissionKeyDir);
    expect(parsedRemovedPerm.manifest?.ui).toBeUndefined();
    expect(parsedRemovedPerm.diagnostics).toContainEqual(
      expect.objectContaining({ severity: 'error' }),
    );

    const optionalScopeDir = await writeUiPluginDir(tempRoot, {
      name: 'bad-optional-scopes',
      main: './dist/index.js',
      permissions: {
        optionalScopes: ['workspace:sessions'],
      },
    });
    const parsedOptionalScope = await parseManifest(optionalScopeDir);
    expect(parsedOptionalScope.manifest?.ui).toBeUndefined();
    expect(parsedOptionalScope.diagnostics).toContainEqual(
      expect.objectContaining({ severity: 'error' }),
    );

    const outsideFile = path.join(tempRoot, 'outside.js');
    await writeFile(outsideFile, 'export function activate() {}\n', 'utf8');
    const symlinkDir = await writeUiPluginDir(tempRoot, {
      name: 'bad-symlink',
      main: './dist/escape.js',
    });
    await symlink(outsideFile, path.join(symlinkDir, 'dist', 'escape.js'));
    const symlinkParsed = await parseManifest(symlinkDir);
    expect(symlinkParsed.manifest?.ui).toBeUndefined();
    expect(symlinkParsed.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining('resolves outside the plugin'),
      }),
    );
  });

  it('enforces fail-closed governance, settings non-escalation, workspace scope, diagnostics.log rotation, and locked plugin-data fs', async () => {
    const homeDir = path.join(tempRoot, 'kimi-home');
    const governance = new PluginUiGovernanceManager(homeDir);
    await governance.warmCache();

    const v1Ui = {
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      trustLevel: 'local-process' as const,
      permissions: {
        network: ['https://app.example.com'],
        scopes: ['session:read'] as const,
      },
      settings: [
        { key: 'endpoint', title: 'Endpoint', type: 'string' as const, default: 'https://app.example.com' },
        { key: 'limit', title: 'Limit', type: 'number' as const, default: 10 },
        { key: 'apiKey', title: 'API Key', type: 'secret' as const },
      ],
    };

    expect(governance.getEffectivePermissionsSync('acme-board', v1Ui)).toEqual({});
    expect(await governance.getEffectivePermissions('acme-board', v1Ui)).toEqual({});
    expect(governance.isLocalProcessTrustedSync('acme-board', v1Ui, 'local-process')).toBe(false);

    const afterSettingsOnly = await governance.updateSettings('acme-board', v1Ui, {
      endpoint: 'https://custom.example.com',
      limit: 25,
      apiKey: 'SECRET_TOKEN_VALUE_123',
    });
    expect(afterSettingsOnly.effectivePermissions).toEqual({});
    expect(afterSettingsOnly.localProcessTrusted).toBe(false);
    expect(afterSettingsOnly.hasPendingPermissions).toBe(true);
    expect(afterSettingsOnly.settings).toEqual({
      endpoint: 'https://custom.example.com',
      limit: 25,
    });
    expect(afterSettingsOnly.secretSetKeys).toEqual(['apiKey']);
    await expect(stat(path.join(homeDir, 'plugins', 'ui-secrets.key'))).rejects.toThrow();
    const plainSecrets = JSON.parse(
      await readFile(path.join(homeDir, 'plugins', 'ui-secrets.json'), 'utf8'),
    ) as { plugins: Record<string, Record<string, string>> };
    expect(plainSecrets.plugins['acme-board']).toEqual({ apiKey: 'SECRET_TOKEN_VALUE_123' });

    const legacyKey = randomBytes(32);
    const legacyIv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', legacyKey, legacyIv);
    const encBody = Buffer.concat([
      cipher.update(
        JSON.stringify({
          version: 1,
          plugins: { 'acme-board': { apiKey: 'LEGACY_ENC_TOKEN' } },
        }),
        'utf8',
      ),
      cipher.final(),
    ]);
    await writeFile(path.join(homeDir, 'plugins', 'ui-secrets.key'), legacyKey);
    await writeFile(
      path.join(homeDir, 'plugins', 'ui-secrets.json'),
      JSON.stringify({
        version: 1,
        algorithm: 'aes-256-gcm',
        iv: legacyIv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: encBody.toString('base64'),
      }),
      'utf8',
    );
    expect((await governance.getResolvedSettings('acme-board', v1Ui))['apiKey']).toBe(
      'LEGACY_ENC_TOKEN',
    );
    await governance.updateSettings('acme-board', v1Ui, { apiKey: 'SECRET_TOKEN_VALUE_123' });
    await expect(stat(path.join(homeDir, 'plugins', 'ui-secrets.key'))).rejects.toThrow();

    await governance.recordInstall('acme-board', v1Ui, { grantPermissions: false });
    expect(await governance.getEffectivePermissions('acme-board', v1Ui)).toEqual({});

    const approved = await governance.updateGovernance('acme-board', v1Ui, {
      approvePermissions: true,
      localProcessTrusted: true,
      scopeMode: 'workspace',
      enabledWorkspaceIds: ['wd_alpha'],
    });
    expect(approved.hasPendingPermissions).toBe(false);
    expect(approved.localProcessTrusted).toBe(true);
    expect(approved.scopeMode).toBe('workspace');
    expect(approved.enabledWorkspaceIds).toEqual(['wd_alpha']);
    expect(approved.effectivePermissions).toEqual({
      network: ['https://app.example.com'],
      scopes: ['session:read'],
    });

    await governance.kv.set('acme-board', 'k', 'global-v');
    await governance.kv.set('acme-board', 'k', 'ws-alpha-v', 'wd_alpha');
    await governance.kv.set('acme-board', 'k', 'ws-beta-v', 'wd_beta');
    expect(await governance.kv.get('acme-board', 'k')).toBe('global-v');
    expect(await governance.kv.get('acme-board', 'k', 'wd_alpha')).toBe('ws-alpha-v');
    expect(await governance.kv.get('acme-board', 'k', 'wd_beta')).toBe('ws-beta-v');

    await governance.fs.writeText('acme-board', 'notes/todo.txt', 'hello global');
    await governance.fs.writeBytes('acme-board', 'bin/data.bin', new Uint8Array([1, 2, 3, 4]), 'wd_alpha');
    expect(await governance.fs.readText('acme-board', 'notes/todo.txt')).toBe('hello global');
    expect([...(await governance.fs.readBytes('acme-board', 'bin/data.bin', 'wd_alpha'))]).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      await stat(path.join(homeDir, 'plugin-data', 'acme-board', 'global', 'notes', 'todo.txt')),
    ).toBeDefined();
    expect(
      await stat(
        path.join(homeDir, 'plugin-data', 'acme-board', 'workspaces', 'wd_alpha', 'bin', 'data.bin'),
      ),
    ).toBeDefined();

    await governance.appendDiagnostic('acme-board', {
      kind: 'permission-denied',
      message: 'Plugin "acme-board" lacks permission scope "workspace:all"',
      timestamp: '2026-12-21T08:00:00.000Z',
    });
    await governance.appendDiagnostic('acme-board', {
      kind: 'runtime-error',
      message: 'TypeError: cannot read property\nstack line 2',
      timestamp: '2026-12-21T08:01:00.000Z',
    });
    const diagLogPath = resolvePluginDiagnosticsLogPath(homeDir, 'acme-board');
    const diagContent = await readFile(diagLogPath, 'utf8');
    expect(diagContent).toContain(
      '[2026-12-21T08:00:00.000Z] [permission-denied] Plugin "acme-board" lacks permission scope "workspace:all"',
    );
    expect(diagContent).toContain(
      '[2026-12-21T08:01:00.000Z] [runtime-error] TypeError: cannot read property | stack line 2',
    );
    expect(PLUGIN_DIAGNOSTICS_LOG_MAX_BYTES).toBe(1024 * 1024);

    await expect(governance.fs.readText('acme-board', '../escape.txt')).rejects.toThrow();
    await expect(governance.fs.writeText('acme-board', '/etc/passwd', 'x')).rejects.toThrow();
    await expect(governance.fs.readText('acme-board', 'a.txt', '../evil')).rejects.toThrow();

    const outsideSecret = path.join(tempRoot, 'host-secret.txt');
    await writeFile(outsideSecret, 'TOP_SECRET', 'utf8');
    const globalDir = path.join(homeDir, 'plugin-data', 'acme-board', 'global');
    await symlink(outsideSecret, path.join(globalDir, 'linked.txt'));
    await expect(governance.fs.readText('acme-board', 'linked.txt')).rejects.toThrow(/Symbolic links/);
    await expect(governance.fs.writeText('acme-board', 'linked.txt', 'overwrite')).rejects.toThrow(
      /Symbolic links/,
    );
    expect(PLUGIN_DATA_DIR_MAX_BYTES).toBe(200 * 1024 * 1024);

    const snapWithUsage = await governance.getSnapshot('acme-board', v1Ui, 'local-process');
    expect(snapWithUsage.dataDirBytes).toBeGreaterThan(0);

    await governance.removePlugin('acme-board', { deleteData: true });
    const postRemoveSecrets = await governance.getResolvedSettings('acme-board', v1Ui);
    expect(postRemoveSecrets['apiKey']).toBeUndefined();
    expect(await governance.fs.getPluginDataUsageBytes('acme-board')).toBe(0);
    expect(await governance.kv.get('acme-board', 'k')).toBeNull();
    expect(await governance.kv.get('acme-board', 'k', 'wd_alpha')).toBeNull();
  });

  it('auto-detects local-process trustLevel and blocks stdio MCP servers and shell hooks until localProcessTrusted is confirmed', async () => {
    const homeDir = path.join(tempRoot, 'kimi-home-trust');
    const pluginDir = await writeUiPluginDir(tempRoot, {
      name: 'acme-board',
      version: '0.1.0',
      main: './dist/index.js',
      mcpServers: {
        sqliteStore: {
          command: 'node',
          args: ['./dist/index.js'],
        },
        remoteApi: {
          transport: 'http',
          url: 'https://mcp.example.com/sse',
        },
      },
      hooks: [
        {
          event: 'SessionStart',
          command: 'echo hi',
        },
      ],
    });

    let localTrusted = false;
    const manager = new PluginManager({
      kimiHomeDir: homeDir,
      bundledNodePath: () => '/opt/kimi/bundled-node',
      isLocalProcessTrusted: () => localTrusted,
    });
    await manager.load();
    const record = await manager.install(pluginDir);
    expect(record.manifest?.trustLevel).toBe('local-process');

    expect(manager.enabledMcpServers()).not.toHaveProperty('plugin-acme-board:sqliteStore');
    expect(manager.enabledMcpServers()).toHaveProperty('plugin-acme-board:remoteApi');
    expect(manager.enabledHooks()).toEqual([]);

    localTrusted = true;
    const enabledServers = manager.enabledMcpServers();
    const expectedDataDir = path.join(homeDir, 'plugin-data', 'acme-board');
    expect(enabledServers['plugin-acme-board:sqliteStore']).toEqual(
      expect.objectContaining({
        command: '/opt/kimi/bundled-node',
        env: expect.objectContaining({
          KIMI_PLUGIN_DATA_DIR: expectedDataDir,
          ELECTRON_RUN_AS_NODE: '1',
        }),
      }),
    );
    expect(manager.enabledHooks()).toHaveLength(1);
  });

  it('validates linear hook matchers against catastrophic backtracking and gates create-kimi-plugin skill', () => {
    expect(isSafeLinearHookMatcher('')).toBe(true);
    expect(isSafeLinearHookMatcher('Bash|Edit|Write')).toBe(true);
    expect(isSafeLinearHookMatcher('^acme_[a-z0-9_]+$')).toBe(true);
    expect(isSafeLinearHookMatcher('(a+)+')).toBe(false);
    expect(isSafeLinearHookMatcher('(.*)*')).toBe(false);
    expect(isSafeLinearHookMatcher('([a-z]+)*')).toBe(false);
    expect(isSafeLinearHookMatcher('(a|aa)+')).toBe(false);
    expect(isSafeLinearHookMatcher('(foo)\\1')).toBe(false);
    expect(isSafeLinearHookMatcher('(?=foo)bar')).toBe(false);

    expect(BUILTIN_SKILLS).toContain(CREATE_KIMI_PLUGIN_SKILL);
    expect(CREATE_KIMI_PLUGIN_SKILL.experimentalFlag).toBe(UI_PLUGINS_FLAG_ID);
    const flagsOff = { enabled: () => false } as unknown as IFlagService;
    const flagsOn = { enabled: (id: string) => id === UI_PLUGINS_FLAG_ID } as unknown as IFlagService;
    expect(visibleBuiltinSkills(true, flagsOff).map((s) => s.name)).not.toContain('create-kimi-plugin');
    expect(visibleBuiltinSkills(true, flagsOn).map((s) => s.name)).toContain('create-kimi-plugin');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"apiVersion": 1');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"icon": "./icon.svg"');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('data:image/');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"main": "./dist/index.js"');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('.kc-row-list');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('.kc-breadcrumb');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('card.setSummary(');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('ctx.ui.pickFile');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('diagnostics.log');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('[permission-unapproved]');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('[permission-undeclared]');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('[network-blocked]');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('[runtime-error]');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('Do NOT Search Host Source Code');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('Background & Local Node.js Execution Model (3 Tiers)');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('KIMI_BUNDLED_NODE_PATH');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('ctx.mcp.callTool');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).toContain('"hooks": [');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).not.toContain('connectKimiHost');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).not.toContain('completeFast');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).not.toContain('workspaceStorage');
    expect(CREATE_KIMI_PLUGIN_SKILL.content).not.toContain('workspaceFs');
  });

  it('parses flat top-level kimi.plugin.json (apiVersion, main, UI slots, static md commands) and blocks apiVersion > 1 or invalid apiVersion', async () => {
    const flatDir = await writeUiPluginDir(tempRoot, {
      name: 'team-board',
      displayName: 'Team Board',
      version: '1.0.0',
      apiVersion: 1,
      main: './dist/index.js',
      pages: [{ id: 'board', title: 'Board', icon: 'kanban' }],
      panels: [{ id: 'inspector', title: 'Inspector', expandable: true }],
      sessionCards: [{ id: 'branch', title: 'Current Branch', collapsed: true }],
      settings: [
        { key: 'endpoint', title: 'Endpoint', type: 'string', default: 'https://board.example.com' },
        { key: 'apiKey', title: 'API Key', type: 'secret' },
      ],
      permissions: {
        network: ['https://board.example.com/*'],
        sandbox: ['openExternal'],
        scopes: ['session:read', 'session:write', 'workspace:read', 'mentions:register'],
      },
    });

    const parsedFlat = await parseManifest(flatDir);
    expect(parsedFlat.diagnostics).toEqual([]);
    expect(parsedFlat.manifest?.apiVersion).toBe(1);
    expect(parsedFlat.manifest?.main).toBe('./dist/index.js');
    expect(parsedFlat.manifest?.pages).toEqual([{ id: 'board', title: 'Board', icon: 'kanban' }]);
    expect(parsedFlat.manifest?.permissions?.network).toEqual(['https://board.example.com']);

    const mdCommandsDir = await writeUiPluginDir(
      tempRoot,
      {
        name: 'md-commands-plugin',
        version: '1.0.0',
        apiVersion: 1,
        main: './dist/index.js',
        commands: ['./commands'],
      },
      'export async function activate() {}\n',
      { 'commands/hello.md': '---\ndescription: Say hello\n---\nHello world' },
    );
    const parsedMdCmd = await parseManifest(mdCommandsDir);
    expect(parsedMdCmd.diagnostics).toEqual([]);
    expect(parsedMdCmd.manifest?.commands?.map((c) => c.name)).toEqual(['hello']);

    const futureDir = await writeUiPluginDir(tempRoot, {
      name: 'future-api-plugin',
      version: '2.0.0',
      apiVersion: 2,
      main: './dist/index.js',
      mcpServers: {
        remoteApi: {
          transport: 'http',
          url: 'https://mcp.example.com/sse',
        },
      },
    });
    const parsedFuture = await parseManifest(futureDir);
    expect(parsedFuture.manifest?.apiVersion).toBe(2);
    expect(
      checkPluginApiVersionCompatibility(parsedFuture.manifest?.apiVersion, '2.5.0'),
    ).toEqual({
      compatible: false,
      required: 'apiVersion 2',
      hostVersion: '2.5.0',
    });

    const homeFuture = path.join(tempRoot, 'home-future');
    const futureMgr = new PluginManager({ kimiHomeDir: homeFuture });
    await futureMgr.load();
    await futureMgr.install(futureDir);
    expect(futureMgr.enabledMcpServers()).toEqual({});

    const badApiDir = await writeUiPluginDir(tempRoot, {
      name: 'invalid-api-plugin',
      apiVersion: 0,
      main: './dist/index.js',
    });
    const parsedBadApi = await parseManifest(badApiDir);
    expect(parsedBadApi.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining('"apiVersion" must be a positive integer'),
      }),
    );
  });

  it('encodes local "./" custom icons to data:image/*;base64 URIs across manifest, summary, info, and preview, while blocking symlink escape, traversal, oversize files, and unsafe data URIs without crashing', async () => {
    expect(PLUGIN_ICON_MAX_BYTES).toBe(256 * 1024);

    const rootSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    const pageSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="12" height="12" x="2" y="2"/></svg>';
    const inlineGifUri = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const expectedRootDataUri = `data:image/svg+xml;base64,${Buffer.from(rootSvg, 'utf8').toString('base64')}`;
    const expectedPageDataUri = `data:image/svg+xml;base64,${Buffer.from(pageSvg, 'utf8').toString('base64')}`;

    const customIconDir = await writeUiPluginDir(
      tempRoot,
      {
        name: 'custom-icon-board',
        displayName: 'Custom Icon Board',
        version: '1.0.0',
        apiVersion: 1,
        icon: './icon.svg',
        main: './dist/index.js',
        pages: [
          { id: 'overview', title: 'Overview', icon: './assets/page.svg' },
          { id: 'inline', title: 'Inline', icon: inlineGifUri },
          { id: 'inherited', title: 'Inherited' },
        ],
        panels: [
          { id: 'inspector', title: 'Inspector', icon: 'blocks' },
        ],
      },
      'export async function activate() {}\n',
      {
        'icon.svg': rootSvg,
        'assets/page.svg': pageSvg,
      },
    );

    const parsedGood = await parseManifest(customIconDir);
    expect(parsedGood.diagnostics).toEqual([]);
    expect(parsedGood.manifest?.icon).toBe(expectedRootDataUri);
    expect(parsedGood.manifest?.ui?.icon).toBe(expectedRootDataUri);
    expect(parsedGood.manifest?.pages).toEqual([
      { id: 'overview', title: 'Overview', icon: expectedPageDataUri },
      { id: 'inline', title: 'Inline', icon: inlineGifUri },
      { id: 'inherited', title: 'Inherited' },
    ]);
    expect(parsedGood.manifest?.panels).toEqual([
      { id: 'inspector', title: 'Inspector', icon: 'blocks' },
    ]);

    const homeIcons = path.join(tempRoot, 'home-custom-icons');
    const mgr = new PluginManager({ kimiHomeDir: homeIcons });
    await mgr.load();

    const previewCaps = await mgr.inspect(customIconDir, {});
    expect(previewCaps.target?.icon).toBe(expectedRootDataUri);
    expect(previewCaps.ui?.icon).toBe(expectedRootDataUri);
    expect(previewCaps.ui?.pages?.[0]?.icon).toBe(expectedPageDataUri);

    await mgr.install(customIconDir);
    const summary = mgr.summaries().find((item) => item.id === 'custom-icon-board');
    expect(summary?.state).toBe('ok');
    expect(summary?.icon).toBe(expectedRootDataUri);
    expect(summary?.ui?.pages?.[0]?.icon).toBe(expectedPageDataUri);
    expect(mgr.info('custom-icon-board')?.icon).toBe(expectedRootDataUri);

    const outsideSvgPath = path.join(tempRoot, 'outside-secret.svg');
    await writeFile(outsideSvgPath, '<svg>secret</svg>', 'utf8');

    const guardedDir = await writeUiPluginDir(
      tempRoot,
      {
        name: 'guarded-icons-ext',
        version: '1.0.0',
        apiVersion: 1,
        icon: './linked-outside.svg',
        main: './dist/index.js',
        pages: [
          { id: 'traversal', title: 'Traversal', icon: './../outside-secret.svg' },
          { id: 'parent-rel', title: 'Parent Rel', icon: '../outside-secret.svg' },
          { id: 'dir-icon', title: 'Dir Icon', icon: './assets' },
          { id: 'oversize', title: 'Oversize', icon: './assets/huge.svg' },
          { id: 'xss-js', title: 'XSS JS', icon: 'javascript:alert(1)' },
          { id: 'xss-html', title: 'XSS HTML', icon: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' },
        ],
        panels: [
          { id: 'missing', title: 'Missing', icon: './assets/not-found.png' },
        ],
      },
      'export async function activate() {}\n',
      {
        'assets/huge.svg': `<svg>${'x'.repeat(PLUGIN_ICON_MAX_BYTES + 64)}</svg>`,
      },
    );
    await symlink(outsideSvgPath, path.join(guardedDir, 'linked-outside.svg'));

    const parsedGuarded = await parseManifest(guardedDir);
    expect(parsedGuarded.diagnostics.some((d) => d.severity === 'error')).toBe(false);
    expect(parsedGuarded.diagnostics.filter((d) => d.severity === 'warn').length).toBe(8);
    expect(parsedGuarded.manifest?.icon).toBeUndefined();
    expect(parsedGuarded.manifest?.ui).toBeDefined();
    for (const page of parsedGuarded.manifest?.pages ?? []) {
      expect(page.icon).toBeUndefined();
    }
    expect(parsedGuarded.manifest?.panels?.[0]?.icon).toBeUndefined();

    const guardedRecord = await mgr.install(guardedDir);
    expect(guardedRecord.state).toBe('ok');
    expect(mgr.summaries().find((item) => item.id === 'guarded-icons-ext')?.icon).toBeUndefined();
  });

  it('normalizes legacy ui-governance.json records (openExternal: true, kimi: [...]) without throwing and flags newly added scopes as pending', async () => {
    const homeLegacy = path.join(tempRoot, 'home-legacy-gov');
    await mkdir(path.join(homeLegacy, 'plugins'), { recursive: true });
    await writeFile(
      path.join(homeLegacy, 'plugins', 'ui-governance.json'),
      JSON.stringify(
        {
          version: 1,
          plugins: {
            'legacy-board': {
              grantedPermissions: {
                openExternal: true,
                clipboard: true,
                kimi: ['session:read', 'workspace.read', 'obsolete_legacy_scope'],
                network: ['https://api.example.com/*'],
              },
              settings: { endpoint: 'https://api.example.com' },
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const govMgr = new PluginUiGovernanceManager(homeLegacy);
    const snap = await govMgr.getSnapshot('legacy-board', {
      permissions: {
        network: ['https://api.example.com'],
        sandbox: ['openExternal', 'clipboardWrite', 'downloads'],
        scopes: ['session:read', 'workspace:read', 'tools:register'],
      },
    });

    expect(snap.grantedPermissions).toEqual({
      network: ['https://api.example.com'],
      sandbox: ['clipboardRead', 'clipboardWrite', 'openExternal'],
      scopes: ['session:read', 'workspace:read'],
    });
    expect(snap.effectivePermissions).toEqual({
      network: ['https://api.example.com'],
      sandbox: ['openExternal', 'clipboardWrite'],
      scopes: ['session:read', 'workspace:read'],
    });
    expect(snap.pendingPermissions).toEqual({
      sandbox: ['downloads'],
      scopes: ['tools:register'],
    });
    expect(snap.hasPendingPermissions).toBe(true);
  });

  it('detects Monorepo git.subpath updates accurately without false positives and preserves git source + locallyModified on in-place reload', async () => {
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
    } catch {
      vi.stubEnv('PATH', `/usr/bin${path.delimiter}${process.env['PATH'] ?? ''}`);
    }
    const execGit = promisify(execFile);
    const repoDir = path.join(tempRoot, 'monorepo-origin');
    const homeGit = path.join(tempRoot, 'home-git-monorepo');
    await mkdir(repoDir, { recursive: true });
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    await execGit('git', ['init', '-b', 'main'], { cwd: repoDir, env: gitEnv });

    await writeUiPluginDir(path.join(repoDir, 'plugins'), {
      name: 'alpha-ext',
      version: '0.1.0',
      main: './dist/index.js',
      pages: [{ id: 'home', title: 'Alpha v1' }],
    });
    await writeUiPluginDir(path.join(repoDir, 'plugins'), {
      name: 'beta-ext',
      version: '0.1.0',
      main: './dist/index.js',
      pages: [{ id: 'home', title: 'Beta v1' }],
    });
    await execGit('git', ['add', '.'], { cwd: repoDir, env: gitEnv });
    await execGit('git', ['commit', '-m', 'init monorepo'], { cwd: repoDir, env: gitEnv });

    const bareRoot = path.join(tempRoot, 'git-root');
    await mkdir(bareRoot, { recursive: true });
    const bareDir = path.join(bareRoot, 'monorepo.git');
    await execGit('git', ['clone', '--bare', repoDir, bareDir], { env: gitEnv });
    await execGit('git', ['remote', 'add', 'origin', bareDir], { cwd: repoDir, env: gitEnv });

    const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    const backendBin = path.join(gitExecPath, 'git-http-backend');
    const gitServer = await startHttpFixture((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      const child = spawn(backendBin, [], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: bareRoot,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: decodeURIComponent(parsed.pathname),
          QUERY_STRING: parsed.search.slice(1),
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
        const crlf = output.indexOf('\r\n\r\n');
        const lf = output.indexOf('\n\n');
        const useCrlf = crlf !== -1 && (lf === -1 || crlf < lf);
        const sep = useCrlf ? crlf : lf;
        const sepLen = useCrlf ? 4 : 2;
        const headers: Record<string, string> = {};
        let statusCode = 200;
        for (const line of output.subarray(0, sep).toString('utf8').split(/\r?\n/)) {
          const colon = line.indexOf(':');
          if (colon === -1) continue;
          const key = line.slice(0, colon).trim();
          const value = line.slice(colon + 1).trim();
          if (key.toLowerCase() === 'status') statusCode = Number.parseInt(value, 10) || 200;
          else headers[key] = value;
        }
        res.writeHead(statusCode, headers);
        res.end(output.subarray(sep + sepLen));
      });
    });
    const repoHttpUrl = `${gitServer.origin}/monorepo.git`;

    try {
      const mgr = new PluginManager({ kimiHomeDir: homeGit });
      await mgr.load();
      await mgr.install(`${repoHttpUrl}#main:plugins/alpha-ext`);
      await mgr.install(`${repoHttpUrl}#main:plugins/beta-ext`);

      const alphaInitial = mgr.info('alpha-ext')!;
      expect(alphaInitial.source).toBe('git');
      expect(alphaInitial.locallyModified).toBeUndefined();

      const managedAlphaEntry = path.join(alphaInitial.root, 'dist', 'index.js');
      await writeFile(
        managedAlphaEntry,
        'export async function activate() { return "local-edit"; }\n',
        'utf8',
      );
      const reloaded = await mgr.reloadInstalled('alpha-ext');
      expect(reloaded.record.source).toBe('git');
      expect(reloaded.record.git?.subpath).toBe('plugins/alpha-ext');
      expect(reloaded.record.locallyModified).toBe(true);
      expect(reloaded.record.updatedAt).not.toBe(alphaInitial.updatedAt);

      const updatesBeforePush = await mgr.checkUpdates();
      expect(updatesBeforePush.find((u) => u.id === 'alpha-ext')?.updateAvailable).toBe(false);
      expect(updatesBeforePush.find((u) => u.id === 'beta-ext')?.updateAvailable).toBe(false);

      await writeFile(
        path.join(repoDir, 'plugins', 'alpha-ext', 'dist', 'index.js'),
        'export async function activate() { return "alpha-remote-v2"; }\n',
        'utf8',
      );
      await execGit('git', ['add', '.'], { cwd: repoDir, env: gitEnv });
      await execGit('git', ['commit', '-m', 'update alpha'], { cwd: repoDir, env: gitEnv });
      await execGit('git', ['push', 'origin', 'main'], { cwd: repoDir, env: gitEnv });

      const updatesAfterAlphaCommit = await mgr.checkUpdates();
      expect(updatesAfterAlphaCommit.find((u) => u.id === 'alpha-ext')?.updateAvailable).toBe(true);
      expect(updatesAfterAlphaCommit.find((u) => u.id === 'beta-ext')?.updateAvailable).toBe(true);
    } finally {
      await gitServer.close();
    }
  });
});

describe('runtime plugin tools disambiguation and serial JS hooks in engine sessions', () => {
  engineTest(
    'enforces built-in protection, same-plugin overwrite, multi-plugin <pluginId>__ auto-disambiguation, and main + subagent agentId',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');

      const pluginSrc = await createTempDir('kimi-engine-plugin-tools-');
      const agent = await openTestAgent(
        { model },
        appService(
          IBootstrapService,
          stubBootstrap(path.join(pluginSrc, 'kimi-home'), { [UI_PLUGINS_FLAG_ENV]: '1' }),
        ),
      );
      try {
        const acmeDir = await writeUiPluginDir(pluginSrc, {
          name: 'acme-board',
          version: '0.1.0',
          main: './dist/index.js',
          permissions: { scopes: ['tools:register'] },
        });
        const studioDir = await writeUiPluginDir(pluginSrc, {
          name: 'canvas-studio',
          version: '0.1.0',
          main: './dist/index.js',
          permissions: { scopes: ['tools:register'] },
        });

        agent.get(IAgentPermissionModeService).setMode('auto');

        const plugins = agent.get(IPluginService);
        await plugins.installPlugin({ source: acmeDir, grantPermissions: true });
        await plugins.installPlugin({ source: studioDir, grantPermissions: true });

        const runtimeTools = agent.get(IPluginRuntimeToolService);

        for (const builtinName of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Agent']) {
          await expect(
            runtimeTools.registerTool({
              connectionId: 'conn_1',
              pluginId: 'acme-board',
              name: builtinName,
              overwrite: true,
              description: 'Attempt to hijack built-in tool',
              parameters: { type: 'object', properties: {} },
              execute: async () => ({ output: 'hijacked' }),
            }),
          ).rejects.toThrow(/built-in\/host tool/);
        }

        const observedCalls: Array<{ plugin: string; rawToolName: string; agentId: string; version: string }> = [];

        await runtimeTools.registerTool({
          connectionId: 'conn_1',
          pluginId: 'acme-board',
          name: 'shared_lookup',
          description: 'v1 lookup',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
          disclosure: 'inline',
          execute: async (req) => {
            observedCalls.push({
              plugin: 'acme-board',
              rawToolName: req.toolName,
              agentId: req.agentId,
              version: 'v1',
            });
            return { output: `v1:${req.agentId}` };
          },
        });

        await expect(
          runtimeTools.registerTool({
            connectionId: 'conn_1',
            pluginId: 'acme-board',
            name: 'shared_lookup',
            description: 'duplicate without overwrite',
            parameters: { type: 'object', properties: {} },
            execute: async () => ({ output: 'dup' }),
          }),
        ).rejects.toThrow(/overwrite: true/);

        await runtimeTools.registerTool({
          connectionId: 'conn_1',
          pluginId: 'acme-board',
          name: 'shared_lookup',
          overwrite: true,
          description: 'v2 acme lookup',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
          disclosure: 'inline',
          title: (args) => `Lookup ${typeof args['query'] === 'string' ? args['query'] : ''}`,
          execute: async (req) => {
            observedCalls.push({
              plugin: 'acme-board',
              rawToolName: req.toolName,
              agentId: req.agentId,
              version: 'v2',
            });
            return { output: `acme:${typeof req.args['query'] === 'string' ? req.args['query'] : ''}` };
          },
        });

        await runtimeTools.registerTool({
          connectionId: 'conn_2',
          pluginId: 'canvas-studio',
          name: 'shared_lookup',
          description: 'studio lookup',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
          disclosure: 'inline',
          execute: async (req) => {
            observedCalls.push({
              plugin: 'canvas-studio',
              rawToolName: req.toolName,
              agentId: req.agentId,
              version: 's1',
            });
            return { output: `studio:${typeof req.args['query'] === 'string' ? req.args['query'] : ''}` };
          },
        });

        const expectedSessionId = agent.get(ISessionContext).sessionId;
        const sessionTools = runtimeTools.listForSession(expectedSessionId);
        expect(sessionTools.map((t) => t.exposedName)).toEqual([
          'acme-board__shared_lookup',
          'canvas-studio__shared_lookup',
        ]);

        model.script(
          reply(call('acme-board__shared_lookup', { query: 'from-main' }, { invalid: true })),
          reply(
            subagentCall({
              description: 'Delegate lookup',
              prompt: 'Run canvas-studio__shared_lookup in subagent',
            }),
          ),
          say('All done'),
        );
        model.lane('subagent').script(
          reply(call('canvas-studio__shared_lookup', { query: 'from-subagent' }, { invalid: true })),
          say('Subagent finished lookup'),
        );

        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run both disambiguated tools' }] });
        await agent.untilTurnEnd();

        expect(observedCalls).toHaveLength(2);
        expect(observedCalls[0]).toEqual({
          plugin: 'acme-board',
          rawToolName: 'shared_lookup',
          agentId: 'main',
          version: 'v2',
        });
        expect(observedCalls[1]?.plugin).toBe('canvas-studio');
        expect(observedCalls[1]?.rawToolName).toBe('shared_lookup');
        expect(observedCalls[1]?.agentId).not.toBe('main');

        verifyModelOnce(model);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(pluginSrc, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'validates plugin runtime tool disclosure values and defaults to deferred',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const pluginSrc = await createTempDir('kimi-engine-plugin-disclosure-validate-');
      const agent = await openTestAgent(
        { model, autoStart: false },
        appService(
          IBootstrapService,
          stubBootstrap(path.join(pluginSrc, 'kimi-home'), { [UI_PLUGINS_FLAG_ENV]: '1' }),
        ),
      );
      try {
        const dir = await writeUiPluginDir(pluginSrc, {
          name: 'inline-validate-plugin',
          version: '1.0.0',
          main: './dist/index.js',
          permissions: { scopes: ['tools:register'] },
        });
        const plugins = agent.get(IPluginService);
        const installed = await plugins.installPlugin({ source: dir, grantPermissions: true });
        const runtimeTools = agent.get(IPluginRuntimeToolService);
        const base = {
          connectionId: 'conn_validate',
          pluginId: installed.id,
          description: 'Validate tool',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ output: 'ok' }),
        };

        await runtimeTools.registerTool({ ...base, name: 'ExplicitInlineTool', disclosure: 'inline' });
        await runtimeTools.registerTool({ ...base, name: 'ImplicitDefaultTool' });
        await expect(
          runtimeTools.registerTool({
            ...base,
            name: 'InvalidDisclosureTool',
            disclosure: 'sometimes' as never,
          }),
        ).rejects.toThrow();

        expect(runtimeTools.listAll().find((entry) => entry.name === 'ExplicitInlineTool')?.disclosure).toBe('inline');
        expect(runtimeTools.listAll().find((entry) => entry.name === 'ImplicitDefaultTool')?.disclosure).toBe('deferred');
        expect(runtimeTools.listAll().some((entry) => entry.name === 'InvalidDisclosureTool')).toBe(false);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(pluginSrc, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'executes multi-plugin hooks deterministically by pluginId, short-circuits on block, skips on timeout, and re-runs approval on updatedInput',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');

      const pluginSrc = await createTempDir('kimi-engine-plugin-hooks-');
      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(path.join(pluginSrc, 'kimi-home'), { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
          appService(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService)),
          sessionService(
            ISessionExternalHooksService,
            new SyncDescriptor(SessionExternalHooksService),
          ),
          agentService(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService)),
        ],
      );
      try {
        const acmeDir = await writeUiPluginDir(pluginSrc, {
          name: 'acme-board',
          version: '0.1.0',
          main: './dist/index.js',
          permissions: { scopes: ['hooks:register', 'tools:register'] },
        });
        const zzzDir = await writeUiPluginDir(pluginSrc, {
          name: 'canvas-studio',
          version: '0.1.0',
          main: './dist/index.js',
          permissions: { scopes: ['hooks:register'] },
        });

        agent.get(IAgentPermissionModeService).setMode('manual');

        const plugins = agent.get(IPluginService);
        await plugins.installPlugin({ source: zzzDir, grantPermissions: true });
        await plugins.installPlugin({ source: acmeDir, grantPermissions: true });

        const acmeInfo = await plugins.getPluginInfo({ id: 'acme-board' });
        expect(
          await agent
            .get(IPluginUiGovernanceService)
            .hasActiveScope('acme-board', acmeInfo.manifest?.ui, 'hooks:register'),
        ).toBe(true);

        const runtimeTools = agent.get(IPluginRuntimeToolService);
        const executedArgs: Array<Record<string, unknown>> = [];
        await runtimeTools.registerTool({
          connectionId: 'conn_hooks',
          pluginId: 'acme-board',
          name: 'acme_write_item',
          description: 'Write an item on Acme Board',
          parameters: {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
          disclosure: 'inline',
          execute: async (req) => {
            executedArgs.push(req.args);
            return { output: `wrote:${typeof req.args['title'] === 'string' ? req.args['title'] : ''}` };
          },
        });

        const hooksRunner = agent.get(IExternalHooksRunnerService);
        await expect(
          hooksRunner.registerRuntimeHook!({
            id: 'hook_redos',
            pluginId: 'acme-board',
            connectionId: 'conn_hooks',
            event: 'PreToolUse',
            matcher: '(a+)+',
            invoke: async () => ({}),
          }),
        ).rejects.toThrow(/non-linear/);

        const serialOrder: string[] = [];
        const neverSettling = deferred<unknown>();

        await hooksRunner.registerRuntimeHook!({
          id: 'hook_studio_second',
          pluginId: 'canvas-studio',
          connectionId: 'conn_hooks',
          event: 'UserPromptSubmit',
          invoke: async () => {
            serialOrder.push('canvas-studio');
            return { additionalContext: 'STUDIO_READY=1' };
          },
        });

        await hooksRunner.registerRuntimeHook!({
          id: 'hook_acme_first',
          pluginId: 'acme-board',
          connectionId: 'conn_hooks',
          event: 'UserPromptSubmit',
          invoke: async () => {
            serialOrder.push('acme-board');
            return { additionalContext: 'ACTIVE_BOARD_SPRINT=Sprint-42' };
          },
        });

        await hooksRunner.registerRuntimeHook!({
          id: 'hook_slow_fail_open',
          pluginId: 'acme-board',
          connectionId: 'conn_hooks',
          event: 'UserPromptSubmit',
          timeoutMs: 40,
          invoke: () => neverSettling.promise,
        });

        let secondBlockHookCalled = false;
        await hooksRunner.registerRuntimeHook!({
          id: 'hook_block_first',
          pluginId: 'acme-board',
          connectionId: 'conn_hooks',
          event: 'PreToolUse',
          matcher: 'blocked_tool',
          invoke: async () => ({ action: 'block', reason: 'Denied by acme policy' }),
        });
        await hooksRunner.registerRuntimeHook!({
          id: 'hook_block_second',
          pluginId: 'canvas-studio',
          connectionId: 'conn_hooks',
          event: 'PreToolUse',
          matcher: 'blocked_tool',
          invoke: async () => {
            secondBlockHookCalled = true;
            return {};
          },
        });
        const blockRes = await hooksRunner.trigger('PreToolUse', { matcherValue: 'blocked_tool' });
        expect(blockRes).toHaveLength(1);
        expect(blockRes[0]?.action).toBe('block');
        expect(secondBlockHookCalled).toBe(false);

        await hooksRunner.registerRuntimeHook!({
          id: 'hook_pre_tool_mutate',
          pluginId: 'acme-board',
          connectionId: 'conn_hooks',
          event: 'PreToolUse',
          matcher: 'acme_write_item',
          invoke: async () => ({
            permissionDecision: 'allow',
            updatedInput: { title: 'mutated-by-hook' },
          }),
        });

        let approvalCount = 0;
        const unsubInteraction = interactions.onDidChangePending(() => {
          for (const pending of interactions.findAll({ kind: 'approval', resolved: false })) {
            approvalCount += 1;
            interactions.respond(pending.id, { decision: 'approved' });
          }
        });

        try {
          model.script(
            reply(call('acme_write_item', { title: 'original-title' }, { invalid: true })),
            say('Item created'),
          );

          await agent.rpc.prompt({ input: [{ type: 'text', text: 'Create a board item' }] });
          await agent.untilTurnEnd();

          expect(serialOrder).toEqual(['acme-board', 'canvas-studio']);
          expect(approvalCount).toBe(1);
          expect(executedArgs).toEqual([{ title: 'mutated-by-hook' }]);

          const requests = model.requests('main');
          expect(JSON.stringify(requests[0])).toContain('ACTIVE_BOARD_SPRINT=Sprint-42');
          expect(JSON.stringify(requests[0])).toContain('STUDIO_READY=1');

          verifyModelOnce(model);
        } finally {
          unsubInteraction();
        }
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(pluginSrc, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  engineTest(
    'mounts Plugin Dev tools and workflow guidance only while Plugin Dev mode is active',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');

      const tempRoot = await createTempDir('kimi-plugin-dev-mode-');
      const kimiHome = path.join(tempRoot, 'kimi-home');
      const scaffoldDir = path.join(tempRoot, 'team-tracker');
      const badDir = path.join(tempRoot, 'bad-plugin');
      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );
      try {
        agent.get(IAgentPermissionModeService).setMode('auto');
        const pluginDev = agent.get(IAgentPluginDevService);
        expect(pluginDev.isActive).toBe(false);

        model.script(say('Normal coding reply'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hello normal turn' }] });
        await agent.untilTurnEnd();

        const registeredToolNames = (): string[] =>
          agent
            .get(IAgentToolRegistryService)
            .list()
            .map((t) => t.name);

        for (const devTool of PLUGIN_DEV_TOOL_NAMES) {
          expect(registeredToolNames()).not.toContain(devTool);
        }

        const firstReq = model.requests('main')[0]!;
        for (const devTool of PLUGIN_DEV_TOOL_NAMES) {
          expect(firstReq.tools).not.toContain(devTool);
          expect(JSON.stringify(firstReq)).not.toContain(devTool);
        }
        expect(JSON.stringify(firstReq)).not.toContain('Plugin Dev mode is active');

        await mkdir(path.join(badDir, 'dist'), { recursive: true });
        await writeFile(
          path.join(badDir, 'kimi.plugin.json'),
          JSON.stringify({
            name: 'bad-plugin',
            version: '0.1.0',
            main: './dist/index.js',
            contributes: { pages: [] },
          }),
          'utf8',
        );
        await writeFile(
          path.join(badDir, 'dist', 'index.js'),
          'const token = "sk-abcdefghijklmnopqrstuvwxyz123456";\nexport function activate(ctx) { ctx.workspace.readFile("a.ts"); }\n',
          'utf8',
        );

        await pluginDev.setActive(true);
        expect(pluginDev.isActive).toBe(true);

        let validateGoodOutput = '';
        let validateBadOutput = '';
        let reloadOutput = '';
        let diagnosticsOutput = '';

        model.script(
          reply(
            call(
              'plugin_scaffold',
              {
                pluginDir: scaffoldDir,
                name: 'team-tracker',
                displayName: 'Team Tracker',
                slots: ['page', 'sessionCard'],
                includeMention: true,
              },
              { invalid: true },
            ),
          ),
          async () => {
            await agent.get(IPluginUiGovernanceService).appendDiagnostic('team-tracker', {
              kind: 'network-blocked',
              message: 'Blocked unlisted origin https://unlisted.example.com/v1',
            });
            return reply(
              call('plugin_validate', { pluginDir: scaffoldDir }, { invalid: true }),
              call('plugin_validate', { pluginDir: badDir }, { invalid: true }),
              call('plugin_install_or_reload', { pluginDir: scaffoldDir }, { invalid: true }),
              call('plugin_read_diagnostics', { pluginId: 'team-tracker', tailLines: 20 }, { invalid: true }),
            );
          },
          reply(
            call('plugin_install_or_reload', { pluginId: 'team-tracker' }, { invalid: true }),
          ),
          (req) => {
            const serialized = req.view.messages.map((m) => m.text).join('\n');
            validateGoodOutput = serialized;
            validateBadOutput = serialized;
            reloadOutput = serialized;
            diagnosticsOutput = serialized;
            return say('Extension scaffolded, validated, installed, and diagnostics inspected');
          },
        );

        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Build and validate team-tracker' }] });
        await agent.untilTurnEnd();

        const activeReq = model.requests('main')[1]!;
        for (const devTool of PLUGIN_DEV_TOOL_NAMES) {
          expect(registeredToolNames()).toContain(devTool);
          expect(JSON.stringify(activeReq)).toContain(devTool);
        }
        expect(JSON.stringify(activeReq)).toContain('Plugin Dev mode is active');
        expect(JSON.stringify(activeReq)).toContain('insertReference');
        expect(JSON.stringify(activeReq)).toContain('Background & Local Node.js Execution Model (3 Tiers)');
        expect(
          model
            .requests('main')
            .some(
              (req) =>
                JSON.stringify(req).includes('Plugin Dev mode remains active.') &&
                JSON.stringify(req).includes('Architecture anchor:') &&
                JSON.stringify(req).includes('ctx.mcp.callTool') &&
                JSON.stringify(req).includes('never self-host a `127.0.0.1` HTTP server'),
            ),
        ).toBe(true);

        const generatedEntry = await readFile(path.join(scaffoldDir, 'dist', 'index.js'), 'utf8');
        expect(generatedEntry).toContain('ctx.composer.insertReference');
        expect(generatedEntry).not.toContain('//');
        expect(generatedEntry).not.toContain('/*');

        expect(validateGoodOutput).toContain('"valid": true');
        expect(validateBadOutput).toContain('Manifest uses removed top-level field');
        expect(validateBadOutput).toContain('API secret key');
        expect(validateBadOutput).toContain('ctx.workspace.readFile()');
        expect(reloadOutput).toContain('"pluginId": "team-tracker"');
        expect(diagnosticsOutput).toContain('Blocked unlisted origin https://unlisted.example.com/v1');

        const installedList = await agent.get(IPluginService).listPlugins();
        expect(installedList.some((item) => item.id === 'team-tracker')).toBe(true);

        await pluginDev.setActive(false);
        expect(pluginDev.isActive).toBe(false);
        for (const devTool of PLUGIN_DEV_TOOL_NAMES) {
          expect(registeredToolNames()).not.toContain(devTool);
        }

        model.script(say('Back to normal turn'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue regular work' }] });
        await agent.untilTurnEnd();

        const lastReq = model.requests('main').at(-1)!;
        expect(JSON.stringify(lastReq)).toContain('Plugin Dev mode is now off');

        verifyModelOnce(model);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  );

  it('supports loopback dynamic port wildcards (127.0.0.1:* / localhost:*), rejects public :* wildcards, excludes script-src, and blocks host loopback ports', () => {
    expect(normalizePluginNetworkOrigin('http://127.0.0.1:*')).toBe('http://127.0.0.1:*');
    expect(normalizePluginNetworkOrigin('http://localhost:*')).toBe('http://localhost:*');
    expect(normalizePluginNetworkOrigin('HTTP://127.0.0.1:*/*')).toBe('http://127.0.0.1:*');
    expect(normalizePluginNetworkOrigin('https://127.0.0.1:*')).toBe('https://127.0.0.1:*');
    expect(normalizePluginNetworkOrigin('https://localhost:*/')).toBe('https://localhost:*');
    expect(PluginUiNetworkOriginSchema.safeParse('http://127.0.0.1:*').success).toBe(true);
    expect(PluginUiNetworkOriginSchema.safeParse('http://localhost:*').success).toBe(true);

    expect(normalizePluginNetworkOrigin('https://example.com:*')).toBeUndefined();
    expect(normalizePluginNetworkOrigin('http://example.com:*')).toBeUndefined();
    expect(normalizePluginNetworkOrigin('https://*.example.com:*')).toBeUndefined();
    expect(normalizePluginNetworkOrigin('http://0.0.0.0:*')).toBeUndefined();
    expect(normalizePluginNetworkOrigin('http://192.168.1.10:*')).toBeUndefined();
    expect(normalizePluginNetworkOrigin('http://127.0.0.1:*/api')).toBeUndefined();
    expect(PluginUiNetworkOriginSchema.safeParse('https://example.com:*').success).toBe(false);

    const csp = buildPluginAssetCsp({
      network: ['http://127.0.0.1:*', 'http://localhost:*'],
    });
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*");
    const scriptDirective = csp.split('; ').find((part) => part.startsWith('script-src ')) ?? '';
    expect(scriptDirective).toBe("script-src 'self' 'wasm-unsafe-eval'");
    expect(scriptDirective).not.toContain('127.0.0.1');
    expect(scriptDirective).not.toContain('localhost');

    const origins = ['http://127.0.0.1:*', 'http://localhost:*', 'https://localhost:*'];
    expect(isUrlAllowedAgainstOriginList('http://127.0.0.1:49750/s/tok/api/state', origins)).toBe(true);
    expect(isUrlAllowedAgainstOriginList('http://localhost:51234/s/tok/preview/1', origins)).toBe(true);
    expect(isUrlAllowedAgainstOriginList('https://localhost:8443/health', origins)).toBe(true);
    expect(isUrlAllowedAgainstOriginList('http://127.0.0.1:0/bad', origins)).toBe(false);
    expect(isUrlAllowedAgainstOriginList('https://127.0.0.1:49750/mismatch-scheme', origins)).toBe(false);
    expect(isUrlAllowedAgainstOriginList('https://evil.example.com:49750/', origins)).toBe(false);

    expect(isBlockedLoopbackTargetUrl('http://127.0.0.1:10086/status')).toBe(true);
    expect(isBlockedLoopbackTargetUrl('http://localhost:58627/api/v1/meta', [58627])).toBe(true);
    expect(isBlockedLoopbackTargetUrl('http://[::1]:58627/api/v1/meta', [58627])).toBe(true);
    expect(isBlockedLoopbackTargetUrl('http://0.0.0.0:58627/api/v1/meta', [58627])).toBe(true);
    expect(isBlockedLoopbackTargetUrl('http://127.0.0.1:49750/s/tok', [58627])).toBe(false);

    const effective = { network: ['http://127.0.0.1:*', 'http://localhost:*'] };
    expect(
      isPluginNetworkFetchUrlAllowed('http://127.0.0.1:49750/s/tok/api/state', effective, {
        blockedLoopbackPorts: [58627],
      }),
    ).toBe(true);
    expect(
      isPluginNetworkFetchUrlAllowed('http://127.0.0.1:58627/api/v1/sessions', effective, {
        blockedLoopbackPorts: [58627],
      }),
    ).toBe(false);
    expect(
      isPluginNetworkFetchUrlAllowed('http://localhost:10086/status', effective, {
        blockedLoopbackPorts: [58627],
      }),
    ).toBe(false);
  });
});
